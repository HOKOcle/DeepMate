/**
 * 长对话摘要（规格 §8）：请求层估算超过 8 万 token 时生成，只覆盖 coveredUpTo 之前，
 * 最近 20 轮永远保留原文；摘要单独存放，不混入记忆卡。
 *
 * 缓存按分支指纹（当前分支路径的 SHA-256）命名；分支切换后旧摘要的 coveredUpTo 不在当前分支上，
 * 读取时自动跳过并重算。含工具调用的历史暂不裁剪：只在工具调用之前的对话上生成摘要。
 */
import { completeText } from '../api/complete.js'
import type { CreateMessageRequest } from '../api/types.js'
import { getVisibleMessages } from '../chat/branches.js'
import { getContextRounds, getReplyText } from '../chat/reply.js'
import type { Message, Session } from '../chat/types.js'
import { stripCodeFence } from '../companion/clean.js'
import type { Summary } from '../companion/types.js'
import { recordMemoryUsage } from '../memory/usage.js'
import { SUMMARY_SYSTEM, summaryInput } from '../memory/prompts.js'
import { useSettings } from '../settings.js'
import { summariesDir, summaryPath } from '../storage/paths.js'
import { readVersioned, writeVersioned } from '../storage/records.js'
import { listVfs, removeVfs } from '../storage/vfs.js'
import { formatDateTime } from '../../utils/format.js'

/** 触发摘要的估算 token 上限（规格 §8）；模型窗口 1M，主人要 40 万，别让摘要太早把近期对话压掉 */
export const CONTEXT_TOKEN_LIMIT = 400_000
/** 永远保留原文的最近轮数（规格 §8） */
/** 永远保留原文的最近轮数（规格 §8）；与 MAX_RECENT_ROUNDS 对齐 */
export const KEEP_RECENT_ROUNDS = 1000
/** 角色卡 + 记忆卡的粗略常驻开销 */
const SYSTEM_BASELINE_TOKENS = 2_000
/** 摘要正文上限：约 3K token 的量级 */
const SUMMARY_TEXT_LIMIT = 1_600
/** 生成摘要时最多带入的对话字符数；与 40 万阈值匹配，避免「一次摘要只覆盖一小段」 */
const SUMMARY_INPUT_LIMIT = 120_000
/** 单个会话保留的摘要份数上限 */
const SUMMARY_KEEP = 8
/** 摘要生成模型（与记忆功能一致） */
const SUMMARY_MODEL = 'deepseek-flash'

/** 粗略估算 token：中文按字、英文按 4 字/词，再留 10% 余量 */
export const estimateTokens = (text: string): number => {
  let tokens = 0
  for (const char of text) {
    if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(char)) {
      tokens += 1
    } else if (/\s/.test(char)) {
      tokens += 0.1
    } else {
      tokens += 0.3
    }
  }
  return Math.ceil(tokens * 1.1)
}

export type SummaryHint = {
  text: string
  /** 摘要覆盖到的位置（按消息序号），聊天顶部提示用 */
  coveredUpTo: number
  createdAt: number
}

/* ---------------- 分支指纹 ---------------- */

const toHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((value) => value.toString(16).padStart(2, '0')).join('')

/** WebCrypto 不可用时的确定性兜底指纹（FNV-1a 64 位），保证同一分支仍能命中缓存 */
const fallbackHash = (text: string): string => {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index))
    hash = (hash * prime) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, '0')
}

/** 按分支前缀 SHA-256 指纹缓存（规格 §8）：当前分支路径上消息 id 的哈希 */
export const branchHash = async (session: Session): Promise<string> => {
  const path = getVisibleMessages(session)
    .map((message) => message.id)
    .join('|')
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    try {
      const bytes = new TextEncoder().encode(path)
      const digest = await subtle.digest('SHA-256', bytes as unknown as ArrayBuffer)
      return toHex(digest)
    } catch {
      // 非安全上下文时退回确定性指纹
    }
  }
  return fallbackHash(path)
}

/* ---------------- 摘要读写 ---------------- */

const isSummary = (value: Summary | null): value is Summary =>
  value !== null && typeof value.text === 'string' && value.text.trim() !== ''

/** 列出某个会话的全部摘要（按 createdAt 升序） */
export const listSummaries = async (chatId: string): Promise<Summary[]> => {
  const summaries: Summary[] = []
  for (const entry of await listVfs(summariesDir(chatId))) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) {
      continue
    }
    const summary = await readVersioned<Summary>(entry.path, 'summary')
    if (isSummary(summary)) {
      summaries.push(summary)
    }
  }
  return summaries.sort((a, b) => a.createdAt - b.createdAt)
}

