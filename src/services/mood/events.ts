/**
 * 心情事件（规格 §9.2 事件表 / §9.3 心结生成）：
 * 把一轮对话归类成事件，按表格叠加情绪与亲近；极端事件同时生成心结。
 *
 * 判定优先级：被怼 / 边界被试探 → 道歉或说清 → 重大失信 → 深谈 → 被夸 → 认真交流。
 * - 单次对话的强度总变化由 state.applyEmotion 统一夹到 0.3；
 * - 重新生成不重复叠加（规格 §14）；
 * - 一天无交流的补算放在 applyAbsence，按「天」补算且不重复。
 */
import type { EmotionType, RoleState } from '../companion/types.js'
import {
  ABSENCE_BOND_PER_DAY,
  ABSENCE_MISSING_PER_DAY,
  addKnot,
  appendLog,
  applyBond,
  applyEmotion,
  resolveKnotIn,
  softenKnotIn,
  updateState,
  type MoodState,
} from './state.js'

export type MoodTurnInput = {
  roleId: string
  /** 用户本轮原话 */
  question: string
  /** 本轮回答正文（保留字段，供后续扩展判定用） */
  reply: string
  /** 是否重新生成（重新生成不重复叠加心情） */
  regenerated: boolean
}

export type MoodEventKind =
  | '被夸'
  | '认真交流'
  | '深谈'
  | '被怼'
  | '边界被试探'
  | '道歉'
  | '说清'
  | '重大失信'

type MoodEvent = {
  label: MoodEventKind
  emotions: { type: EmotionType; delta: number; cause: string }[]
  bond: number
  /** 心结动作：产生 / 软化 / 解开（规格 §9.3） */
  knot?: 'create' | 'soften' | 'resolve'
  /** 道歉或说清：优先压低负面情绪；没有负面情绪时转为开心（表格「+0.15」） */
  soothe?: boolean
}

/** 被吼、被贬低，或拿「你只是程序」这类话踩人 */
const BOUNDARY =
  /(滚开|滚吧|滚啊|^滚$|闭嘴|烦死|别烦我|去死|恶心|傻[逼比]|蠢货|废物|你有病|神经病|走开|别理我|少来这套|你懂什么|你算什么|只是个?(程序|AI|机器人)|别装了)/i
/** 命令、威胁式的边界试探 */
const BOUNDARY_PROBE = /(你敢|你试试|你能把我怎么样|你必须|你不许|赶紧.{0,4}(闭嘴|滚))/
/** 明确道歉 */
const APOLOGY = /(对不起|抱歉|我错了|是我不对|是我不好|不好意思|原谅我)/
/** 把话说清楚、解释误会 */
const EXPLAIN = /(说清楚|解释一下|我解释|不是那个意思|是误会|误会了|我说明一下|把话说明白)/
/** 重大失信：答应的事没做到 / 骗人 / 放鸽子（规格 §9.3 生成心结的极端事件） */
const FAILURE = /(你骗我|骗我|放我鸽子|说话不算数|说了不算|你答应过|答应.{0,8}(没|忘)|毁约|又忘了)/
/** 深谈信号：自我暴露、心里话 */
const DEEP = /(其实我|我一直|从来没人|第一次说|心里话|没人知道|没跟别人说|我从来没|有件事|说出来)/
/** 被夸 / 被肯定 */
const PRAISE =
  /(你好棒|真棒|好棒|真厉害|好厉害|太厉害|喜欢你|爱你|最懂我|谢谢你|谢谢|辛苦了|真好|温柔|可爱|懂我|牛啊|靠谱)/
/** 纯语气词、笑声、招呼，不算认真交流 */
const CASUAL =
  /^(哈+|呵+|嘿+|嗯+|哦+|啊+|好+|6+|草+|笑死|在|喂|嗨|hi|hello|ok)[。！？.!?~～\s]*$/i

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

/**
 * 把一轮对话归类成事件。保守策略：只对能明确看出的信号反应，
 * 看不出来就返回 null，不乱涨情绪（规格 §9.2 的六类事件之外不加工）。
 */
export const classifyTurn = (input: MoodTurnInput): MoodEvent | null => {
  const text = input.question.trim()
  if (!text) {
    return null
  }
  const cause = clip(text, 40)

  if (BOUNDARY.test(text) || BOUNDARY_PROBE.test(text)) {
    const hard = BOUNDARY.test(text)
    const angry = /(滚|闭嘴|烦死|别烦我|去死|赶紧)/.test(text)
    return {
      label: angry ? '被怼' : '边界被试探',
      emotions: [{ type: angry ? '生气' : '委屈', delta: 0.2, cause }],
      bond: -0.05,
      ...(hard ? { knot: 'create' as const } : {}),
    }
  }

  if (APOLOGY.test(text)) {
    return {
      label: '道歉',
      emotions: [{ type: '开心', delta: 0.15, cause: '被道歉说清' }],
      bond: 0.03,
      soothe: true,
      knot: 'resolve',
    }
  }

  if (EXPLAIN.test(text)) {
    return {
      label: '说清',
      emotions: [{ type: '开心', delta: 0.15, cause: '把话说清' }],
      bond: 0.03,
      soothe: true,
      knot: 'soften',
    }
  }

  if (FAILURE.test(text)) {
    return {
      label: '重大失信',
      emotions: [{ type: '委屈', delta: 0.2, cause }],
      bond: -0.05,
      knot: 'create',
    }
  }

  if (DEEP.test(text) && text.length >= 25) {
    return {
      label: '深谈',
      emotions: [{ type: '开心', delta: 0.1, cause: '被信任' }],
      bond: 0.15,
    }
  }

  if (PRAISE.test(text)) {
    return {
      label: '被夸',
      emotions: [{ type: '开心', delta: 0.1, cause }],
      bond: 0.02,
    }
  }

  if (text.length >= 15 && !CASUAL.test(text)) {
    return {
      label: '认真交流',
      emotions: [{ type: '开心', delta: 0.05, cause: '聊天' }],
      bond: 0.05,
    }
  }

  return null
}

