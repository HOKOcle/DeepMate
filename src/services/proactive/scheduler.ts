/**
 * 主动开口（规格 §10）：按「下次该说话的时间」反算系统精确闹钟，不轮询、不常驻前台服务。
 *
 * 关键约定：
 * - 触发判定（§10.1）与频控（§10.3）全部在本地完成；没到阈值立即结束，不联网（§10.4 耗电控制）；
 * - 只有确定要发时才单独请求模型生成内容（`completeText`，deepseek-flash），
 *   组装具体素材（最近会话、记忆卡、约定），无具体内容 / 生成失败就跳过（§10.2）；
 * - 内容通过 `chat/store.deliverProactive` 落进最近会话，通知正文就是角色说的那句话（§10.5）；
 * - 打开 App 补一条作为兜底，单次启动最多补一条；主动一次后想念清零；
 * - 一天最多 2 次、间隔 ≥ 4 小时、23:00–07:00 默认不发（历史上该时段常聊过则例外）。
 */
import { completeText } from '../api/complete.js'
import type { CreateMessageRequest } from '../api/types.js'
import { loadSession, loadSessionSummaries } from '../chat/db.js'
import type { SessionSummary } from '../chat/types.js'
import type { MemoryCard, Role } from '../companion/types.js'
import { activeCards, readCards } from '../memory/cards.js'
import {
  EMOTION_FLOOR,
  EMOTION_RATES,
  appendLog,
  loadState,
  updateState,
  type MoodState,
} from '../mood/state.js'
import {
  cancelExactAlarm,
  clearNotifications,
  isNative,
  setExactAlarm,
  showNotification,
} from '../platform/index.js'
import { activeRole } from '../roles/roles.js'
import { useSettings } from '../settings.js'
import { rolePath, rolesRoot } from '../storage/paths.js'
import { readVersioned } from '../storage/records.js'
import { listVfs } from '../storage/vfs.js'

const HOUR = 3_600_000
const MINUTE = 60_000
/** 想念强度达到该值可主动开口（规格 §10.1） */
const MISSING_THRESHOLD = 0.8
/** 「亲近值高」的判定线：默认亲近 0.3，聊得久才会越过 0.6 */
const HIGH_BOND = 0.6
/** 超过 12 小时无交流且亲近值高（规格 §10.1） */
const LONG_GAP_HOURS = 12
/** 对方上次情绪不佳，隔一段时间回访（规格 §10.1）：2–48 小时窗口 */
const FOLLOW_UP_MIN_HOURS = 2
const FOLLOW_UP_MAX_HOURS = 48
/** 一天最多 2 次（规格 §10.3） */
const DAILY_LIMIT = 2
/** 两次主动之间至少 4 小时（规格 §10.3） */
const MIN_INTERVAL = 4 * HOUR
/** 静默时段 23:00–07:00（规格 §10.3） */
const QUIET_START = 23
const QUIET_END = 7
/** 判定「该时段为常用时段」：该钟点历史上的消息条数 */
const COMMON_HOUR_MIN = 3
/** 生成失败 / 被跳过后的退避，避免闹钟空转 */
const RETRY_BACKOFF = 30 * MINUTE
/** 一天最多尝试几次（成功发送的次数另有 DAILY_LIMIT 限制） */
const MAX_ATTEMPTS_PER_DAY = 4
/** 闹钟至少往后放 5 分钟，避免「立即到点 → 立即重排」的抖动 */
const MIN_ALARM_DELAY = 5 * MINUTE
/** 单次生成超时 */
const GENERATE_TIMEOUT = 20_000
/** 一次调度最多照顾的角色数（多角色时按最近使用排序） */
const MAX_SCHEDULE_ROLES = 5

/** 主动开口的触发原因（规格 §10.1） */
export type ProactiveReason = '想念' | '未完成事项' | '久未联系' | '回访'

const REASON_PRIORITY: Record<ProactiveReason, number> = {
  未完成事项: 0,
  想念: 1,
  回访: 2,
  久未联系: 3,
}

