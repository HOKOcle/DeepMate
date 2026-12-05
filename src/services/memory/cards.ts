/**
 * 记忆卡读写（规格 §6）：roles/{roleId}/cards.json。
 *
 * 卡片是底层数据，记忆页展示时拼成连续文本；所有修改都经过这里，保证权重、作废、归档规则一致。
 */
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { CARD_TYPES, type CardType, type MemoryCard, type Role } from '../companion/types.js'
import type { MemorySection, MemorySentence } from '../dataTypes.js'
import { cardsPath } from '../storage/paths.js'
import { readVersioned, writeVersioned } from '../storage/records.js'

/** 单角色活跃卡上限（规格 §6.4） */
export const ACTIVE_CARD_LIMIT = 1000
/** 新建卡权重 */
export const INITIAL_WEIGHT = 0.6
/** 低于该权重自动停用 */
export const MIN_WEIGHT = 0.2
/** 被读取一次 +0.05（规格 §6.4） */
export const READ_BONUS = 0.05
/** 30 天未读 −0.1（规格 §6.4） */
export const DECAY_STEP = 0.1
/** 30 天 */
const MONTH_MS = 30 * 24 * 60 * 60 * 1000
/** 单条正文上限（规格 §6.2） */
export const CARD_TEXT_LIMIT = 200

type CardsFile = { version: number; cards: MemoryCard[] }

type CardsState = {
  roleId: string | null
  cards: MemoryCard[]
  ready: boolean
}

export const useCards = create<CardsState>(() => ({ roleId: null, cards: [], ready: false }))

const writable = (roleId: string) => {
  const state = useCards.getState()
  return state.roleId === roleId
}

const roundWeight = (value: number) => Math.round(value * 100) / 100

/* ---------------- 事实合并（规格 §6.2 的「一句话」写法） ---------------- */

/** 句末标点 */
const SENTENCE_TRAIL = /[。！？!?]+$/
/** 句内切分：保留句末标点，便于逐句合并 */
const SENTENCE_SPLIT = /(?<=[。！？!?])/
/** 宾语里出现这些标点就说明不是「只差宾语」，不合并 */
const OBJECT_FORBIDDEN = /[。！？，、；：,.!?;:（）()「」『』"“”]/
/** 可安全合并的谓语结尾：偏好 / 饮食 / 娱乐 / 收集这类「同一谓语换个宾语」的事实 */
const MERGEABLE_PREDICATE =
  /(喜欢|爱|讨厌|不喜欢|不爱|常|经常|总是|每天|吃|喝|玩|看|听|读|用|买|收|养|穿)$/

/** 去掉首尾空白与句末标点 */
const stripSentence = (text: string): string => text.trim().replace(SENTENCE_TRAIL, '').trim()

/**
 * 保守合并两句「同主语、同谓语、只差宾语」的事实：`他喜欢喝可乐。` + `他喜欢吃薯片。`
 * → `他喜欢喝可乐、吃薯片`。判断不了一律返回 null（宁可不合并，也不硬合）。
 *
 * 合并条件（全部满足）：
 * 1. 两句去掉句末标点后，最长公共前缀 ≥ 2 字，且前缀以可合并谓语结尾；
 * 2. 两个宾语都非空、长度 ≤ 14、不含任何标点；
 * 3. 合并后不超过单条正文上限。
 */
export const mergeFactTexts = (a: string, b: string): string | null => {
  const left = stripSentence(a)
  const right = stripSentence(b)
  if (!left || !right || left === right) {
    return null
  }
  let index = 0
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1
  }
  const prefix = left.slice(0, index)
  const leftObject = left.slice(index)
  const rightObject = right.slice(index)
  if (prefix.length < 2 || !leftObject || !rightObject) {
    return null
  }
  if (!MERGEABLE_PREDICATE.test(prefix)) {
    return null
  }
  if (leftObject.length > 14 || rightObject.length > 14) {
    return null
  }
  if (OBJECT_FORBIDDEN.test(leftObject) || OBJECT_FORBIDDEN.test(rightObject)) {
    return null
  }
  // 宾语互为前缀（「可乐」/「可乐加冰」）时合并会丢信息，保留两条
  if (leftObject.startsWith(rightObject) || rightObject.startsWith(leftObject)) {
    return null
  }
  const merged = `${prefix}${leftObject}、${rightObject}`
  return merged.length > CARD_TEXT_LIMIT ? null : merged
}

/** 一张卡里被模型写成多句（`他 X。他 Y。`）时，按同一规则合并成一句 */
export const mergeFactSentences = (text: string): string => {
  const parts = text
    .split(SENTENCE_SPLIT)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  if (parts.length <= 1) {
    return text.trim()
  }
  const kept: string[] = []
  for (const part of parts) {
    const body = stripSentence(part)
    if (!body) {
      continue
    }
    const previous = kept.at(-1)
    const merged = previous === undefined ? null : mergeFactTexts(previous, body)
    if (merged !== null) {
      kept[kept.length - 1] = merged
    } else {
      kept.push(body)
    }
  }
  return kept.map((part) => `${part}。`).join('')
}

