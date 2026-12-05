/**
 * 记忆读取（规格 §6.3）：回答之前，单独发请求判断维度，再按维度捞卡排序。
 * 失败兜底：只用「沟通方式」维度。返回的卡片正文进入 system 的 [记忆] 段。
 *
 * 这一层只负责「挑出该带哪些卡」，权重 +0.05 由 store 在 build 成功后统一调用
 * hooks.onCardsUsed 落一次，避免重复累加。
 */
import type { CreateMessageRequest } from '../api/types.js'
import { completeJson } from '../api/complete.js'
import { CARD_TYPES, type CardType, type MemoryCard, type Role } from '../companion/types.js'
import { tokenize } from '../search/indexer.js'
import { useSettings } from '../settings.js'
import { activeCards, readCards } from './cards.js'
import { DIMENSION_SYSTEM, dimensionInput } from './prompts.js'
import { recordMemoryUsage } from './usage.js'

/** 每维度最多 2 张、总计最多 6 张（规格 §6.3） */
const PER_DIMENSION_LIMIT = 2
const TOTAL_LIMIT = 6
/** 维度判断最多选 3 个（规格 §6.3） */
const DIMENSION_LIMIT = 3
/** 维度判断失败时的兜底维度（规格 §6.3） */
const FALLBACK_DIMENSION: CardType = '沟通方式'
/** 记忆功能统一用 deepseek-flash（规格 §6.2） */
const MEMORY_MODEL = 'deepseek-flash'

export type RetrievedMemory = {
  cards: MemoryCard[]
  /** 维度判断是否成功；失败时已用「沟通方式」兜底 */
  judged: boolean
}

const completionBody = (system: string, user: string): CreateMessageRequest => ({
  model: MEMORY_MODEL,
  system,
  messages: [{ role: 'user', content: user }],
  thinking: { type: 'disabled' },
  tools: [],
  safety_check: { level: 'high' },
})

const isCardType = (value: string): value is CardType =>
  (CARD_TYPES as readonly string[]).includes(value)

/** 解析维度判断结果：最多 3 个、去重、只保留合法维度；空结果视为失败 */
const parseDimensions = (value: unknown): CardType[] | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const types = (value as { types?: unknown }).types
  if (!Array.isArray(types)) {
    return null
  }
  const result: CardType[] = []
  for (const item of types) {
    if (typeof item !== 'string') {
      continue
    }
    const name = item.trim()
    if (isCardType(name) && !result.includes(name)) {
      result.push(name)
    }
    if (result.length >= DIMENSION_LIMIT) {
      break
    }
  }
  return result.length > 0 ? result : null
}

/** 判维度：输入只有本轮发言 + 九个维度名；请求失败或解析失败返回 null */
const judgeDimensions = async (
  question: string,
  signal?: AbortSignal
): Promise<CardType[] | null> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey || !question.trim()) {
    return null
  }
  const controller = new AbortController()
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
    }
  }
  try {
    const { value, usage } = await completeJson<CardType[]>(
      apiKey,
      completionBody(DIMENSION_SYSTEM, dimensionInput(question)),
      controller.signal,
      parseDimensions
    )
    recordMemoryUsage('retrieve', usage)
    return value
  } catch {
    return null
  }
}

/* ---------------- 按维度捞卡 ---------------- */

type ScoredCard = { card: MemoryCard; score: number }

const tokenSet = (text: string): Set<string> => new Set(tokenize(text))

/** 标签命中：标签整体出现在句子里，或标签分词后与句中词有交集 */
const tagHit = (tag: string, question: string, questionTokens: Set<string>): boolean => {
  const value = tag.trim().toLowerCase()
  if (!value) {
    return false
  }
  if (question.toLowerCase().includes(value)) {
    return true
  }
  for (const token of tokenize(value)) {
    if (questionTokens.has(token)) {
      return true
    }
  }
  return false
}

/**
 * 相关度：标签命中权重最高，其次是两字词重合，最后是单字兜底。
 * 规格 §6.3：tags 与句中关键词有交集，或正文与该句有字符重合。
 */
