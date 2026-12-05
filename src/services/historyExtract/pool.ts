/**
 * 历史导入与提炼（规格 §15）。
 *
 * 上游 ZIP v3 先整体校验，再逐条解析到「待提炼」池 `history/{importId}/`，不并入 chats/：
 * - `sessions.json` 只保留会话信息与用户文本行（AI 回答不作为事实来源）；
 * - `meta.json` 记录会话数、消息数、目标角色与状态；
 * - `progress.json` 每个批次后落盘，断点续跑从这里接着来。
 *
 * 提炼：每 20 条用户消息一批，用 completeJson 让 deepseek-flash 抽卡，
 * 只从用户原话抽取；evidence 必须能在输入里逐字找到，找不到的卡保留但标 unverified
 * （不进默认检索，规格 §6.2）。抽出的卡直接写 roles/{roleId}/cards.json。
 */
import { completeJson } from '../api/complete.js'
import type { CreateMessageRequest } from '../api/types.js'
import { BackupError, fail } from '../chat/history/errors.js'
import { checkArchiveFormat } from '../chat/history/importArchive.js'
import { INDEX_PATH, MANIFEST_PATH, parseSessionPath } from '../chat/history/paths.js'
import { readSessionIndex, readSessionFile } from '../chat/history/schema.js'
import { toLocalSession } from '../chat/history/toLocal.js'
import { ArchiveError, readArchive, skipEntry, type ArchiveEntry } from '../chat/history/zipReader.js'
import { CARD_TYPES, type CardType, type MemoryCard, type Role } from '../companion/types.js'
import { estimateUsageCost, getPricePeriod, priceTokens, recordMemoryUsage } from '../cost/index.js'
import { createId } from '../../utils/id.js'
import { loadCards, persistCards } from '../memory/cards.js'
import { getRole, loadRoles } from '../roles/roles.js'
import { useSettings } from '../settings.js'
import type { PoolMeta, PoolSession } from '../dataTypes.js'
import {
  pendingHistoryDir,
  pendingHistoryMeta,
  pendingHistoryProgress,
  pendingHistoryRoot,
  pendingHistorySessions,
} from '../storage/paths.js'
import { listVfs, readVfsText, removeVfs, writeVfsText } from '../storage/vfs.js'

/** 每批用户消息数（规格 §15） */
export const BATCH_SIZE = 20
/** 提炼固定用 deepseek-flash（规格 §15） */
const EXTRACT_MODEL = 'deepseek-flash'
const POOL_VERSION = 1

/** 预估口径：中文约 1.6 字/token；提示词固定开销与每批输出上限按经验取保守值。 */
const CHARS_PER_TOKEN = 1.6
const PROMPT_OVERHEAD_TOKENS = 500
const OUTPUT_TOKENS_PER_BATCH = 700

type PoolSessionsFile = {
  version: number
  importId: string
  roleId: string
  sessions: PoolSession[]
}

/* ---------------- 读写工具 ---------------- */

const parseObject = (text: string | null): Record<string, unknown> | null => {
  if (text === null) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const isPoolSession = (value: unknown): value is PoolSession => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.title === 'string' &&
    typeof item.createdAt === 'number' &&
    typeof item.updatedAt === 'number' &&
    Array.isArray(item.userMessages) &&
    item.userMessages.every(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        typeof (message as Record<string, unknown>).id === 'string' &&
        typeof (message as Record<string, unknown>).ts === 'number' &&
        typeof (message as Record<string, unknown>).text === 'string'
    )
  )
}

const readPoolSessions = async (importId: string): Promise<PoolSession[]> => {
  const value = parseObject(await readVfsText(pendingHistorySessions(importId)))
  const sessions = Array.isArray(value?.sessions) ? value.sessions : []
  return sessions.filter(isPoolSession)
}

const isPoolMeta = (value: unknown): value is PoolMeta => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const item = value as Record<string, unknown>
  const statuses = ['pending', 'running', 'paused', 'done', 'error']
  return (
    typeof item.importId === 'string' &&
    typeof item.roleId === 'string' &&
    typeof item.sessions === 'number' &&
    typeof item.messages === 'number' &&
    typeof item.progress === 'number' &&
    typeof item.batchSize === 'number' &&
    typeof item.status === 'string' &&
    statuses.includes(item.status)
  )
}

const readPoolMeta = async (importId: string): Promise<PoolMeta | null> => {
  const progress = parseObject(await readVfsText(pendingHistoryProgress(importId)))
  if (isPoolMeta(progress)) {
    return progress
  }
  const meta = parseObject(await readVfsText(pendingHistoryMeta(importId)))
  return isPoolMeta(meta) ? meta : null
}