/**
 * 卡片正文归一化：统一主语（「用户」→「他」）、合并同谓语的多句、裁剪到 200 字。
 *
 * 「用户」是给模型看的说明词，不该出现在卡片正文里；提示词已经写了这一条，
 * 但模型爱照抄上下文里的「用户」，这里再滤一次。
 */
export const normalizeCardText = (text: string): string =>
  mergeFactSentences(text.trim().replace(/用户/g, '他')).slice(0, CARD_TEXT_LIMIT)

const normalizeTags = (tags: string[]): string[] => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const tag of tags) {
    const value = tag.trim().slice(0, 20)
    if (value && !seen.has(value)) {
      seen.add(value)
      result.push(value)
    }
  }
  return result.slice(0, 8)
}

/** 只读卡片文件，不改变内存状态：后台任务（提取、归档）用它避免把界面切到别的角色 */
export const readCards = async (roleId: string): Promise<MemoryCard[]> => {
  const file = await readVersioned<CardsFile>(cardsPath(roleId), 'cards')
  // 旧数据没有 sourceChatId：视为公共卡，两种模式下都能读到
  return (file?.cards ?? []).map((card) => ({
    ...card,
    roleId,
    sourceChatId: typeof card.sourceChatId === 'string' ? card.sourceChatId : null,
  }))
}

export const loadCards = async (roleId: string): Promise<MemoryCard[]> => {
  const cards = await readCards(roleId)
  useCards.setState({ roleId, cards, ready: true })
  return cards
}

export const persistCards = async (roleId: string, cards: MemoryCard[]): Promise<void> => {
  await writeVersioned(cardsPath(roleId), { cards })
  if (writable(roleId)) {
    useCards.setState({ cards })
  }
}

/** 活跃卡：启用、未归档、未被取代、非未校验，且权重不低于下限（规格 §6.4） */
export const isActiveCard = (card: MemoryCard): boolean =>
  card.enabled &&
  !card.archived &&
  card.supersededBy === null &&
  !card.unverified &&
  (card.keep || card.weight >= MIN_WEIGHT)

export const activeCards = (cards: MemoryCard[]): MemoryCard[] => cards.filter(isActiveCard)

/**
 * 卡片文件的内容签名：用于「提取期间用户手动改过卡则丢弃本次结果」的比对（规格 §6.2）。
 * 只取会影响记忆内容的字段，避免 lastUsed/weight 之类的读取副作用被误判为用户修改。
 */
export const cardsSignature = (cards: MemoryCard[]): string =>
  cards
    .map((card) =>
      [
        card.id,
        card.type,
        card.text,
        card.enabled ? '1' : '0',
        card.supersededBy ?? '',
        card.archived ? '1' : '0',
        card.unverified ? '1' : '0',
        card.keep ? '1' : '0',
        card.tags.join(','),
      ].join('\u0001')
    )
    .join('\u0002')

export const createCard = async (
  role: Role,
  input: {
    type: CardType
    text: string
    tags?: string[]
    evidence?: string
    ctx?: string
    sourceMsgId?: string | null
    sourceChatId?: string | null
    weight?: number
    keep?: boolean
    unverified?: boolean
  }
): Promise<MemoryCard> => {
  const cards = await loadCards(role.id)
  const card: MemoryCard = {
    id: createId(),
    roleId: role.id,
    type: input.type,
    text: normalizeCardText(input.text),
    tags: normalizeTags(input.tags ?? []),
    evidence: input.evidence ?? '',
    ctx: input.ctx ?? '',
    sourceMsgId: input.sourceMsgId ?? null,
    sourceChatId: input.sourceChatId ?? null,
    weight: roundWeight(input.weight ?? INITIAL_WEIGHT),
    supersededBy: null,
    keep: input.keep ?? false,
    createdAt: Date.now(),
    lastUsed: 0,
    enabled: true,
    unverified: input.unverified ?? false,
    archived: false,
  }
  await persistCards(role.id, [...cards, card])
  return card
}

export const updateCard = async (
  roleId: string,
  cardId: string,
  patch: Partial<
    Pick<MemoryCard, 'text' | 'type' | 'tags' | 'enabled' | 'keep' | 'weight' | 'ctx' | 'evidence'>
  >
): Promise<void> => {
  const cards = await loadCards(roleId)
  const next = cards.map((card) => {
    if (card.id !== cardId) {
      return card
    }
    return {
      ...card,
      ...patch,
      ...(patch.text === undefined ? {} : { text: normalizeCardText(patch.text) }),
      ...(patch.tags === undefined ? {} : { tags: normalizeTags(patch.tags) }),
      ...(patch.weight === undefined ? {} : { weight: roundWeight(patch.weight) }),
    }
  })
  await persistCards(roleId, next)
}

export const deleteCard = async (roleId: string, cardId: string): Promise<void> => {
  const cards = await loadCards(roleId)
  await persistCards(
    roleId,
    cards.filter((card) => card.id !== cardId)
  )
}