/** 纯判定结果：便于测试，也便于状态页/日志解释「为什么开口」 */
export type ProactiveDecision = {
  roleId: string
  reason: ProactiveReason
  /** 最具体的一条素材，写进生成提示词 */
  seed: string
  /** 全部可用素材（上次对话、记忆卡旧事、约定） */
  materials: string[]
  /** 已有会话时点通知直接进入它 */
  chatId: string | null
  at: number
}

/* ---------------- 本地数据读取 ---------------- */

const listRoles = async (): Promise<Role[]> => {
  const roles: Role[] = []
  for (const entry of await listVfs(rolesRoot)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const role = await readVersioned<Role>(rolePath(entry.name), 'role')
    if (role) {
      roles.push(role)
    }
  }
  return roles.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 当前角色优先，其余按最近修改排序 */
const orderedRoles = async (): Promise<Role[]> => {
  const roles = await listRoles()
  const active = activeRole()
  if (!active || !roles.some((role) => role.id === active.id)) {
    return roles
  }
  return [active, ...roles.filter((role) => role.id !== active.id)]
}

const filterSessions = (all: SessionSummary[], roleId: string): SessionSummary[] =>
  all.filter((session) => session.roleId === roleId).sort((a, b) => b.updatedAt - a.updatedAt)

/** 读一次全量会话列表，多个角色复用，避免每个角色都扫一遍 chats/ */
const sessionsOf = async (roleId: string): Promise<SessionSummary[]> =>
  filterSessions(await loadSessionSummaries(), roleId)

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

const dayKey = (ts: number): string => {
  const date = new Date(ts)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}

const promptTime = (ts: number): string => {
  const date = new Date(ts)
  return `${dayKey(ts)} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}`
}

/* ---------------- 素材：上次没说完的、约定、记忆卡旧事（§10.2） ---------------- */

const APPOINTMENT = /(约定|答应|说好|约好|下次|改天|回头|一起|见面|等你|记得)/
/** 「到点」后可以提约定的窗口：太久以前的事不再翻（避免同一张卡天天触发） */
const APPOINTMENT_DUE_WINDOW = 14 * 24 * HOUR
const NEGATIVE_MOOD =
  /(难过|难受|不开心|崩溃|累死|好累|想哭|失眠|压力|焦虑|烦|委屈|孤独|无助|害怕|生气)/
const UNFINISHED = /(后来|要不要|下次|改天|记得|告诉我|想听听|再说)[？?。！!]?$/

/**
 * 把「约定」卡片解析出到点时间（规格 §10.1「有未完成事项到点」）。
 * 只认卡片正文里明确的时间词，从卡片记下的时间起算；无法解析的约定只作为素材，不触发。
 */
const appointmentDueAt = (card: MemoryCard): number | null => {
  const text = card.text
  const base = new Date(card.createdAt)
  const at = (date: Date, hour: number): number => {
    date.setHours(hour, 0, 0, 0)
    return date.getTime()
  }
  if (/今晚/.test(text)) {
    return at(new Date(base), 20)
  }
  if (/明天/.test(text)) {
    return at(new Date(base.getTime() + 24 * HOUR), 10)
  }
  if (/后天/.test(text)) {
    return at(new Date(base.getTime() + 48 * HOUR), 10)
  }
  if (/下周/.test(text)) {
    return at(new Date(base.getTime() + 7 * 24 * HOUR), 10)
  }
  if (/周末/.test(text)) {
    const offset = (6 - base.getDay() + 7) % 7
    return at(new Date(base.getTime() + offset * 24 * HOUR), 10)
  }
  if (/月底/.test(text)) {
    const date = new Date(base.getFullYear(), base.getMonth() + 1, 0)
    return at(date, 20)
  }
  if (/下个月/.test(text)) {
    return at(new Date(base.getTime() + 30 * 24 * HOUR), 10)
  }
  return null
}

type MaterialContext = {
  chatId: string | null
  lastActive: number
  /** 足以说出「一件具体的事」的素材；为空则宁可不发（§10.2） */
  materials: string[]
  lastUserText: string
  lastReplyText: string
  appointments: string[]
  /** 已到点（且还在可提窗口内）的约定 */
  appointmentDue: boolean
  /** 还没到点的约定时间，用于排下一次闹钟 */
  appointmentTimes: number[]
  unfinishedDue: boolean
  lastUserNegative: boolean
}

const collectContext = async (roleId: string, sessions: SessionSummary[], now: number): Promise<MaterialContext> => {
  const recent = sessions[0]
  let lastUserText = ''
  let lastReplyText = ''
  if (recent) {
    const session = await loadSession(recent.id)
    for (const message of session?.messages ?? []) {
      if (message.excluded === true) {
        continue
      }
      if (message.role === 'user') {
        lastUserText = message.content.trim()
      } else {
        lastReplyText = message.blocks
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('')
          .trim()
      }
    }
  }

  // 只用读接口：这里不需要驱动记忆页的界面状态，loadCards 会换掉 useCards 的数组引用，
  // 既造成无意义重渲染，也会和「提取期间用户改过卡」的快照比较互相干扰。
  const cards = activeCards(await readCards(roleId)).slice(0, 8)
  const appointmentCards: MemoryCard[] = cards.filter((card) => APPOINTMENT.test(card.text))
  const otherCards = cards.filter((card) => !appointmentCards.includes(card))

  const materials: string[] = []
  if (lastUserText) {
    materials.push(`对方上次说：「${clip(lastUserText, 50)}」`)
  }
  if (lastReplyText) {
    materials.push(`你上次说：「${clip(lastReplyText, 50)}」`)
  }
  for (const card of otherCards.slice(0, 2)) {
    materials.push(`记忆里：「${clip(card.text, 50)}」`)
  }
  const appointments = appointmentCards.map((card) => card.text)
  if (appointments[0]) {
    materials.push(`约定过：「${clip(appointments[0], 50)}」`)
  }

  const appointmentTimes = appointmentCards
    .map(appointmentDueAt)
    .filter((time): time is number => time !== null)
  const appointmentDue = appointmentTimes.some(
    (time) => time <= now && now - time <= APPOINTMENT_DUE_WINDOW
  )
  const hours = recent ? Math.max(0, (now - recent.updatedAt) / HOUR) : Number.POSITIVE_INFINITY
  const unfinishedDue =
    Boolean(lastReplyText) &&
    (/[？?]$/.test(lastReplyText) || UNFINISHED.test(lastReplyText)) &&
    hours >= 4

  return {
    chatId: recent?.id ?? null,
    lastActive: recent?.updatedAt ?? 0,
    materials,
    lastUserText,
    lastReplyText,
    appointments,
    appointmentDue,
    appointmentTimes,
    unfinishedDue,
    lastUserNegative:
      lastUserText.length > 2 && NEGATIVE_MOOD.test(lastUserText),
  }
}

const buildDecision = (
  roleId: string,
  state: MoodState,
  context: MaterialContext,
  now: number
): ProactiveDecision | null => {
  if (context.materials.length === 0) {
    return null
  }
  const hours = context.lastActive > 0 ? (now - context.lastActive) / HOUR : Number.POSITIVE_INFINITY
  const triggers: { reason: ProactiveReason; seed: string }[] = []
  if (context.appointmentDue && context.appointments[0]) {
    triggers.push({ reason: '未完成事项', seed: context.appointments[0] })
  }
  if (context.unfinishedDue) {
    triggers.push({ reason: '未完成事项', seed: context.materials[0] })
  }
  if (state.emotions.some((emotion) => emotion.type === '想念' && emotion.intensity >= MISSING_THRESHOLD)) {
    triggers.push({ reason: '想念', seed: context.materials[0] })
  }
  if (
    context.lastUserNegative &&
    hours >= FOLLOW_UP_MIN_HOURS &&
    hours <= FOLLOW_UP_MAX_HOURS
  ) {
    triggers.push({ reason: '回访', seed: context.materials[0] })
  }
  if (hours >= LONG_GAP_HOURS && state.bond >= HIGH_BOND) {
    triggers.push({ reason: '久未联系', seed: context.materials[0] })
  }
  if (triggers.length === 0) {
    return null
  }
  const best = [...triggers].sort((a, b) => REASON_PRIORITY[a.reason] - REASON_PRIORITY[b.reason])[0]
  return {
    roleId,
    reason: best.reason,
    seed: best.seed,
    materials: context.materials,
    chatId: context.chatId,
    at: now,
  }
}

/* ---------------- 纯判定：便于测试 ---------------- */

type Analysis = { state: MoodState; context: MaterialContext; decision: ProactiveDecision | null }

const analyze = async (
  roleId: string,
  now: number,
  allSessions: SessionSummary[]
): Promise<Analysis | null> => {
  const sessions = filterSessions(allSessions, roleId)
  if (sessions.length === 0) {
    return null
  }
  const state = await loadState(roleId)
  const context = await collectContext(roleId, sessions, now)
  return { state, context, decision: buildDecision(roleId, state, context, now) }
}

/** 只看触发条件（§10.1），不看频控与静默时段；返回 null 表示没有足够具体的内容可说 */
export const proactiveDecision = async (
  roleId: string,
  now = Date.now()
): Promise<ProactiveDecision | null> => {
  const analysis = await analyze(roleId, now, await loadSessionSummaries())
  return analysis ? analysis.decision : null
}

/* ---------------- 频控与静默时段（§10.3） ---------------- */

const isQuietHour = (ts: number): boolean => {
  const hour = new Date(ts).getHours()
  return hour >= QUIET_START || hour < QUIET_END
}

/** 23:00 之后跳到次日 07:00，凌晨则当天 07:00 */
const nextMorning = (ts: number): number => {
  const date = new Date(ts)
  const hour = date.getHours()
  const target = new Date(ts)
  target.setHours(QUIET_END, 0, 0, 0)
  if (hour >= QUIET_START) {
    target.setDate(target.getDate() + 1)
  }
  return Math.max(target.getTime(), ts + MINUTE)
}

const nextDayNine = (ts: number): number => {
  const date = new Date(ts)
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}

/** 该钟点算不算「常用时段」：最近几个会话里这个钟点的消息数（规格 §10.3 例外） */
const isCommonHour = async (roleId: string, hour: number): Promise<boolean> => {
  const sessions = (await sessionsOf(roleId)).slice(0, 3)
  let count = 0
  for (const summary of sessions) {
    const session = await loadSession(summary.id)
    for (const message of session?.messages ?? []) {
      if (message.excluded === true) {
        continue
      }
      if (new Date(message.createdAt).getHours() === hour) {
        count += 1
        if (count >= COMMON_HOUR_MIN) {
          return true
        }
      }
    }
  }
  return false
}

const shiftOutOfQuiet = async (roleId: string, at: number): Promise<number> => {
  let candidate = at
  for (let guard = 0; guard < 4; guard += 1) {
    if (!isQuietHour(candidate)) {
      return candidate
    }
    if (await isCommonHour(roleId, new Date(candidate).getHours())) {
      return candidate
    }
    candidate = nextMorning(candidate)
  }
  return candidate
}

const canSendNow = async (roleId: string, now: number): Promise<boolean> => {
  const state = await loadState(roleId)
  const record = state.proactive
  if (!record) {
    return true
  }
  if (record.lastAttempt && now - record.lastAttempt < RETRY_BACKOFF) {
    return false
  }
  if (record.day === dayKey(now) && record.count >= DAILY_LIMIT) {
    return false
  }
  if (record.day === dayKey(now) && (record.attempts ?? 0) >= MAX_ATTEMPTS_PER_DAY) {
    return false
  }
  return record.lastAt <= 0 || now - record.lastAt >= MIN_INTERVAL
}

const quietAllows = async (roleId: string, now: number): Promise<boolean> =>
  !isQuietHour(now) || (await isCommonHour(roleId, new Date(now).getHours()))

/** 把「到点时间」推到允许发送的时间：频率、退避、静默时段 */
const clampAllowed = async (roleId: string, at: number, now: number, state: MoodState): Promise<number> => {
  let candidate = Math.max(at, now)
  const record = state.proactive
  if (record) {
    if (record.lastAt > 0 && now - record.lastAt < MIN_INTERVAL) {
      candidate = Math.max(candidate, record.lastAt + MIN_INTERVAL)
    }
    if (record.lastAttempt && now - record.lastAttempt < RETRY_BACKOFF) {
      candidate = Math.max(candidate, record.lastAttempt + RETRY_BACKOFF)
    }
    if (record.day === dayKey(now) && record.count >= DAILY_LIMIT) {
      candidate = Math.max(candidate, nextDayNine(now))
    }
    if (record.day === dayKey(now) && (record.attempts ?? 0) >= MAX_ATTEMPTS_PER_DAY) {
      candidate = Math.max(candidate, nextDayNine(now))
    }
  }
  const shifted = await shiftOutOfQuiet(roleId, candidate)
  return Math.max(shifted, now + MIN_ALARM_DELAY)
}

/* ---------------- 下次该说话的时间 ---------------- */

const futureDues = (state: MoodState, context: MaterialContext, now: number): number[] => {
  const dues: number[] = []
  if (context.lastActive > 0) {
    if (state.bond >= HIGH_BOND) {
      dues.push(context.lastActive + LONG_GAP_HOURS * HOUR)
    }
    // 下一次「一天无交流」补算的整天边界：即使还没有触发条件，也保留一次低成本检查
    const dayIndex = Math.max(1, Math.ceil((now - context.lastActive) / (24 * HOUR)))
    dues.push(context.lastActive + dayIndex * 24 * HOUR)
  }
  if (context.lastUserNegative && context.lastActive > 0) {
    dues.push(context.lastActive + FOLLOW_UP_MIN_HOURS * HOUR)
  }
  // 还没到点的约定：到点后再检查（"有未完成事项到点"）
  dues.push(...context.appointmentTimes)
  const missing = state.emotions.find((emotion) => emotion.type === '想念')
  if (missing && missing.intensity >= EMOTION_FLOOR && missing.intensity < MISSING_THRESHOLD) {
    // 想念是唯一递增项：按 (1+0.01)^h 反算到阈值还需要多少小时
    const hours = Math.log(MISSING_THRESHOLD / missing.intensity) / Math.log(1 + EMOTION_RATES['想念'])
    dues.push(now + hours * HOUR)
  }
  return dues.filter((due) => Number.isFinite(due) && due > now + MINUTE)
}

/**
 * 该角色下一次可能主动开口的时间；null 表示算不出来（没有会话 / 没有亲近基础）。
 * 已经把频控、退避、静默时段算进去，可直接交给系统精确闹钟。
 */
const nextProactiveAtWith = async (
  roleId: string,
  now: number,
  allSessions: SessionSummary[]
): Promise<number | null> => {
  const analysis = await analyze(roleId, now, allSessions)
  if (!analysis) {
    return null
  }
  const { state, context } = analysis
  if (analysis.decision) {
    return clampAllowed(roleId, now, now, state)
  }
  const dues = futureDues(state, context, now)
  if (dues.length === 0) {
    return null
  }
  return clampAllowed(roleId, Math.min(...dues), now, state)
}

/**
 * 该角色下一次可能主动开口的时间；null 表示算不出来（没有会话 / 没有亲近基础）。
 * 已经把频控、退避、静默时段算进去，可直接交给系统精确闹钟。
 */
export const nextProactiveAt = async (roleId: string, now = Date.now()): Promise<number | null> =>
  nextProactiveAtWith(roleId, now, await loadSessionSummaries())

/* ---------------- 生成具体内容（§10.2） ---------------- */

const buildSystem = (role: Role): string =>
  [
    `你是${role.name}。${role.persona}`,
    role.tone ? `说话方式：${role.tone}` : '',
    role.willSay.length > 0 ? `你会说的话示例：${role.willSay.slice(0, 3).join(' / ')}` : '',
    role.wontSay.length > 0 ? `你不会说的话：${role.wontSay.slice(0, 3).join(' / ')}` : '',
  ]
    .filter((line) => line !== '')
    .join('\n')

const buildMaterial = (decision: ProactiveDecision, now: number): string =>
  [
    `现在是 ${promptTime(now)}，你想主动找对方说话，原因：${decision.reason}。`,
    '只能从下面这些具体素材里挑一件事说，不能编新的事：',
    ...decision.materials.map((item) => `- ${item}`),
    '',
    '要求：',
    '1. 直接写出你要发的那句话，1–3 句，不加引号、不解释、不写旁白；',
    '2. 禁止「在吗」「在干嘛」「忙吗」这类没有具体内容的开场；',
    '3. 不要提提醒、系统、通知；',
    '4. 素材不足以说出一件具体的事时，只回复 [SKIP]。',
  ].join('\n')

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 清洗模型输出：去掉角色名前缀、引号、markdown；空话 / 编造痕迹直接判失败 */
const sanitizeProactive = (raw: string, roleName: string): string | null => {
  let text = raw.trim()
  if (!text || /\[?\s*skip\s*\]?/i.test(text)) {
    return null
  }
  text = text.replace(new RegExp(`^${escapeRegExp(roleName)}[：:]\\s*`), '')
  text = text.replace(/^["“「『](.*)["”」』]$/s, '$1').trim()
  text = text.replace(/[*_`#]/g, '')
  text = text.replace(/\s*\n+\s*/g, ' ').trim()
  if (!text) {
    return null
  }
  if (text.length > 200) {
    text = `${text.slice(0, 200)}…`
  }
  // 只有「在吗」类空话，没有具体内容
  if (/^(在吗|在么|在不在|忙吗|干嘛呢|干什么呢)[？?！!。…\s]*$/.test(text)) {
    return null
  }
  if (/(你有新消息|系统通知|提醒你|作为.{0,6}(AI|助手))/.test(text)) {
    return null
  }
  return text
}

const generateProactive = async (
  role: Role,
  decision: ProactiveDecision,
  now: number
): Promise<string | null> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey || decision.materials.length === 0) {
    return null
  }
  const body: CreateMessageRequest = {
    model: 'deepseek-flash',
    system: buildSystem(role),
    messages: [{ role: 'user', content: buildMaterial(decision, now) }],
    thinking: { type: 'disabled' },
    tools: [],
    safety_check: { level: 'high' },
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), GENERATE_TIMEOUT)
  try {
    const { text } = await completeText(apiKey, body, controller.signal)
    return sanitizeProactive(text, role.name)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/* ---------------- 频率记录 ---------------- */

const markAttempt = (state: MoodState, now: number): MoodState => {
  const day = dayKey(now)
  const record = state.proactive
  const sameDay = record?.day === day
  return {
    ...state,
    proactive: {
      day,
      count: sameDay && record ? record.count : 0,
      lastAt: record?.lastAt ?? 0,
      lastAttempt: now,
      attempts: (sameDay && record ? (record.attempts ?? 0) : 0) + 1,
    },
  }
}

/** 主动一次后：当天计数 +1、记时间、想念清零（规格 §10.3） */
const markProactive = (state: MoodState, now: number): MoodState => {
  const day = dayKey(now)
  const record = state.proactive
  const sameDay = record?.day === day
  const next: MoodState = {
    ...state,
    proactive: {
      day,
      count: (sameDay && record ? record.count : 0) + 1,
      lastAt: now,
      lastAttempt: now,
      attempts: sameDay && record ? (record.attempts ?? 0) : 0,
    },
    emotions: state.emotions.filter((emotion) => emotion.type !== '想念'),
  }
  return appendLog(next, '主动开口', now)
}

/* ---------------- 闹钟 ---------------- */

let timer: ReturnType<typeof setTimeout> | null = null

const clearTimer = () => {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
}

/** 取消精确闹钟与内存里的 setTimeout（角色切换 / 清空数据时调用） */
export const cancelAlarm = async (): Promise<void> => {
  clearTimer()
  await cancelExactAlarm().catch(() => undefined)
}

const scheduleTimer = (at: number) => {
  clearTimer()
  timer = setTimeout(
    () => {
      timer = null
      void checkProactiveOnLaunch().catch(() => undefined)
    },
    Math.max(MINUTE, at - Date.now())
  )
}

/**
 * 按「下次该说话的时间」反算闹钟（规格 §10.4：不轮询、不常驻前台服务）。
 * 原生写系统精确闹钟；Web 用单个 setTimeout 兜底，角色切换时由 cancelAlarm 清理。
 */
export const scheduleNextAlarm = async (): Promise<void> => {
  clearTimer()
  const now = Date.now()
  const roles = (await orderedRoles()).slice(0, MAX_SCHEDULE_ROLES)
  const allSessions = await loadSessionSummaries()
  let next: number | null = null
  for (const role of roles) {
    const at = await nextProactiveAtWith(role.id, now, allSessions).catch(() => null)
    if (at !== null && (next === null || at < next)) {
      next = at
    }
  }
  if (next === null) {
    if (isNative()) {
      await cancelExactAlarm().catch(() => undefined)
    }
    return
  }
  if (isNative()) {
    await setExactAlarm(next, { reason: 'proactive' }).catch(() => undefined)
    return
  }
  scheduleTimer(next)
}

/**
 * 打开 App 时的兜底检查（规格 §10.4）：先清掉旧通知（回复后自动清除，§10.5），
 * 再判断是否补一条；补发只一条，且所有阈值判定都在本地完成，没到阈值立即结束、不联网。
 */
export const checkProactiveOnLaunch = async (): Promise<void> => {
  await clearNotifications().catch(() => undefined)
  // 没有 API Key 时发不出内容，不必排闹钟空转
  if (!useSettings.getState().apiKey) {
    await cancelAlarm()
    return
  }
  const now = Date.now()
  const roles = (await orderedRoles()).slice(0, MAX_SCHEDULE_ROLES)
  const allSessions = await loadSessionSummaries()
  const decisions: ProactiveDecision[] = []
  for (const role of roles) {
    const analysis = await analyze(role.id, now, allSessions).catch(() => null)
    if (analysis?.decision) {
      decisions.push(analysis.decision)
    }
  }
  const decision = decisions.sort(
    (a, b) => REASON_PRIORITY[a.reason] - REASON_PRIORITY[b.reason]
  )[0]
  if (!decision) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  if (!(await canSendNow(decision.roleId, now).catch(() => false))) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  if (!(await quietAllows(decision.roleId, now).catch(() => false))) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  const role = roles.find((item) => item.id === decision.roleId)
  if (!role) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  // 记录尝试时间：生成失败 / 落地失败时按 RETRY_BACKOFF 退避，避免反复唤醒
  await updateState(role.id, (state) => markAttempt(state, now)).catch(() => undefined)
  const content = await generateProactive(role, decision, now)
  if (!content) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  let chatId: string | null = null
  try {
    // 动态 import：避免 scheduler ↔ chat/store ↔ companion/hooks 的静态循环依赖
    const store = await import('../chat/store.js')
    chatId = await store.deliverProactive(role.id, content, { reason: decision.reason, ts: now })
  } catch {
    chatId = null
  }
  if (!chatId) {
    await scheduleNextAlarm().catch(() => undefined)
    return
  }
  await updateState(role.id, (state) => markProactive(state, now)).catch(() => undefined)
  // 通知正文就是角色说的那句话，不写「你有新消息」（规格 §10.5）
  await showNotification({ title: role.name, body: content, chatId, roleId: role.id }).catch(
    () => undefined
  )
  await scheduleNextAlarm().catch(() => undefined)
}

/* ---------------- 重任务耗电控制（§10.4） ---------------- */

type BatteryLike = { charging: boolean }
type ConnectionLike = { type?: string }
type NavigatorWithPower = Navigator & {
  getBattery?: () => Promise<BatteryLike>
  connection?: ConnectionLike
}

/**
 * 摘要、提炼等重任务只在「充电 + WiFi」时执行（规格 §10.4）。
 * 浏览器/原生支持这些 API 时才判断；拿不到信息时不阻塞任务。
 */
export const heavyTasksAllowed = async (): Promise<boolean> => {
  if (typeof navigator === 'undefined') {
    return true
  }
  const nav = navigator as NavigatorWithPower
  const checks: boolean[] = []
  if (typeof nav.getBattery === 'function') {
    try {
      const battery = await nav.getBattery()
      checks.push(battery.charging)
    } catch {
      // 拿不到电池信息时按支持不了处理，不阻塞
    }
  }
  const type = nav.connection?.type
  if (type !== undefined && type !== 'unknown') {
    checks.push(type === 'wifi' || type === 'ethernet')
  }
  return checks.every(Boolean)
}