const scoreCard = (card: MemoryCard, question: string, questionTokens: Set<string>): number => {
  let tagHits = 0
  for (const tag of card.tags) {
    if (tagHit(tag, question, questionTokens)) {
      tagHits += 1
    }
  }
  let wordHits = 0
  let charHits = 0
  for (const token of tokenSet(card.text)) {
    if (!questionTokens.has(token)) {
      continue
    }
    if (token.length >= 2) {
      wordHits += 1
    } else {
      charHits += 1
    }
  }
  if (tagHits === 0 && wordHits === 0 && charHits < 2) {
    return 0
  }
  return tagHits * 3 + wordHits * 2 + Math.min(charHits, 6) * 0.3
}

/** 同一维度内：相关度 × weight 排序（规格 §6.3） */
const pickFromDimension = (
  cards: MemoryCard[],
  type: CardType,
  question: string,
  questionTokens: Set<string>
): ScoredCard[] => {
  const scored: ScoredCard[] = []
  for (const card of cards) {
    if (card.type !== type) {
      continue
    }
    const relevance = scoreCard(card, question, questionTokens)
    if (relevance > 0) {
      scored.push({ card, score: relevance * card.weight })
    }
  }
  if (scored.length === 0) {
    // 「沟通方式」是兜底维度：没有关键词交集时按权重给最该带的两张，
    // 否则判维度失败时等于什么也没带（规格 §6.3 兜底的意义）。
    if (type === FALLBACK_DIMENSION) {
      return cards
        .filter((card) => card.type === type)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, PER_DIMENSION_LIMIT)
        .map((card) => ({ card, score: card.weight }))
    }
    return []
  }
  return scored
    .sort((a, b) => b.score - a.score || b.card.weight - a.card.weight)
    .slice(0, PER_DIMENSION_LIMIT)
}

/**
 * 按判断出的维度捞卡：每维度 ≤2、总计 ≤6，跨维度去重。
 * historyLines 用于「本轮发言太短、一个词都匹配不上」时补一点上下文关键词。
 */
const collectCards = (
  cards: MemoryCard[],
  dimensions: CardType[],
  question: string,
  historyLines: string[]
): MemoryCard[] => {
  const active = activeCards(cards)
  const baseTokens = tokenSet(question)
  let questionTokens = baseTokens
  if ([...baseTokens].length === 0 && historyLines.length > 0) {
    questionTokens = tokenSet(historyLines.slice(-2).join('\n'))
  }

  const result: MemoryCard[] = []
  const seen = new Set<string>()
  for (const dimension of dimensions) {
    for (const { card } of pickFromDimension(active, dimension, question, questionTokens)) {
      if (seen.has(card.id)) {
        continue
      }
      seen.add(card.id)
      result.push(card)
      if (result.length >= TOTAL_LIMIT) {
        return result
      }
    }
  }

  if (result.length === 0 && historyLines.length > 0) {
    // 关键词扩到最近两句历史，避免「嗯」「然后呢」这类短句捞不到任何卡
    const extended = tokenSet(historyLines.slice(-2).join('\n'))
    for (const dimension of dimensions) {
      for (const { card } of pickFromDimension(active, dimension, question, extended)) {
        if (!seen.has(card.id)) {
          seen.add(card.id)
          result.push(card)
        }
        if (result.length >= TOTAL_LIMIT) {
          return result
        }
      }
    }
  }
  return result
}

/** 读取记忆：判维度（单独请求）→ 按维度捞卡 → 相关度 × weight 排序 */
export const retrieveMemory = async (
  role: Role,
  question: string,
  historyLines: string[],
  chatId: string,
  signal?: AbortSignal
): Promise<RetrievedMemory> => {
  // 读取维度判断只需要数据，不驱动界面状态：用 readCards 避免换掉 useCards 的数组引用
  const allCards = await readCards(role.id).catch(() => [] as MemoryCard[])
  const shared = useSettings.getState().memorySharedAcrossChats !== false
  // 防御：即使读到别的角色的文件，也不允许跨角色使用
  const roleCards = allCards.filter((card) => card.roleId === role.id)
  // 关闭互通：只保留本会话提取的卡；sourceChatId 为空的旧卡/手动卡视为公共卡，两种模式都可见
  const cards = shared
    ? roleCards
    : roleCards.filter((card) => card.sourceChatId === null || card.sourceChatId === chatId)
  const judged = await judgeDimensions(question, signal)
  const dimensions = judged ?? [FALLBACK_DIMENSION]
  const picked = collectCards(cards, dimensions, question, historyLines)
  return { cards: picked, judged: judged !== null }
}
