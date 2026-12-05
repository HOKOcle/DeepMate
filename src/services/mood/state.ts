/**
 * 心情状态（规格 §9）：roles/{roleId}/state.json。
 *
 * 设计约束（规格 §9.1 / §9.2 / §9.3）：
 * - 情绪最多三条，每条 = 类型 + 强度（0–1）+ 起因；类型固定八种；
 * - 主情绪 = 强度最高的一条；亲近 0–1；心结独立、不按时间衰减；
 * - 衰减按**时间戳**补算，不按运行时长：新强度 = 旧强度 × 衰减率^经过小时数。
 *   「衰减率」按 (1 + rate)^hours 的保守解释实现：rate 为每小时变化量，
 *   例如生气 −0.05/h → 每小时乘 0.95，三天未打开时 0.95^72 ≈ 0.025，旧情绪接近消散；
 *   想念是唯一递增项（+0.01/h → 每小时乘 1.01）。
 * - 全部读写落文件，不依赖内存监听 / 轮询；同一角色的读改写串行，避免后台任务互相覆盖。
 */
import { createId } from '../../utils/id.js'
import type { Emotion, EmotionType, Knot, KnotState, RoleState } from '../companion/types.js'
import { describeBond, describeEmotion } from '../companion/types.js'
import { statePath } from '../storage/paths.js'
import { readVersioned, writeVersioned } from '../storage/records.js'

const HOUR = 3_600_000

/** 情绪每小时变化量（规格 §9.2）：负值为消退，想念是唯一递增 */
export const EMOTION_RATES: Record<EmotionType, number> = {
  平静: -0.02,
  开心: -0.08,
  低落: -0.03,
  委屈: -0.02,
  生气: -0.05,
  想念: 0.01,
  不安: -0.03,
  得意: -0.06,
}

/** 单次对话造成的强度变化上限（规格 §9.2） */
export const TURN_DELTA_LIMIT = 0.3
/** 同时保存的情绪条数上限（规格 §9.1） */
export const EMOTION_LIMIT = 3
/** 低于该强度视为已消散，不再保留 */
export const EMOTION_FLOOR = 0.02
/** 一天无交流：想念 +0.15、亲近 −0.01（规格 §9.2，强度增量为该行约定值） */
export const ABSENCE_MISSING_PER_DAY = 0.15
export const ABSENCE_BOND_PER_DAY = 0.01
/** 变化记录最多保留的条数（状态页只展示最近 20 条） */
export const LOG_LIMIT = 200

/** 心结阶段词（规格 §9.3）：ui 与提示词共用，避免两处写法不一致 */
export const KNOT_STAGE_WORDS: Record<KnotState, string> = {
  cold: '冷淡',
  raised: '挑明',
  sulking: '闷气',
  softened: '软化',
  resolved: '已解开',
}

/** 心结阶段对说话方式的影响（规格 §9.3 / §9.4，只写进提示词尾注） */
export const KNOT_REMINDER_HINTS: Record<KnotState, string> = {
  cold: '这件事还没过去，先冷淡些，不主动提起',
  raised: '会主动把这件事挑明，要的是说清楚，不是吵架',
  sulking: '表面正常，聊到相关话题会刺一句',
  softened: '已经软下来，但还没完全解开',
  resolved: '',
}

/** 主情绪决定说话方式（规格 §9.4）；只影响语气，不改变任何判断与边界 */
export const EMOTION_SPEECH: Record<EmotionType, string> = {
  平静: '照常说话',
  开心: '话多，会撒娇',
  低落: '话少但接得住',
  委屈: '嘴硬，不用软话',
  生气: '短句，不接玩笑',
  想念: '会先开口',
  不安: '反复确认',
  得意: '会炫耀',
}

/** 主动开口的频率记录（规格 §10.3），随 state.json 落盘 */
export type ProactiveRecord = {
  /** 本自然日（本地时区 YYYY-MM-DD） */
  day: string
  count: number
  /** 最近一次成功主动的时间 */
  lastAt: number
  /** 最近一次尝试的时间；失败后按它退避，避免闹钟空转 */
  lastAttempt?: number
  /** 本自然日的尝试次数：失败重试也要有上限，避免反复唤醒耗电（规格 §10.4） */
  attempts?: number
}

/** 「一天无交流」的补算进度，避免每次打开 App 重复叠加想念 */
export type AbsenceRecord = {
  lastActive: number
  appliedDays: number
}

/** state.json 的完整形态：对外仍是 RoleState，额外带 mood/主动开口自用的落盘字段 */
export type MoodState = RoleState & {
  absence?: AbsenceRecord
  proactive?: ProactiveRecord
}