const writeProgress = async (meta: PoolMeta): Promise<void> => {
  await writeVfsText(pendingHistoryProgress(meta.importId), JSON.stringify(meta))
}

const writeMeta = async (meta: PoolMeta): Promise<void> => {
  await writeVfsText(pendingHistoryMeta(meta.importId), JSON.stringify(meta))
}

const readJsonEntry = async (entry: ArchiveEntry): Promise<unknown> => {
  const decoder = new TextDecoder('utf-8')
  let text = ''
  for await (const chunk of entry.stream) {
    text += decoder.decode(chunk, { stream: true })
  }
  text += decoder.decode()
  try {
    return JSON.parse(text)
  } catch {
    return fail('backupInvalidJson')
  }
}

/* ---------------- 导入到待提炼池 ---------------- */

/**
 * 上游 ZIP v3 → 待提炼池。先 `checkArchiveFormat` 校验 manifest，再逐条解析；
 * 图片原件只校验 CRC 不保存（提炼只用用户文本，没必要占空间）。
 */
export const importHistoryToPool = async (
  file: File,
  roleId: string
): Promise<{ importId: string; sessions: number }> => {
  if (!roleId) {
    return fail('backupIncomplete')
  }
  await checkArchiveFormat(file)
  const sessions: PoolSession[] = []
  let indexed: string[] | null = null
  try {
    for await (const entry of readArchive(file)) {
      if (entry.path === MANIFEST_PATH) {
        await skipEntry(entry)
        continue
      }
      const sessionId = parseSessionPath(entry.path)
      if (sessionId !== null) {
        const local = toLocalSession(readSessionFile(await readJsonEntry(entry)), roleId)
        const userMessages = local.session.messages.flatMap((message) =>
          message.role === 'user' && message.content.trim() && !message.excluded
            ? [{ id: message.id, ts: message.createdAt, text: message.content.trim() }]
            : []
        )
        sessions.push({
          id: local.session.id,
          title: local.session.title || sessionId.slice(0, 8),
          createdAt: local.session.createdAt,
          updatedAt: local.session.updatedAt,
          userMessages,
        })
        continue
      }
      if (entry.path === INDEX_PATH) {
        indexed = readSessionIndex(await readJsonEntry(entry)).map((item) => item.id)
        continue
      }
      await skipEntry(entry)
    }
  } catch (error) {
    throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
  }
  const listed = new Set(indexed ?? [])
  if (
    indexed === null ||
    listed.size !== indexed.length ||
    listed.size !== sessions.length ||
    sessions.some((session) => !listed.has(session.id))
  ) {
    return fail('backupIncomplete')
  }
  const totalMessages = sessions.reduce((sum, session) => sum + session.userMessages.length, 0)
  if (sessions.length === 0 || totalMessages === 0) {
    return fail('$archivePoolEmpty')
  }
  const importId = createId()
  const stored: PoolSessionsFile = { version: POOL_VERSION, importId, roleId, sessions }
  await writeVfsText(pendingHistorySessions(importId), JSON.stringify(stored))
  const now = Date.now()
  const meta: PoolMeta = {
    version: POOL_VERSION,
    importId,
    roleId,
    importedAt: now,
    sessions: sessions.length,
    messages: totalMessages,
    progress: 0,
    batchSize: BATCH_SIZE,
    status: 'pending',
    estimatedCost: await estimateCost({ sessions, messages: totalMessages }, now),
    spent: 0,
  }
  await writeMeta(meta)
  await writeProgress(meta)
  return { importId, sessions: sessions.length }
}

/** 待提炼池列表（按导入时间倒序），给设置页展示。 */
export const listPool = async (): Promise<PoolMeta[]> => {
  const result: PoolMeta[] = []
  for (const entry of await listVfs(pendingHistoryRoot)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const meta = await readPoolMeta(entry.name)
    if (meta) {
      result.push(meta)
    }
  }
  return result.sort((left, right) => right.importedAt - left.importedAt)
}

/** 提炼进度（含状态、已花费、批次进度）；不存在时返回 null。 */
export const extractionProgress = (importId: string): Promise<PoolMeta | null> =>
  readPoolMeta(importId)

/** 删掉一个待提炼池（用户放弃提炼时调用）。 */
export const removePool = (importId: string): Promise<void> => removeVfs(pendingHistoryDir(importId))

/* ---------------- 预计花费 ---------------- */