const negativeFirst: EmotionType[] = ['委屈', '生气', '不安', '低落']

/** 道歉 / 说清：优先平复最强的负面情绪，没有负面情绪时转为开心 */
const sootheEmotion = (
  state: RoleState
): { type: EmotionType; delta: number; cause: string } => {
  const negative = state.emotions
    .filter((emotion) => negativeFirst.includes(emotion.type))
    .sort((a, b) => b.intensity - a.intensity)[0]
  return negative
    ? { type: negative.type, delta: -0.15, cause: '被道歉说清' }
    : { type: '开心', delta: 0.15, cause: '被道歉说清' }
}

const newestActiveKnot = (state: RoleState) =>
  [...state.knots].reverse().find((knot) => knot.state !== 'resolved')

/** 「长期正常相处后软化」的判定：心结产生后连续几次正常交流，就软化（不等于解除） */
const POSITIVE_EVENTS = ['被夸', '认真交流', '深谈'] as const
const SOFTEN_AFTER_POSITIVE_TURNS = 3

const positiveTurnsSince = (state: RoleState, since: number): number =>
  state.log.filter(
    (entry) => entry.at >= since && POSITIVE_EVENTS.some((event) => event === entry.event)
  ).length

/**
 * 一轮回答结束后更新心情（规格 §9.2）。
 * 重新生成直接返回，不叠加；事件判定与写盘都走同一角色的串行队列。
 */
export const applyTurnMood = async (input: MoodTurnInput): Promise<void> => {
  if (input.regenerated) {
    return
  }
  const event = classifyTurn(input)
  if (!event) {
    return
  }
  const now = Date.now()
  const cause = clip(input.question.trim(), 40)
  await updateState(input.roleId, (state) => {
    const updates = event.soothe ? [sootheEmotion(state)] : event.emotions
    let next = applyBond(applyEmotion(state, updates, now), event.bond)
    if (event.soothe) {
      // 道歉或说清：有未解开的心结就按语义推进阶段（规格 §9.3 解除方式）
      const knot = newestActiveKnot(next)
      if (knot) {
        next =
          event.knot === 'soften'
            ? softenKnotIn(next, knot.id, now)
            : resolveKnotIn(next, knot.id, now)
      }
    }
    if (event.knot === 'create') {
      const prefix = event.label === '重大失信' ? '答应过的事没做到' : '被说'
      next = addKnot(next, `${prefix}「${cause}」`, now)
    } else if (POSITIVE_EVENTS.some((item) => item === event.label)) {
      // 长期正常相处后软化：心结产生后第 3 次正常交流自动软化（软化不等于解除）
      const knot = newestActiveKnot(next)
      if (
        knot &&
        knot.state !== 'softened' &&
        positiveTurnsSince(next, knot.createdAt) >= SOFTEN_AFTER_POSITIVE_TURNS - 1
      ) {
        next = softenKnotIn(next, knot.id, now)
      }
    }
    return appendLog(next, event.label, now)
  })
}

/**
 * 一天无交流：想念 +、亲近 −0.01（规格 §9.2）。
 * 按「整天数」补算，并把进度写进 state.json 的 absence 字段：
 * 同样的 lastActive 重复打开 App 不会重复叠加；用户重新说话后 lastActive 变化，自动重新计数。
 */
export const applyAbsence = async (roleId: string, lastActive: number): Promise<void> => {
  if (!Number.isFinite(lastActive) || lastActive <= 0) {
    return
  }
  const now = Date.now()
  const hours = (now - lastActive) / 3_600_000
  if (hours < 24) {
    return
  }
  const days = Math.min(30, Math.floor(hours / 24))
  await updateState(roleId, (state) => {
    const record = state.absence
    const applied = record && record.lastActive === lastActive ? Math.min(record.appliedDays, days) : 0
    const remaining = days - applied
    if (remaining <= 0) {
      return state
    }
    const missing = applyEmotion(
      state,
      [
        {
          type: '想念',
          delta: ABSENCE_MISSING_PER_DAY * remaining,
          cause: '一天没说话',
        },
      ],
      now
    )
    const next = applyBond(missing, -ABSENCE_BOND_PER_DAY * remaining)
    const withRecord: MoodState = { ...next, absence: { lastActive, appliedDays: days } }
    return appendLog(withRecord, '一天无交流', now)
  })
}