export const emptyState = (): MoodState => ({
  version: 0,
  emotions: [],
  bond: 0.3,
  knots: [],
  log: [],
})

const cache = new Map<string, MoodState>()

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback)

/* ---------------- 衰减与阶段推进（读取时补算） ---------------- */

/**
 * 新强度 = 旧强度 × (1 + rate)^经过小时数（规格 §9.2）。
 * 负 rate 是消退、正 rate（想念）是累积；都夹在 0–1，低于下限的直接丢弃。
 */
export const decayEmotions = (emotions: Emotion[], now: number): Emotion[] =>
  emotions
    .map((emotion) => {
      const rate = EMOTION_RATES[emotion.type] ?? -0.02
      const hours = Math.max(0, (now - finite(emotion.since, now)) / HOUR)
      const factor = Math.pow(1 + rate, hours)
      return {
        ...emotion,
        intensity: clamp01(finite(emotion.intensity, 0) * factor),
        since: now,
      }
    })
    .filter((emotion) => emotion.intensity >= EMOTION_FLOOR)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, EMOTION_LIMIT)

/** 刚产生冷淡 → 24 小时主动挑明 → 72 小时未解转闷气；软化 / 已解开不再推进（规格 §9.3） */
export const advanceKnot = (knot: Knot, now: number): Knot => {
  if (knot.state === 'resolved' || knot.state === 'softened') {
    return knot
  }
  const hours = Math.max(0, (now - finite(knot.createdAt, now)) / HOUR)
  if (hours >= 72 && (knot.state === 'cold' || knot.state === 'raised')) {
    return { ...knot, state: 'sulking', updatedAt: now }
  }
  if (hours >= 24 && knot.state === 'cold') {
    return { ...knot, state: 'raised', updatedAt: now }
  }
  return knot
}

/* ---------------- 读写 ---------------- */

const readState = async (roleId: string): Promise<MoodState> => {
  const stored = await readVersioned<MoodState>(statePath(roleId), 'state')
  const base = stored ?? emptyState()
  const now = Date.now()
  return {
    ...base,
    emotions: decayEmotions(base.emotions, now),
    knots: base.knots.map((knot) => advanceKnot(knot, now)),
  }
}