const estimateCost = async (
  input: { sessions: PoolSession[]; messages: number },
  now = Date.now()
): Promise<number> => {
  const chars = input.sessions.reduce(
    (sum, session) => sum + session.userMessages.reduce((count, message) => count + message.text.length, 0),
    0
  )
  const batches = Math.max(1, Math.ceil(input.messages / BATCH_SIZE))
  const inputTokens = Math.ceil(chars / CHARS_PER_TOKEN) + batches * PROMPT_OVERHEAD_TOKENS
  const outputTokens = batches * OUTPUT_TOKENS_PER_BATCH
  const period = getPricePeriod(now)
  return (
    priceTokens(inputTokens, period.inputPrice) + priceTokens(outputTokens, period.outputPrice)
  )
}

/** 开始提炼前的预计花费（元）。按当前峰谷价与包内用户文本长度估算。 */
export const estimateExtractionCost = async (importId: string): Promise<number> => {
  const meta = await readPoolMeta(importId)
  if (!meta) {
    return 0
  }
  const sessions = await readPoolSessions(importId)
  return estimateCost({ sessions, messages: meta.messages })
}

/* ---------------- 提炼 ---------------- */

const EXTRACT_SYSTEM = [
  '你是记忆整理助手。从「用户」说的话里抽取关于这个人的长期记忆卡。',
  '规则：',
  '1. 只根据「用户」说的话判断；助手说过的话不算事实来源。',
  '2. 每条卡是用户的一个事实或偏好，用「用户」作主语，不超过 200 字。',
  '3. type 只能是：偏好、日常、人际、我们、经历、目标、沟通方式、特性、情绪支持。',
  '4. evidence 必须是用户原话中逐字存在的片段；找不到原文就不要输出这条。',
  '5. ctx 只写当时可观察的样子，不推测情绪；可以为空字符串。',
  '6. 不要只记情绪强烈的，平淡的生活事实更重要（出现频率更高）。',
  '7. 没有可记的内容时输出 {"cards":[]}。',
  '输出 JSON：{"cards":[{"type":"偏好","text":"...","tags":["..."],"evidence":"...","ctx":"..."}]}',
].join('\n')

const formatTimestamp = (ts: number): string => {
  const date = new Date(ts)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

type ExtractedCard = {
  type: CardType
  text: string
  tags: string[]
  evidence: string
  ctx: string
}

const isCardType = (value: unknown): value is CardType =>
  typeof value === 'string' && (CARD_TYPES as readonly string[]).includes(value)

const validateExtraction = (value: unknown): ExtractedCard[] | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.cards)) {
    return null
  }
  const cards: ExtractedCard[] = []
  for (const item of record.cards) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const card = item as Record<string, unknown>
    // 单条不合法只丢弃这一条，不影响同批其他卡。
    if (!isCardType(card.type) || typeof card.text !== 'string' || !card.text.trim()) {
      continue
    }
    cards.push({
      type: card.type,
      text: card.text.trim().slice(0, 200),
      tags: Array.isArray(card.tags)
        ? card.tags.filter((tag): tag is string => typeof tag === 'string')
        : [],
      evidence: typeof card.evidence === 'string' ? card.evidence.trim() : '',
      ctx: typeof card.ctx === 'string' ? card.ctx.trim() : '',
    })
  }
  return cards
}

type TurnMessage = { sessionId: string; id: string; ts: number; text: string }

const flattenMessages = (sessions: readonly PoolSession[]): TurnMessage[] => {
  const messages: TurnMessage[] = []
  for (const session of sessions) {
    for (const message of session.userMessages) {
      messages.push({ sessionId: session.id, ...message })
    }
  }
  return messages.sort((left, right) => left.ts - right.ts)
}

const extractionControllers = new Map<string, AbortController>()

/** 把一批抽出的卡写回 cards.json；重复正文跳过，不覆盖用户已有卡片。 */
const mergeCards = async (
  roleId: string,
  cards: MemoryCard[],
  extracted: readonly ExtractedCard[],
  batch: readonly TurnMessage[],
  now: number
): Promise<number> => {
  const existingTexts = new Set(cards.map((card) => card.text.trim()))
  const evidenceSource = batch.map((message) => message.text).join('\n')
  let added = 0
  const next = [...cards]
  for (const item of extracted) {
    if (existingTexts.has(item.text)) {
      continue
    }
    existingTexts.add(item.text)
    const matched = batch.find((message) => message.text.includes(item.evidence))
    const unverified = item.evidence.length === 0 || !evidenceSource.includes(item.evidence)
    const card: MemoryCard = {
      id: createId(),
      roleId,
      type: item.type,
      text: item.text,
      tags: item.tags,
      evidence: item.evidence,
      ctx: item.ctx,
      sourceMsgId: matched?.id ?? null,
      sourceChatId: null,
      weight: 0.6,
      supersededBy: null,
      keep: false,
      createdAt: now,
      lastUsed: 0,
      enabled: true,
      unverified,
      archived: false,
    }
    next.push(card)
    added += 1
  }
  if (added > 0) {
    await persistCards(roleId, next)
    cards.splice(0, cards.length, ...next)
  }
  return added
}

