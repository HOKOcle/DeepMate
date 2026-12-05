/**
 * 记忆写入（规格 §6.2）：回答结束后，后台单独发一次请求抽取卡片。
 *
 * 触发条件（全部满足）：角色 autoMemory 为真、全局自动记忆开启、用户本轮发言超过 15 字、
 * 不是重新生成中的中间稿（后两条由调用方 hooks 判断，这里再兜一次底）。
 *
 * 约束：单独请求、每次最多 6 条、单条 ≤200 字、evidence 必须逐字出现在输入里、
 * 同角色串行、提取期间用户改过卡则丢弃本次结果、冲突旧卡标 supersededBy 不删除。
 */
import { completeJson } from '../api/complete.js'
import type { CreateMessageRequest } from '../api/types.js'
import { createId } from '../../utils/id.js'
import { withTimeout } from '../../utils/abort.js'
import { CARD_TYPES, type CardType, type MemoryCard, type Role } from '../companion/types.js'
import { useSettings } from '../settings.js'
import { cardsPath } from '../storage/paths.js'
import { readVersioned } from '../storage/records.js'
import {
  activeCards,
  archiveOverflow,
  cardsSignature,
  INITIAL_WEIGHT,
  mergeFactTexts,
  normalizeCardText,
  persistCards,
  readCards,
  useCards,
} from './cards.js'
import { EXTRACTION_SYSTEM, extractionInput } from './prompts.js'
import { recordMemoryUsage } from './usage.js'

/** 合并两条证据：去重后用「；」连接，整体限长 300（evidence 字段上限） */
const joinEvidence = (left: string, right: string): string => {
  const parts = [left, right]
    .flatMap((value) => value.split(/[；;]/))
    .map((value) => value.trim())
    .filter((value) => value !== '')
  return [...new Set(parts)].join('；').slice(0, 300)
}

/** 每次最多 6 条（规格 §6.2） */
const MAX_CARDS = 6
/** evidence 校验失败时降权保留的权重（不进默认检索） */
const UNVERIFIED_WEIGHT = 0.3
/** 用户本轮发言不足 5 字才跳过提取（短句常带信息，如「原味」「不吃香菜」） */
const MIN_QUESTION_LENGTH = 4
/** ctx 只记一句话，限长 */
const CTX_LIMIT = 120
/** 已有卡片正文最多带多少字符，避免历史很长时提示词爆炸 */
const EXISTING_CARDS_CHAR_LIMIT = 6_000
/** 每个维度最多列多少张已有卡 */
const EXISTING_PER_TYPE = 12
/** 记忆功能统一用 deepseek-flash（规格 §6.2） */
const MEMORY_MODEL = 'deepseek-flash'
/** 单次提取请求的硬超时（毫秒）；超时按失败处理，队列继续往下走 */
const EXTRACTION_TIMEOUT_MS = 30_000

/** 记忆提取链路诊断：只在开发构建里输出，定位「提取没生效」发生在哪一步 */
const memoryDebug = (...args: unknown[]) => {
  if (process.env.NODE_ENV !== 'production') {
    // eslint-disable-next-line no-console
    console.warn('[memory]', ...args)
  }
}

const skip = (reason: string): 0 => {
  memoryDebug('runExtraction skip:', reason)
  return 0
}

export type ExtractInput = {
  role: Role
  /** 用户本轮原话 */
  question: string
  /** 用于 evidence 逐字校验的输入全文 */
  evidenceSource: string
  sourceMsgId: string
  /** 本轮所属会话；写进卡片的 sourceChatId，用于按会话隔离记忆 */
  sourceChatId: string
  /** 用户在本轮开始后手动改卡的次数，变化则丢弃结果 */
  cardsRevision: number
  signal: AbortSignal
}

type RawCard = {
  type: string
  text: string
  tags: string[]
  evidence: string
  ctx: string
  conflictWith: string | null
}

type CardsFile = { cards?: MemoryCard[] }

/* ---------------- 串行执行与取消 ---------------- */

/** 同角色的提取任务串行（规格 §6.2）：hooks 已经串行，这里再保证一次，避免其他入口并发 */
const queues = new Map<string, Promise<void>>()
const controllers = new Map<string, Set<AbortController>>()

const trackController = (roleId: string, controller: AbortController) => {
  const set = controllers.get(roleId) ?? new Set<AbortController>()
  set.add(controller)
  controllers.set(roleId, set)
}

const releaseController = (roleId: string, controller: AbortController) => {
  const set = controllers.get(roleId)
  if (!set) {
    return
  }
  set.delete(controller)
  if (set.size === 0) {
    controllers.delete(roleId)
  }
}

const serialize = <T>(roleId: string, task: () => Promise<T>): Promise<T> => {
  const previous = queues.get(roleId) ?? Promise.resolve()
  const next = previous.then(task, task)
  queues.set(
    roleId,
    next.then(
      () => undefined,
      () => undefined
    )
  )
  return next
}