const toHint = (summary: Summary): SummaryHint => ({
  text: summary.text,
  coveredUpTo: summary.coveredIndex,
  createdAt: summary.createdAt,
})

/** 按分支指纹直接读缓存（缺文件返回 null） */
export const loadSummary = async (
  chatId: string,
  currentHash: string
): Promise<SummaryHint | null> => {
  const summary = await readVersioned<Summary>(summaryPath(chatId, currentHash), 'summary')
  return isSummary(summary) ? toHint(summary) : null
}

/**
 * 找当前分支上覆盖得最多的摘要：分支切换后旧摘要的 coveredUpTo 不在当前分支上会被忽略；
 * 新消息追加不影响旧摘要，只是 coveredUpTo 之前的内容不再逐字放进请求。
 */
export const loadBranchSummary = async (session: Session): Promise<Summary | null> => {
  const visible = getVisibleMessages(session)
  const indexById = new Map(visible.map((message, index) => [message.id, index]))
  let best: Summary | null = null
  for (const summary of await listSummaries(session.id)) {
    const index = indexById.get(summary.coveredUpTo)
    if (index === undefined || index >= visible.length) {
      continue
    }
    if (!best || index > best.coveredIndex) {
      best = { ...summary, coveredIndex: index }
    }
  }
  return best
}

/** 聊天顶部提示用的最新摘要（不用关心分支） */
export const latestSummaryHint = async (chatId: string): Promise<SummaryHint | null> => {
  const summaries = await listSummaries(chatId)
  const latest = summaries[summaries.length - 1]
  return latest ? toHint(latest) : null
}

/* ---------------- 摘要生成 ---------------- */

const messageText = (message: Message): string =>
  message.role === 'user' ? message.content : getReplyText(message)

const dialogueLine = (message: Message): string => {
  const time = formatDateTime(message.createdAt) ?? ''
  const speaker = message.role === 'user' ? '用户' : '你'
  return `[${time}] ${speaker}：${messageText(message).trim()}`
}

/** 某条消息在当前分支上的序号 */
const visibleIndex = (visible: Message[]): Map<string, number> =>
  new Map(visible.map((message, index) => [message.id, index]))

/**
 * 留出最近 KEEP_RECENT_ROUNDS 轮不覆盖，返回可以写进摘要的最后一条消息序号。
 * 含工具调用的历史暂不裁剪：遇到工具块就把边界停在它之前。
 */
const coverableBoundary = (visible: Message[]): number => {
  const rounds = getContextRounds(visible)
  const cover = rounds.slice(0, Math.max(0, rounds.length - KEEP_RECENT_ROUNDS))
  const indexById = visibleIndex(visible)
  let boundary = -1
  for (const [, reply] of cover) {
    const index = indexById.get(reply.id) ?? -1
    // 含工具调用的轮次不裁剪，摘要边界停在它前一轮
    if (
      index < 0 ||
      reply.blocks.some((block) => block.type !== 'text' && block.type !== 'thinking')
    ) {
      break
    }
    boundary = index
  }
  return boundary
}

/**
 * 从 start 到 boundary 之间可摘要的对话文本。
 *
 * 返回的 `coveredIndex` 是**真正写进摘要输入的最后一条消息序号**：
 * 超出 SUMMARY_INPUT_LIMIT 时按顺序截断（从最早的一轮开始放弃），只把实际喂进去的部分记为已覆盖，
 * 下一轮摘要从那里继续。这样不会出现「标记已覆盖、内容却从没进过摘要」的静默丢失。
 * 已标记「忘掉这轮」的对话不进入摘要（规格 §11.3）。
 */
const coveredDialogue = (
  visible: Message[],
  start: number,
  boundary: number
): { text: string; coveredIndex: number } => {
  const rounds = getContextRounds(visible)
  const indexById = visibleIndex(visible)
  const lines: string[] = []
  let length = 0
  let coveredIndex = start - 1
  for (const [user, reply] of rounds) {
    const index = indexById.get(user.id) ?? -1
    if (index < start) {
      continue
    }
    if (index > boundary) {
      break
    }
    if (user.excluded === true || reply.excluded === true) {
      // 不写进摘要，但位置视为已处理，避免卡在同一段
      coveredIndex = Math.max(coveredIndex, indexById.get(reply.id) ?? coveredIndex)
      continue
    }
    const line = `${dialogueLine(user)}\n${dialogueLine(reply)}`
    if (lines.length > 0 && length + line.length > SUMMARY_INPUT_LIMIT) {
      break
    }
    // 单轮超长时也要吃下这一轮（截断），否则摘要永远无法推进
    const body = line.length > SUMMARY_INPUT_LIMIT ? line.slice(0, SUMMARY_INPUT_LIMIT) : line
    lines.push(body)
    length += body.length
    coveredIndex = indexById.get(reply.id) ?? coveredIndex
    if (length >= SUMMARY_INPUT_LIMIT) {
      break
    }
  }
  return { text: lines.join('\n'), coveredIndex }
}