const runExtraction = async (
  importId: string,
  roleId: string,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void
): Promise<number> => {
  const meta = await readPoolMeta(importId)
  if (!meta) {
    return fail('backupIncomplete')
  }
  let role: Role | undefined = getRole(roleId)
  if (!role) {
    await loadRoles()
    role = getRole(roleId)
  }
  if (!role) {
    return fail('backupIncomplete')
  }
  const apiKey = useSettings.getState().apiKey ?? ''
  if (!apiKey) {
    return fail('$archiveNoApiKey')
  }
  const sessions = await readPoolSessions(importId)
  const messages = flattenMessages(sessions)
  const total = Math.max(1, Math.ceil(messages.length / meta.batchSize))
  const cards = await loadCards(roleId)
  let spent = meta.spent
  let added = 0
  let batchIndex = Math.min(meta.progress, total)
  const running: PoolMeta = { ...meta, roleId, status: 'running' }
  await writeProgress(running)
  onProgress(batchIndex, total)
  try {
    while (batchIndex < total) {
      if (signal.aborted) {
        break
      }
      const batch = messages.slice(batchIndex * meta.batchSize, (batchIndex + 1) * meta.batchSize)
      const text = batch
        .map((message) => `[${formatTimestamp(message.ts)}] 用户：${message.text}`)
        .join('\n')
      const body: CreateMessageRequest = {
        model: EXTRACT_MODEL,
        system: EXTRACT_SYSTEM,
        messages: [{ role: 'user', content: text }],
        thinking: { type: 'disabled' },
        tools: [],
        safety_check: { level: 'high' },
      }
      const { value, usage } = await completeJson(apiKey, body, signal, validateExtraction)
      await recordMemoryUsage('extract', usage).catch(() => undefined)
      if (usage) {
        spent += estimateUsageCost(usage, getPricePeriod())
      }
      if (value) {
        added += await mergeCards(roleId, cards, value, batch, Date.now())
      }
      batchIndex += 1
      const next: PoolMeta = {
        ...running,
        progress: batchIndex,
        spent,
        estimatedCost: meta.estimatedCost,
      }
      await writeProgress(next)
      onProgress(batchIndex, total)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    const finished: PoolMeta = {
      ...running,
      progress: batchIndex,
      spent,
      status: signal.aborted ? 'paused' : 'done',
    }
    await writeProgress(finished)
    await writeMeta(finished)
    return added
  } catch (error) {
    const failed: PoolMeta = {
      ...running,
      progress: batchIndex,
      spent,
      status: signal.aborted ? 'paused' : 'error',
    }
    await writeProgress(failed).catch(() => undefined)
    await writeMeta(failed).catch(() => undefined)
    if (signal.aborted) {
      return added
    }
    throw error
  }
}

/** 开始提炼；已在跑时抛错（同一 importId 串行）。返回本次新增的卡片数。 */
export const startExtraction = async (
  importId: string,
  roleId: string,
  onProgress: (done: number, total: number) => void
): Promise<number> => {
  if (extractionControllers.has(importId)) {
    throw new Error('Extraction is already running for this import')
  }
  const controller = new AbortController()
  extractionControllers.set(importId, controller)
  try {
    return await runExtraction(importId, roleId, controller.signal, onProgress)
  } finally {
    extractionControllers.delete(importId)
  }
}

/** 暂停：中止当前请求，保存已完成的批次进度（当前批次下一轮重跑）。 */
export const pauseExtraction = async (importId: string): Promise<void> => {
  extractionControllers.get(importId)?.abort()
  const meta = await readPoolMeta(importId)
  if (meta && meta.status !== 'done') {
    await writeProgress({ ...meta, status: 'paused' })
  }
}

/** 断点续跑：从 progress.json 记录的批次继续，目标角色沿用导入时选的角色。 */
export const resumeExtraction = async (
  importId: string,
  onProgress: (done: number, total: number) => void
): Promise<number> => {
  const meta = await readPoolMeta(importId)
  if (!meta) {
    return fail('backupIncomplete')
  }
  return startExtraction(importId, meta.roleId, onProgress)
}