/** 切换角色 / 离开会话时中止该角色正在进行的提取（规格 §6.2） */
export const cancelExtraction = (roleId: string) => {
  const set = controllers.get(roleId)
  if (!set) {
    return
  }
  for (const controller of set) {
    controller.abort()
  }
  set.clear()
}

/* ---------------- 输出解析与校验 ---------------- */

const completionBody = (user: string): CreateMessageRequest => ({
  model: MEMORY_MODEL,
  system: EXTRACTION_SYSTEM,
  messages: [{ role: 'user', content: user }],
  thinking: { type: 'disabled' },
  tools: [],
  safety_check: { level: 'high' },
})

const parseExtraction = (value: unknown): RawCard[] | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  // 兼容两种输出：{"cards":[...]} 与直接输出数组
  const rawCards = Array.isArray(value)
    ? value
    : (value as { cards?: unknown }).cards
  if (!Array.isArray(rawCards)) {
    return null
  }
  const result: RawCard[] = []
  for (const item of rawCards) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const record = item as Record<string, unknown>
    if (typeof record.text !== 'string') {
      continue
    }
    result.push({
      type: typeof record.type === 'string' ? record.type.trim() : '',
      text: record.text,
      tags: Array.isArray(record.tags)
        ? record.tags.filter((tag): tag is string => typeof tag === 'string')
        : [],
      evidence: typeof record.evidence === 'string' ? record.evidence : '',
      ctx: typeof record.ctx === 'string' ? record.ctx : '',
      conflictWith:
        typeof record.conflictWith === 'string' && record.conflictWith.trim()
          ? record.conflictWith.trim()
          : null,
    })
  }
  return result
}

const isCardType = (value: string): value is CardType =>
  (CARD_TYPES as readonly string[]).includes(value)

/**
 * 维度归一化：模型偶尔写成「饮食偏好」「人际交往」这类带后缀的写法。
 * 只做包含关系的最近映射，不猜语义；对不上九维度的条目仍然丢弃。
 */
const TYPE_ALIASES: readonly [RegExp, CardType][] = [
  [/偏好/, '偏好'],
  [/日常|生活|作息|习惯/, '日常'],
  [/人际|朋友|家人|亲人/, '人际'],
  [/我们|约定|共同/, '我们'],
  [/经历|过往|过去/, '经历'],
  [/目标|愿望|计划/, '目标'],
  [/沟通|语气|称呼|回答方式/, '沟通方式'],
  [/特性|特点|性格/, '特性'],
  [/情绪|安慰|支持/, '情绪支持'],
]

const resolveCardType = (raw: string): CardType | null => {
  const value = raw.trim()
  if (isCardType(value)) {
    return value
  }
  for (const [pattern, type] of TYPE_ALIASES) {
    if (pattern.test(value)) {
      return type
    }
  }
  return null
}

