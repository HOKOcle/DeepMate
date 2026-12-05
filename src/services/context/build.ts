/**
 * 上下文拼装（规格 §7）：把角色卡、记忆、摘要、相关原文、最近对话、本轮发言按固定顺序拼成请求。
 *
 * 稳定前缀（system）：角色卡 → 记忆 → 摘要 → 相关原文。
 * 逐轮变化的字段（当前时间、情绪、亲近）走 latest_reminder（放在最后一条用户消息之前），
 * 不进入 system，保证 context cache。
 *
 * 预算冲突时的裁剪顺序（规格 §7）：先砍最早的历史，再砍记忆卡，角色卡永不裁；
 * 「原文优先于记忆卡」：检索到原文时把原文放进 system，并明确要求冲突时以原文为准。
 */
import type { MessageParam } from '../api/types.js'
import { getVisibleMessages } from '../chat/branches.js'
import { createLatestReminder } from '../chat/latestReminder.js'
import { getContextRounds, toRequestMessages } from '../chat/reply.js'
import type { AssistantMessage, Message, Session, UserMessage } from '../chat/types.js'
import type { MemoryCard, Role, Summary } from '../companion/types.js'
import { retrieveMemory } from '../memory/retrieve.js'
import { moodReminderLine } from '../mood/state.js'
import {
  NO_RECORD_LINE,
  RAW_PRECEDENCE_LINE,
  SEARCH_HISTORY_TOOL_LINE,
} from '../memory/prompts.js'
import { searchRawMessages, shouldSearchRaw, type RawSearchResult } from '../search/rawSearch.js'
import { useSettings } from '../settings.js'
import {
  CONTEXT_TOKEN_LIMIT,
  estimateTokens,
  loadBranchSummary,
} from '../summary/manager.js'

/** 最近对话最多带多少轮（规格 §7 / §8）；更早的内容由摘要承接 */
/** 最近对话最多带多少轮（规格 §7 / §8）；预算 40 万后放宽到 200 轮，避免「刚聊过的也忘」 */
const MAX_RECENT_ROUNDS = 1000
/** 裁剪到极限时至少保留的轮数：只剩历史里最近一轮 + 本轮提问 */
const MIN_RECENT_ROUNDS = 1

export type CompanionTurn = {
  session: Session
  role: Role
  /** 当前分支、不含本轮提问的历史消息 */
  history: Message[]
  question: UserMessage
  prefix?: AssistantMessage
  /** store 已经算好的动态尾注（时间 + 心情）；不传时按同样的规则就地重建 */
  latestReminder?: string
  /** 切换会话 / 停止生成时中止判维度与检索请求 */
  signal?: AbortSignal
}

export type CompanionPrompt = {
  system: string
  messages: MessageParam[]
  /** 本次进入请求的卡片 id，用于权重 +0.05 与 lastUsed */
  cardIds: string[]
  /** 是否触发了原文检索 */
  searched: boolean
  /** 原文检索无结果时置 true，提示词里明确告知模型「没有检索到相关记录」 */
  noRecord: boolean
}

const EMPTY_SEARCH: RawSearchResult = { attempted: false, excerpts: [], keywords: [] }

const chainSignal = (outer?: AbortSignal): AbortSignal => {
  const controller = new AbortController()
  if (!outer) {
    return controller.signal
  }
  if (outer.aborted) {
    controller.abort(outer.reason)
  } else {
    outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true })
  }
  return controller.signal
}

/* ---------------- system 各段 ---------------- */

/** [角色] 段：人设 / 说话方式 / 会说的话 / 不会说的话（规格 §7），这一段的文本在整条分支上不变 */
const roleSection = (role: Role): string => {
  const lines = [`你是${role.name}。${role.persona}`.trim()]
  if (role.tone.trim()) {
    lines.push(`说话方式：${role.tone.trim()}`)
  }
  // 示例句优先于形容词（规格 §5）：把会说的话、不会说的话原样带上
  if (role.willSay.length > 0) {
    lines.push(`她会说：${role.willSay.join(' / ')}`)
  }
  if (role.wontSay.length > 0) {
    lines.push(`她不会说：${role.wontSay.join(' / ')}`)
  }
  return lines.join('\n')
}

/** [记忆] 段：卡片正文，一条一行；没有卡片时也必须明说，否则模型会自行编造「记得」 */
const memorySection = (cards: MemoryCard[]): string =>
  cards.length === 0
    ? '[记忆]\n（暂无。你还不知道用户的任何事。）'
    : `[记忆]\n${cards.map((card) => `- ${card.text}`).join('\n')}`

/** [摘要] 段：长对话里更早的内容由摘要承接 */
const summarySection = (summary: Summary | null): string =>
  summary === null ? '' : `[摘要]\n双方此前聊过：${summary.text}`

/** [相关原文] 段：检索到就列原文；没有检索到就明确说没有（规格 §6.5） */
const rawSection = (search: RawSearchResult): string => {
  if (!search.attempted) {
    return ''
  }
  if (search.excerpts.length === 0) {
    return `[相关原文]\n${NO_RECORD_LINE}`
  }
  return `[相关原文]\n${search.excerpts.map((excerpt) => excerpt.line).join('\n')}`
}

const STATIC_TAIL = `${SEARCH_HISTORY_TOOL_LINE}

关于「记得」：
- 只能依据 [记忆] 与 [相关原文] 里明确写出的内容，说「记得」「上次」「之前」。
- 这两段为空、或写着「暂无」「没有检索到」时，不许说记得，直接说没有印象。
- 不许把用户这一句里刚说的话，说成「你上次提过」。`

