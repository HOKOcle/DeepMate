/**
 * 状态页数据 API（规格 §9.5 / §11.6「状态」）：设置 → 状态。
 *
 * 界面上不显示数值，一律写成词；时间格式统一 `YYYY-MM-DD HH:MM`；
 * 时间线只给最近 20 条。阶段推进在读取时按时间戳补算（见 mood/state.ts）。
 */
import type { Knot, KnotState } from '../companion/types.js'
import { describeBond, describeEmotion } from '../companion/types.js'
import {
  KNOT_STAGE_WORDS,
  loadState,
  resolveKnotIn,
  softenKnotIn,
  updateState,
} from './state.js'

export type StatusView = {
  /** 当前情绪，写成词；没有情绪时给 [{ word: '平静' }] */
  emotions: { word: string }[]
  /** 亲近，写成词 */
  bondWord: string
  /** 心结列表，最新在前 */
  knots: { id: string; cause: string; stageWord: string; createdAt: string }[]
  /** 最近 20 条变化，最新在前 */
  timeline: { at: string; event: string; emotionsWord: string; bondWord: string }[]
}

const pad = (value: number) => String(value).padStart(2, '0')

/** 状态页统一时间格式：YYYY-MM-DD HH:MM（浏览器本地时区） */
export const formatStateTime = (ts: number): string => {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

const stageWord = (state: KnotState): string => KNOT_STAGE_WORDS[state] ?? KNOT_STAGE_WORDS.cold

/**
 * 心结阶段写成词。参数既可以是 KnotState（`'cold'`），也可以直接传 Knot，
 * 方便状态页复用。
 */
export const knotStageWord = (state: KnotState | Knot): string =>
  typeof state === 'string' ? stageWord(state) : stageWord(state.state)

export const loadStatusView = async (roleId: string): Promise<StatusView> => {
  const state = await loadState(roleId)
  return {
    emotions:
      state.emotions.length > 0
        ? state.emotions.map((emotion) => ({ word: describeEmotion(emotion) }))
        : [{ word: '平静' }],
    bondWord: describeBond(state.bond),
    knots: [...state.knots]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((knot) => ({
        id: knot.id,
        cause: knot.cause,
        stageWord: knotStageWord(knot),
        createdAt: formatStateTime(knot.createdAt),
      })),
    timeline: state.log
      .slice(-20)
      .map((entry) => ({
        at: formatStateTime(entry.at),
        event: entry.event,
        emotionsWord: entry.emotions,
        bondWord: describeBond(entry.bond),
      })),
  }
}

/** 手动标记「已解开」（规格 §9.3） */
export const resolveKnot = async (roleId: string, knotId: string): Promise<void> => {
  await updateState(roleId, (state) => resolveKnotIn(state, knotId))
}

/** 手动标记「软化」（软化不等于解除，规格 §9.3） */
export const markKnotSoftened = async (roleId: string, knotId: string): Promise<void> => {
  await updateState(roleId, (state) => softenKnotIn(state, knotId))
}