/** 同一角色的状态读改写串行，后台任务（情绪 / 心结 / 主动开口）不会互相覆盖 */
const queues = new Map<string, Promise<unknown>>()
const enqueue = <T>(roleId: string, task: () => Promise<T>): Promise<T> => {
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

/** 读取并按时间戳补算衰减 / 心结阶段；不写盘（写盘只发生在真正变化时） */
export const loadState = (roleId: string): Promise<MoodState> =>
  enqueue(roleId, async () => {
    const state = await readState(roleId)
    cache.set(roleId, state)
    return state
  })

export const saveState = (state: RoleState, roleId: string): Promise<void> =>
  enqueue(roleId, async () => {
    cache.set(roleId, state)
    await writeVersioned(statePath(roleId), state)
  })

/** 读-改-写：所有情绪、心结、频率记录的变化都经过它 */
export const updateState = (
  roleId: string,
  update: (state: MoodState) => MoodState
): Promise<MoodState> =>
  enqueue(roleId, async () => {
    const current = await readState(roleId)
    const next = update(current)
    cache.set(roleId, next)
    // 没有实际变化就不落盘（例如一天无交流已经补算过），省一次写文件
    if (next !== current) {
      await writeVersioned(statePath(roleId), next)
    }
    return next
  })

/** 同步读缓存给提示词用；未加载时返回 undefined，不阻塞流式请求 */
export const cachedState = (roleId: string | null): MoodState | undefined =>
  roleId ? cache.get(roleId) : undefined

/* ---------------- 提示词尾注（§9.4） ---------------- */

/**
 * 情绪、亲近、未解开的事，写成词，进 latest_reminder 的动态尾注。
 * 只描述「怎么说」，不改任何结论与边界（规格 §9.4）。
 */
export const moodReminderLine = (roleId: string | null): string => {
  const state = cachedState(roleId)
  if (!state) {
    return ''
  }
  const main = state.emotions[0]
  const emotionWord = main ? describeEmotion(main) : '平静'
  const speech = main ? EMOTION_SPEECH[main.type] : EMOTION_SPEECH.平静
  const bondWord = describeBond(state.bond)
  const bondSpeech =
    state.bond >= 0.65 ? '随意，会提旧事，偶尔嘴硬' : state.bond <= 0.35 ? '客气，不开玩笑' : '自然'
  const parts = [
    `情绪：${emotionWord}（${speech}；只影响说话方式，不改变判断与边界）`,
    `亲近：${bondWord}（${bondSpeech}）`,
  ]
  const knot = state.knots.find((item) => item.state !== 'resolved')
  if (knot) {
    const hint = KNOT_REMINDER_HINTS[knot.state]
    parts.push(`未解开的事：${knot.cause}（${hint}；是这件事没解开，不是恨对方）`)
  }
  return parts.join('；')
}

/* ---------------- 情绪 / 亲近 / 心结 / 时间线 ---------------- */

/**
 * 叠加情绪变化：单次对话总变化不超过 0.3，同类型叠加后夹到 0–1，最多保留三条。
 * 传入的 updates 是「这一轮判定出的事件」，delta 可正可负（道歉会压低负面情绪）。
 */
export const applyEmotion = (
  state: RoleState,
  updates: { type: EmotionType; delta: number; cause: string }[],
  now = Date.now()
): MoodState => {
  const next = new Map<EmotionType, Emotion>(state.emotions.map((item) => [item.type, item]))
  let budget = TURN_DELTA_LIMIT
  for (const update of updates) {
    if (budget <= 0) {
      break
    }
    const requested = finite(update.delta, 0)
    const delta = Math.min(Math.abs(requested), budget) * Math.sign(requested)
    if (delta === 0) {
      continue
    }
    budget -= Math.abs(delta)
    const existing = next.get(update.type)
    const intensity = clamp01((existing ? existing.intensity : 0) + delta)
    // 结果落到 0 时保留同类型的历史起因，避免「抵消」后证据丢失
    next.set(update.type, {
      type: update.type,
      intensity,
      cause: update.cause || existing?.cause || '',
      since: now,
    })
  }
  return {
    ...state,
    emotions: [...next.values()]
      .filter((emotion) => emotion.intensity >= EMOTION_FLOOR)
      .sort((a, b) => b.intensity - a.intensity)
      .slice(0, EMOTION_LIMIT),
  }
}

/** 亲近变化；单次同样夹在 ±0.3 内，最终 0–1 */
export const applyBond = (state: RoleState, delta: number): MoodState => ({
  ...state,
  bond: clamp01(state.bond + Math.max(-TURN_DELTA_LIMIT, Math.min(TURN_DELTA_LIMIT, finite(delta, 0)))),
})

const emotionWords = (emotions: Emotion[]): string =>
  emotions.map((emotion) => describeEmotion(emotion)).join('、') || '平静'

/** 追加一条变化记录，只保留最近 LOG_LIMIT 条（状态页展示最近 20 条） */
export const appendLog = (state: MoodState, event: string, now = Date.now()): MoodState => ({
  ...state,
  log: [...state.log, { at: now, event, emotions: emotionWords(state.emotions), bond: state.bond }].slice(
    -LOG_LIMIT
  ),
})

/**
 * 产生心结（规格 §9.3：极端事件）。同一时间最多两条未解开；
 * 12 小时内不重复产生，避免同一场冲突反复记。
 */
export const addKnot = (state: MoodState, cause: string, now = Date.now()): MoodState => {
  const active = state.knots.filter((knot) => knot.state !== 'resolved')
  const latest = active.at(-1)
  if (active.length >= 2 || (latest && now - latest.createdAt < 12 * HOUR)) {
    return state
  }
  const knot: Knot = {
    id: createId(),
    cause: cause.trim().slice(0, 60) || '一件没说开的事',
    createdAt: now,
    state: 'cold',
    updatedAt: now,
  }
  return appendLog({ ...state, knots: [...state.knots, knot].slice(-20) }, '心结产生', now)
}

/** 标记某条心结已解开（对方明确道歉 / 解释，或用户手动标记） */
export const resolveKnotIn = (state: MoodState, knotId: string, now = Date.now()): MoodState => {
  if (!state.knots.some((knot) => knot.id === knotId && knot.state !== 'resolved')) {
    return state
  }
  return appendLog(
    {
      ...state,
      knots: state.knots.map((knot) =>
        knot.id === knotId ? { ...knot, state: 'resolved', resolvedAt: now, updatedAt: now } : knot
      ),
    },
    '心结解开',
    now
  )
}

/** 标记某条心结软化（软化不等于解除，规格 §9.3） */
export const softenKnotIn = (state: MoodState, knotId: string, now = Date.now()): MoodState => {
  if (
    !state.knots.some(
      (knot) => knot.id === knotId && knot.state !== 'resolved' && knot.state !== 'softened'
    )
  ) {
    return state
  }
  return appendLog(
    {
      ...state,
      knots: state.knots.map((knot) =>
        knot.id === knotId ? { ...knot, state: 'softened', updatedAt: now } : knot
      ),
    },
    '心结软化',
    now
  )
}