const completionBody = (user: string): CreateMessageRequest => ({
  model: SUMMARY_MODEL,
  system: SUMMARY_SYSTEM,
  messages: [{ role: 'user', content: user }],
  thinking: { type: 'disabled' },
  tools: [],
  safety_check: { level: 'high' },
})

/** 清洗摘要输出：去代码块、去客套、压空白、限长 */
const cleanSummary = (text: string): string => {
  const body = stripCodeFence(text)
    .replace(/^好的[，,。:：].*?\n/, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
  return body.slice(0, SUMMARY_TEXT_LIMIT)
}

/** 生成并落盘一份新摘要；返回 null 表示没有可覆盖内容或请求失败 */
const generateSummary = async (
  session: Session,
  existing: Summary | null,
  boundary: number,
  signal: AbortSignal
): Promise<boolean> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey) {
    return false
  }
  const visible = getVisibleMessages(session)
  const start = existing ? existing.coveredIndex + 1 : 0
  const dialogue = coveredDialogue(visible, start, boundary)
  if (!dialogue.text.trim() || dialogue.coveredIndex < start) {
    return false
  }
  const { text, usage } = await completeText(
    apiKey,
    completionBody(summaryInput(existing?.text ?? '', dialogue.text)),
    signal
  )
  recordMemoryUsage('summary', usage)
  const summaryText = cleanSummary(text)
  if (!summaryText) {
    return false
  }
  const coveredUpTo = visible[dialogue.coveredIndex]
  if (!coveredUpTo) {
    return false
  }
  const record: Summary = {
    version: 0,
    chatId: session.id,
    branchHash: await branchHash(session),
    text: summaryText,
    coveredUpTo: coveredUpTo.id,
    coveredIndex: dialogue.coveredIndex,
    createdAt: Date.now(),
  }
  await writeVersioned(summaryPath(session.id, record.branchHash), record)
  await pruneSummaries(session.id)
  return true
}

/** 只保留最近 SUMMARY_KEEP 份，旧分支的摘要文件清掉，避免越积越多 */
const pruneSummaries = async (chatId: string): Promise<void> => {
  const summaries = await listSummaries(chatId)
  if (summaries.length <= SUMMARY_KEEP) {
    return
  }
  for (const summary of summaries.slice(0, summaries.length - SUMMARY_KEEP)) {
    await removeVfs(summaryPath(chatId, summary.branchHash))
  }
}

/* ---------------- 自动 / 手动 ---------------- */

const chainSignal = (outer?: AbortSignal): AbortSignal => {
  const controller = new AbortController()
  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason)
    } else {
      outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true })
    }
  }
  return controller.signal
}

const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError'

/**
 * 自动摘要：回答结束、空闲时调用（规格 §8），不抢占请求。
 * 触发条件：摘要未覆盖的对话 + 已有摘要的估算超过 CONTEXT_TOKEN_LIMIT。
 */
export const maybeSummarize = async (
  session: Session,
  outerSignal?: AbortSignal
): Promise<boolean> => {
  const visible = getVisibleMessages(session)
  const existing = await loadBranchSummary(session)
  const start = existing ? existing.coveredIndex + 1 : 0
  const tailText = visible
    .slice(start)
    .map((message) => (message.excluded === true ? '' : messageText(message)))
    .join('\n')
  const projected =
    (existing ? estimateTokens(existing.text) : 0) +
    estimateTokens(tailText) +
    SYSTEM_BASELINE_TOKENS
  if (projected <= CONTEXT_TOKEN_LIMIT) {
    return false
  }
  const boundary = coverableBoundary(visible)
  if (boundary < 0 || (existing !== null && boundary <= existing.coveredIndex)) {
    return false
  }
  try {
    return await generateSummary(session, existing, boundary, chainSignal(outerSignal))
  } catch (error) {
    if (isAbort(error)) {
      return false
    }
    // 摘要失败不打断对话，也不弹通知
    return false
  }
}

/** 设置页「现在整理」：手动摘要，忽略 8 万 token 阈值，仍保留最近 20 轮原文 */
export const manualSummarize = async (session: Session): Promise<boolean> => {
  const visible = getVisibleMessages(session)
  const boundary = coverableBoundary(visible)
  if (boundary < 0) {
    return false
  }
  const existing = await loadBranchSummary(session)
  if (existing !== null && boundary <= existing.coveredIndex) {
    return false
  }
  const controller = new AbortController()
  try {
    return await generateSummary(session, existing, boundary, controller.signal)
  } catch {
    return false
  }
}