/**
 * 动态状态（情绪 / 亲近 / 未解开的事）。
 *
 * `latest_reminder` 只接受固定五项、追加内容会被服务端拒绝，所以心情不能放那里；
 * 放在 system 的最末尾：稳定前缀（角色/记忆/摘要/原文）仍是同一段文本，context cache 依旧命中，
 * 逐轮变化的部分只在尾部，符合规格 §7「任何逐轮变化的字段都不得进入稳定前缀」。
 */
const stateSection = (roleId: string): string => {
  const line = moodReminderLine(roleId)
  if (!line) {
    return ''
  }
  return `[当前状态]（只影响说话方式，不改变判断与边界）\n${line}`
}

const composeSystem = (
  role: Role,
  cards: MemoryCard[],
  summary: Summary | null,
  search: RawSearchResult
): string => {
  const sections = [
    roleSection(role),
    memorySection(cards),
    summarySection(summary),
    rawSection(search),
    STATIC_TAIL,
    stateSection(role.id),
    ...(search.excerpts.length > 0 ? [RAW_PRECEDENCE_LINE] : []),
  ]
  return sections.filter((section) => section !== '').join('\n\n')
}

/* ---------------- messages 与预算 ---------------- */

const messageTextForEstimate = (message: MessageParam): string => {
  if (typeof message.content === 'string') {
    return message.content
  }
  return message.content
    .map((block) => {
      if (block.type === 'text') {
        return block.text
      }
      // 文件块按固定开销估算，不读原件
      return block.type === 'image' || block.type === 'document' ? ' '.repeat(300) : ''
    })
    .join('')
}

const estimateMessages = (messages: MessageParam[]): number =>
  messages.reduce((total, message) => total + estimateTokens(messageTextForEstimate(message)), 0)

const buildMessages = (
  rounds: [UserMessage, AssistantMessage][],
  question: UserMessage,
  prefix: AssistantMessage | undefined,
  thinking: boolean,
  latestReminder: string
): MessageParam[] =>
  toRequestMessages(
    rounds.flatMap(([user, reply]) => [user, reply]),
    question,
    prefix,
    thinking,
    latestReminder
  )

export const buildCompanionPrompt = async (
  turn: CompanionTurn
): Promise<CompanionPrompt | null> => {
  const { session, role, question } = turn
  const signal = chainSignal(turn.signal)
  try {
    // ① 读取记忆：判维度单独发一次请求，失败兜底「沟通方式」（规格 §6.3）
    const historyLines = turn.history
      .filter((message): message is UserMessage => message.role === 'user')
      .slice(-3)
      .map((message) => message.content)
    const memory = await retrieveMemory(
      role,
      question.content.trim(),
      historyLines,
      session.id,
      signal
    ).catch(
      () => ({ cards: [] as MemoryCard[], judged: false })
    )

    // ② 原文检索：锚点词 / 卡片为 0 / 只有结论没有过程时触发（规格 §6.5）
    const search = shouldSearchRaw(question.content, memory.cards.length)
      ? await searchRawMessages(role.id, question.content, session.id, signal).catch(
          () => EMPTY_SEARCH
        )
      : EMPTY_SEARCH

    // ③ 摘要：当前分支上已覆盖的内容不再逐字放进请求（规格 §8）
    const summary = await loadBranchSummary(session).catch(() => null)

    // 摘要覆盖到的消息整段跳过；「忘掉这轮」的消息不进入上下文（规格 §11.3）
    const visible = getVisibleMessages(session)
    const boundary = summary
      ? visible.findIndex((message) => message.id === summary.coveredUpTo)
      : -1
    const coveredIds =
      boundary < 0 ? new Set<string>() : new Set(visible.slice(0, boundary + 1).map((m) => m.id))
    const history = turn.history.filter(
      (message) => message.excluded !== true && !coveredIds.has(message.id)
    )

    // 最近 20 轮：只按整轮裁剪，绝不拆开「提问 + 回答」与工具调用配对
    const allRounds = getContextRounds(history)
    let rounds = allRounds.slice(-MAX_RECENT_ROUNDS)
    let cards = memory.cards
    let currentSearch = search

    const latestReminder =
      turn.latestReminder ??
      turn.prefix?.latestReminder ??
      createLatestReminder(useSettings.getState(), new Date())
    const thinking = turn.prefix?.thinking ?? false

    const compose = () => {
      const system = composeSystem(role, cards, summary, currentSearch)
      const messages = buildMessages(rounds, question, turn.prefix, thinking, latestReminder)
      return { system, messages }
    }

    let prompt = compose()
    const overBudget = () =>
      estimateTokens(prompt.system) + estimateMessages(prompt.messages) > CONTEXT_TOKEN_LIMIT

    // 裁剪顺序：先砍最早的历史（规格 §7）
    while (overBudget() && rounds.length > MIN_RECENT_ROUNDS) {
      rounds = rounds.slice(1)
      prompt = compose()
    }
    // 再砍记忆卡；角色卡永不裁
    if (overBudget() && cards.length > 0) {
      cards = []
      prompt = compose()
    }
    // 极端情况（单轮消息极长）才放弃原文段：时间/记忆的优先级高于原文
    if (overBudget() && currentSearch.excerpts.length > 0) {
      currentSearch = { ...currentSearch, excerpts: [] }
      prompt = compose()
    }

    return {
      system: prompt.system,
      messages: prompt.messages,
      cardIds: cards.map((card) => card.id),
      searched: search.attempted,
      noRecord: search.attempted && search.excerpts.length === 0,
    }
  } catch {
    // 出错时退回上游默认拼装，保证还能继续说话
    return null
  }
}