/** 被读取一次：权重 +0.05、更新 lastUsed（规格 §6.4） */
export const markCardsUsed = async (roleId: string, cardIds: string[]): Promise<void> => {
  if (cardIds.length === 0) {
    return
  }
  const used = new Set(cardIds)
  const cards = await loadCards(roleId)
  const now = Date.now()
  let changed = false
  const next = cards.map((card) => {
    if (!used.has(card.id)) {
      return card
    }
    changed = true
    return { ...card, weight: roundWeight(Math.min(1, card.weight + READ_BONUS)), lastUsed: now }
  })
  if (changed) {
    await persistCards(roleId, next)
  }
}

/** 用户手动 pin 的卡不衰减；其余按 30 天未读 −0.1 处理，低于 0.2 停用 */
export const decayCards = async (roleId: string, now = Date.now()): Promise<void> => {
  const cards = await loadCards(roleId)
  let changed = false
  const next = cards.map((card) => {
    if (card.keep || card.archived || card.supersededBy !== null) {
      return card
    }
    const idle = now - (card.lastUsed || card.createdAt)
    if (idle < MONTH_MS) {
      return card
    }
    const steps = Math.floor(idle / MONTH_MS)
    const weight = roundWeight(Math.max(0, card.weight - DECAY_STEP * steps))
    if (weight === card.weight) {
      return card
    }
    changed = true
    // 手动停用的卡不因权重变化被重新启用
    return { ...card, weight, enabled: weight >= MIN_WEIGHT ? card.enabled : false }
  })
  if (changed) {
    await persistCards(roleId, next)
  }
}

/** 超出活跃上限时，把权重最低、最久未读的卡归档（文件保留，不参与检索） */
export const archiveOverflow = async (roleId: string): Promise<void> => {
  const cards = await readCards(roleId)
  const active = activeCards(cards)
  if (active.length <= ACTIVE_CARD_LIMIT) {
    return
  }
  const excess = active.length - ACTIVE_CARD_LIMIT
  const victims = new Set(
    [...active]
      .filter((card) => !card.keep)
      .sort((a, b) => a.weight - b.weight || a.lastUsed - b.lastUsed || a.createdAt - b.createdAt)
      .slice(0, excess)
      .map((card) => card.id)
  )
  if (victims.size === 0) {
    return
  }
  await persistCards(
    roleId,
    cards.map((card) => (victims.has(card.id) ? { ...card, archived: true } : card))
  )
}

/** 新卡与旧卡冲突：旧卡标 supersededBy，不删除（规格 §6.2） */
export const supersedeCard = async (
  roleId: string,
  cardId: string,
  byCardId: string
): Promise<void> => {
  const cards = await loadCards(roleId)
  if (!cards.some((card) => card.id === cardId)) {
    return
  }
  await persistCards(
    roleId,
    cards.map((card) => (card.id === cardId ? { ...card, supersededBy: byCardId } : card))
  )
}

/** 删除消息时清空引用它的卡片 sourceMsgId，卡片正文保留（规格 §11.3） */
export const clearCardSource = async (roleId: string, messageId: string): Promise<void> => {
  const cards = await loadCards(roleId)
  if (!cards.some((card) => card.sourceMsgId === messageId)) {
    return
  }
  await persistCards(
    roleId,
    cards.map((card) => (card.sourceMsgId === messageId ? { ...card, sourceMsgId: null } : card))
  )
}

export const cardById = (cards: MemoryCard[], id: string) => cards.find((card) => card.id === id)

export const newCardId = () => createId()

/* ---------------- 记忆页展示（规格 §11.5）：卡片 → 九维度连续文本 ---------------- */

const SENTENCE_END = /[。！？!?…]$/

/** 一句的显示文本：以句号结尾，不加项目符号 */
export const memorySentenceText = (card: MemoryCard): string => {
  const text = card.text.trim()
  if (!text) {
    return ''
  }
  return SENTENCE_END.test(text) ? text : `${text}。`
}

/**
 * 按九维度分段，每段是一串连续句子，并保留「句子 → 卡片」的映射，
 * 记忆页据此做点击区域（规格 §11.5：底层是卡片，展示时拼成连续文本）。
 */
export const buildMemorySections = (cards: MemoryCard[]): MemorySection[] => {
  const sections: MemorySection[] = []
  for (const type of CARD_TYPES) {
    const matched = cards
      .filter((card) => card.type === type && isActiveCard(card))
      .sort((a, b) => a.createdAt - b.createdAt)
    const sentences: MemorySentence[] = []
    for (const card of matched) {
      const text = memorySentenceText(card)
      if (text) {
        sentences.push({ card, text })
      }
    }
    if (sentences.length > 0) {
      sections.push({ type, sentences })
    }
  }
  return sections
}

/** 九维度连续文本：维度名 + 一条接一条的句子（规格 §11.5 的展示样式） */
export const buildMemoryText = (cards: MemoryCard[]): string =>
  buildMemorySections(cards)
    .map((section) => `${section.type}\n${section.sentences.map((item) => item.text).join('')}`)
    .join('\n\n')