const stripQuotes = (text: string): string =>
  text
    .trim()
    .replace(/^[「『"'“]+/, '')
    .replace(/[」』"'”]+$/, '')
    .trim()

/** evidence 必须能在输入中逐字找到（规格 §6.2）；允许空白差异，不做同义改写匹配 */
const evidenceMatches = (evidence: string, source: string): boolean => {
  const value = stripQuotes(evidence)
  if (!value) {
    return false
  }
  if (source.includes(value)) {
    return true
  }
  const compact = (text: string) => text.replace(/\s+/g, '')
  return compact(source).includes(compact(value))
}

/** 已有卡片按维度列给模型看，用于判断冲突与去重 */
const formatExistingCards = (cards: MemoryCard[]): string => {
  const active = activeCards(cards)
  if (active.length === 0) {
    return ''
  }
  const lines: string[] = []
  let chars = 0
  for (const type of CARD_TYPES) {
    const matched = active
      .filter((card) => card.type === type)
      .sort((a, b) => b.weight - a.weight || b.createdAt - a.createdAt)
      .slice(0, EXISTING_PER_TYPE)
    if (matched.length === 0) {
      continue
    }
    lines.push(`[${type}]`)
    for (const card of matched) {
      const line = `${card.id}｜${type}｜${card.text}`
      if (chars + line.length > EXISTING_CARDS_CHAR_LIMIT) {
        return lines.join('\n')
      }
      lines.push(line)
      chars += line.length
    }
  }
  return lines.join('\n')
}

/* ---------------- 落库 ---------------- */

type ValidatedCard = {
  type: CardType
  text: string
  tags: string[]
  evidence: string
  ctx: string
  verified: boolean
  conflictWith: string | null
}

const validateCards = (
  raw: RawCard[],
  input: ExtractInput,
  existing: MemoryCard[]
): ValidatedCard[] => {
  const existingIds = new Set(existing.filter((card) => card.supersededBy === null).map((card) => card.id))
  const existingTexts = new Set(existing.map((card) => normalizeCardText(card.text).toLowerCase()))
  const seen = new Set<string>()
  const result: ValidatedCard[] = []
  for (const item of raw) {
    const text = normalizeCardText(item.text)
    const type = resolveCardType(item.type)
    if (!text || !type) {
      continue
    }
    const key = text.toLowerCase()
    if (seen.has(key) || existingTexts.has(key)) {
      continue
    }
    seen.add(key)
    const conflictWith =
      item.conflictWith && existingIds.has(item.conflictWith) ? item.conflictWith : null
    result.push({
      type,
      text,
      tags: item.tags
        .map((tag) => tag.trim().slice(0, 20))
        .filter((tag) => tag !== '')
        .slice(0, 6),
      evidence: item.evidence.trim().slice(0, 300),
      ctx: item.ctx.trim().slice(0, CTX_LIMIT),
      verified: evidenceMatches(item.evidence, input.evidenceSource),
      conflictWith,
    })
    if (result.length >= MAX_CARDS) {
      break
    }
  }
  return result
}

const toMemoryCard = (roleId: string, input: ExtractInput, card: ValidatedCard): MemoryCard => ({
  id: createId(),
  roleId,
  type: card.type,
  text: card.text,
  tags: card.tags,
  evidence: card.evidence,
  ctx: card.ctx,
  sourceMsgId: input.sourceMsgId,
  sourceChatId: input.sourceChatId,
  weight: card.verified ? INITIAL_WEIGHT : UNVERIFIED_WEIGHT,
  supersededBy: null,
  keep: false,
  createdAt: Date.now(),
  lastUsed: 0,
  enabled: true,
  // evidence 对不上原文的卡不丢弃，降权保留并标 unverified，不进入默认检索（规格 §19）
  unverified: !card.verified,
  archived: false,
})

const runExtraction = async (input: ExtractInput, controller: AbortController): Promise<number> => {
  const { role } = input
  const settings = useSettings.getState()
  if (!role.autoMemory || !settings.autoMemoryGlobal || !settings.apiKey) {
    return skip(
      `autoMemory=${role.autoMemory} global=${settings.autoMemoryGlobal} hasKey=${Boolean(settings.apiKey)}`
    )
  }
  const question = input.question.trim()
  if (question.length <= MIN_QUESTION_LENGTH) {
    return skip(`发言长度 ${question.length} <= ${MIN_QUESTION_LENGTH}`)
  }
  // 排队期间用户改过卡（revision 变化）就放弃这次提取
  if (settings.memoryRevision !== input.cardsRevision) {
    return skip('排队期间改过卡')
  }
  // 快照：卡片文件内容签名 + 内存卡片内容签名。
  // 不能用数组引用判断「用户改过卡」——loadCards / 界面刷新都会换一个新数组引用（内容并没变），
  // 引用比较会把正常刷新误判成改卡，导致每次提取结果都被丢弃。
  // readCards 不改变内存状态，避免后台提取把界面切到别的角色。
  const cardsBefore = await readCards(role.id)
  const stateBefore = useCards.getState()
  const stateSignature =
    stateBefore.roleId === role.id ? cardsSignature(stateBefore.cards) : null
  const signature = cardsSignature(cardsBefore)
  const revisionAtStart = useSettings.getState().memoryRevision

  // 后台请求必须有硬超时：请求挂死会把同角色的串行提取队列一起堵住
  const timeout = withTimeout(controller.signal, EXTRACTION_TIMEOUT_MS)
  let result: Awaited<ReturnType<typeof completeJson<RawCard[]>>>
  try {
    result = await completeJson<RawCard[]>(
      settings.apiKey,
      completionBody(extractionInput(question, formatExistingCards(cardsBefore))),
      timeout.signal,
      parseExtraction
    )
  } finally {
    timeout.dispose()
  }
  const { value, usage } = result
  recordMemoryUsage('extract', usage)
  memoryDebug(
    'completeJson:',
    value === null ? '解析失败/空' : `cards=${value.length}`,
    'aborted=',
    controller.signal.aborted,
    value === null ? '' : JSON.stringify(value).slice(0, 300)
  )
  if (controller.signal.aborted || value === null || value.length === 0) {
    return skip('模型结果为空或解析失败')
  }

  const validated = validateCards(value, input, cardsBefore)
  memoryDebug(
    'validateCards:',
    JSON.stringify(validated.map((card) => ({ type: card.type, verified: card.verified })))
  )
  if (validated.length === 0) {
    return skip('校验后没有可落库的卡（维度非法/重复/证据）')
  }

  // 提取期间用户手动改过卡 / 换了角色：丢弃本次结果（规格 §6.2）。
  // 内存里的比较同样按内容签名：只判断「卡片内容是否真的变了」，
  // loadCards / 界面刷新换来的新数组引用不算改卡。
  if (useSettings.getState().memoryRevision !== revisionAtStart) {
    return skip('提取期间改过卡(revision)')
  }
  if (stateSignature !== null) {
    const stateNow = useCards.getState()
    if (stateNow.roleId === role.id && cardsSignature(stateNow.cards) !== stateSignature) {
      return skip('提取期间内存卡片内容变了')
    }
  }
  const file = await readVersioned<CardsFile>(cardsPath(role.id), 'cards')
  const fresh = (file?.cards ?? []).map((card) => ({ ...card, roleId: role.id }))
  if (cardsSignature(fresh) !== signature) {
    return skip('提取期间卡片文件变了')
  }
  if (controller.signal.aborted) {
    return skip('落库前被取消')
  }

  // 同一维度下「同主语、同谓语、只差宾语」的事实合并成一条卡（保守：合不了就保留两条）。
  // 两处合并：① 本次提取结果内部；② 与已有活跃卡合并（「他喜欢喝可乐」+「他喜欢吃薯片」→ 一条）。
  const pendingUpdates = new Map<string, { text: string; evidence: string; tags: string[] }>()
  const mergedBatch: ValidatedCard[] = []
  for (const candidate of validated) {
    const batchHost = mergedBatch.find(
      (item) =>
        item.type === candidate.type && mergeFactTexts(item.text, candidate.text) !== null
    )
    if (batchHost) {
      const merged = mergeFactTexts(batchHost.text, candidate.text)
      if (merged !== null) {
        batchHost.text = merged
        batchHost.evidence = joinEvidence(batchHost.evidence, candidate.evidence)
        batchHost.tags = [...new Set([...batchHost.tags, ...candidate.tags])].slice(0, 8)
        continue
      }
    }
    const existingHost = fresh.find(
      (card) =>
        card.type === candidate.type &&
        card.enabled &&
        !card.archived &&
        !card.keep && // 用户手动 pin 的卡不自动改写
        !card.unverified &&
        card.supersededBy === null &&
        mergeFactTexts(card.text, candidate.text) !== null
    )
    if (existingHost) {
      const pending = pendingUpdates.get(existingHost.id)
      const merged = mergeFactTexts(pending?.text ?? existingHost.text, candidate.text)
      if (merged !== null) {
        pendingUpdates.set(existingHost.id, {
          text: merged,
          evidence: joinEvidence(pending?.evidence ?? existingHost.evidence, candidate.evidence),
          tags: [...new Set([...(pending?.tags ?? existingHost.tags), ...candidate.tags])].slice(0, 8),
        })
        continue
      }
    }
    mergedBatch.push({ ...candidate })
  }

  const createdByCandidate = new Map<ValidatedCard, MemoryCard>()
  const created = mergedBatch.map((card) => {
    const memoryCard = toMemoryCard(role.id, input, card)
    createdByCandidate.set(card, memoryCard)
    return memoryCard
  })
  // 冲突不删除旧卡，只标 supersededBy，读取时跳过（规格 §6.2）
  const supersede = new Map<string, string>()
  for (const [candidate, memoryCard] of createdByCandidate) {
    if (candidate.conflictWith) {
      supersede.set(candidate.conflictWith, memoryCard.id)
    }
  }
  const next = fresh.map((card) => {
    const pending = pendingUpdates.get(card.id)
    const updated = pending ? { ...card, ...pending } : card
    const by = supersede.get(card.id)
    return by ? { ...updated, supersededBy: by } : updated
  })
  memoryDebug(
    'persist:',
    created.length,
    'cards,',
    pendingUpdates.size,
    'merged into existing, role',
    role.id
  )
  await persistCards(role.id, [...next, ...created])
  // 单角色活跃卡超过 1000 张时归档低权重旧卡（规格 §6.4）
  await archiveOverflow(role.id)
  return created.length + pendingUpdates.size
}

/** 抽取记忆卡：串行 + 可取消；返回本次新增的卡片数 */
export const extractCards = (input: ExtractInput): Promise<number> => {
  const controller = new AbortController()
  const onAbort = () => controller.abort(input.signal.reason)
  if (input.signal.aborted) {
    controller.abort(input.signal.reason)
  } else {
    input.signal.addEventListener('abort', onAbort, { once: true })
  }
  trackController(input.role.id, controller)
  return serialize(input.role.id, async () => {
    try {
      if (controller.signal.aborted) {
        return 0
      }
      return await runExtraction(input, controller)
    } catch (error) {
      if (!controller.signal.aborted) {
        // eslint-disable-next-line no-console
        console.error('[memory] extract failed', error)
      }
      return 0
    } finally {
      input.signal.removeEventListener('abort', onAbort)
      releaseController(input.role.id, controller)
    }
  })
}
