/**
 * 后台任务编排（规格 §6.2 / §8 / §9 / §10）：所有「回答之后」的动作集中在这里，
 * 不塞进正常回复流程，也不依赖内存中的监听或循环。
 *
 * 原则：
 * - 写入记忆、摘要、情绪都单独发请求或单独落盘，失败不打断对话；
 * - 同一角色的提取串行；重新生成不触发提取；
 * - 页面卸载 / 切换会话时通过 AbortController 取消。
 */
import type { AssistantMessage, Message, Session, UserMessage } from '../chat/types.js'
import type { Role } from '../companion/types.js'
import { cancelExtraction, extractCards } from '../memory/extract.js'
import { decayCards, loadCards, markCardsUsed, persistCards } from '../memory/cards.js'
import { applyAbsence, applyTurnMood } from '../mood/events.js'
import { loadState } from '../mood/state.js'
import {
  cancelAlarm,
  checkProactiveOnLaunch,
  heavyTasksAllowed,
  scheduleNextAlarm,
} from '../proactive/scheduler.js'
import { ensureChatIndex } from '../search/indexer.js'
import { maybeSummarize } from '../summary/manager.js'
import { useSettings, setSkipMemoryThisRound } from '../settings.js'
export type TurnFinishedInput = {
  session: Session
  role: Role
  /** 本轮提问（可能被用户标为「忘掉这轮」） */
  question: UserMessage
  reply: AssistantMessage
  /** 本轮历史（不含本轮） */
  history: Message[]
  /** 是否是重新生成出来的回答 */
  regenerated: boolean
}

/** 记忆链路诊断：只在开发构建里输出，方便定位「提取没生效」 */
const memoryDebug = (...args: unknown[]) => {
  if (process.env.NODE_ENV !== 'production') {
    // eslint-disable-next-line no-console
    console.warn('[memory]', ...args)
  }
}

/** 同角色的提取任务串行执行（规格 §6.2） */
const extractionQueues = new Map<string, Promise<void>>()
const extractionControllers = new Map<string, AbortController>()

const serialize = (roleId: string, task: () => Promise<void>) => {
  const previous = extractionQueues.get(roleId) ?? Promise.resolve()
  const next = previous.then(task, task)
  extractionQueues.set(
    roleId,
    next.then(
      () => undefined,
      () => undefined
    )
  )
}

const requestIdle = (callback: () => void) => {
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(callback, { timeout: 3000 })
  } else {
    setTimeout(callback, 200)
  }
}

/** 索引分批建立，让出主线程（规格 §19） */
export const warmChatIndex = (session: Session) => {
  requestIdle(() => {
    void ensureChatIndex(session.id, session.messages).catch(() => undefined)
  })
}

/** 角色激活：读情绪/卡片、补算衰减、建索引 */
export const warmRole = (role: Role) => {
  void loadState(role.id).catch(() => undefined)
  void loadCards(role.id)
    .then((cards) => decayCards(role.id).then(() => cards))
    .catch(() => undefined)
}

/** 启动：补算未运行期间的变化、索引、主动开口兜底（规格 §23） */
export const onAppLaunch = (role: Role, lastActive: number): void => {
  warmRole(role)
  if (lastActive > 0) {
    void applyAbsence(role.id, lastActive).catch(() => undefined)
  }
  requestIdle(() => {
    void checkProactiveOnLaunch().catch(() => undefined)
  })
}

/**
 * 回答结束后的后台任务：
 * 1) 记忆写入（条件见规格 §6.2）；
 * 2) 情绪与亲近变化（规格 §9.2）；
 * 3) 长对话摘要（空闲时执行，不抢占请求，规格 §8）。
 */
export const onTurnFinished = (input: TurnFinishedInput): void => {
  const { session, role, question, reply, regenerated } = input
  const trimmed = question.content.trim()
  const settings = useSettings.getState()
  const skipExtraction =
    regenerated ||
    question.excluded === true ||
    !role.autoMemory ||
    !settings.autoMemoryGlobal ||
    settings.skipMemoryThisRound ||
    trimmed.length < 5
  // 「本轮不提取」只对一轮生效，读完立即复位（规格 §16）
  if (settings.skipMemoryThisRound) {
    setSkipMemoryThisRound(false)
  }
  memoryDebug('onTurnFinished', {
    regenerated,
    excluded: question.excluded === true,
    roleAutoMemory: role.autoMemory,
    autoMemoryGlobal: settings.autoMemoryGlobal,
    skipThisRound: settings.skipMemoryThisRound,
    length: trimmed.length,
    skip: skipExtraction,
  })

  if (!skipExtraction) {
    const controller = new AbortController()
    extractionControllers.set(role.id, controller)
    serialize(role.id, async () => {
      if (controller.signal.aborted) {
        return
      }
      try {
        // 记忆提取是每轮都要做的事，不属于「重任务」，不受充电/WiFi 闸门限制。
        // 只有摘要、历史提炼这类才走 heavyTasksAllowed（规格 §10.4）。
        await extractCards({
          role,
          question: trimmed,
          evidenceSource: trimmed,
          sourceMsgId: question.id,
          sourceChatId: session.id,
          cardsRevision: settings.memoryRevision,
          signal: controller.signal,
        })
          .then((created) => memoryDebug('extractCards ->', created))
          .catch((error: unknown) => memoryDebug('extractCards 抛错', error))
      } catch (error) {
        // 提取失败不打断对话，也不弹通知（规格 §11.8）；但要在控制台留痕，方便排查
        // eslint-disable-next-line no-console
        console.warn('[memory] 提取失败：', error)
      } finally {
        if (extractionControllers.get(role.id) === controller) {
          extractionControllers.delete(role.id)
        }
      }
    })
  }

  void applyTurnMood({
    roleId: role.id,
    question: trimmed,
    reply: reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    regenerated,
  }).catch(() => undefined)

  // 主动开口的闹钟按「下次该说话的时间」重排，不依赖任何轮询（规格 §10.4）
  void scheduleNextAlarm().catch(() => undefined)

  // 摘要只在空闲时执行：等本轮落盘后，且不抢占正在进行的请求。
  requestIdle(() => {
    const controller = new AbortController()
    void heavyTasksAllowed()
      .then((allowed) => (allowed ? maybeSummarize(session, controller.signal) : false))
      .catch(() => undefined)
  })
}

/**
 * 本轮被标记「忘掉这轮」：把这一轮产出的卡片归档（保留在 cards.json，不进入检索与展示）。
 * 归档而非删除，是为了用户点「恢复这一轮」时能原样带回。
 */
export const onRoundForgotten = (roleId: string, messageIds: string[]): void => {
  void (async () => {
    if (messageIds.length === 0) {
      return
    }
    const ids = new Set(messageIds)
    const cards = await loadCards(roleId)
    const hit = new Set(
      cards
        .filter((card) => card.sourceMsgId !== null && ids.has(card.sourceMsgId) && !card.archived)
        .map((card) => card.id)
    )
    if (hit.size > 0) {
      await persistCards(
        roleId,
        cards.map((card) => (hit.has(card.id) ? { ...card, archived: true } : card))
      )
    }
  })().catch(() => undefined)
}

/**
 * 「恢复这一轮」：把该轮产出的卡片取消归档，重新进入检索与展示。
 * 返回真正恢复的张数；该轮卡片已被清理时返回 0（由界面提示重新提取）。
 */
export const onRoundRestored = async (
  roleId: string,
  messageIds: string[]
): Promise<number> => {
  if (messageIds.length === 0) {
    return 0
  }
  const ids = new Set(messageIds)
  const cards = await loadCards(roleId)
  const restored = cards.filter(
    (card) => card.sourceMsgId !== null && ids.has(card.sourceMsgId) && card.archived
  )
  if (restored.length === 0) {
    return 0
  }
  const restoredIds = new Set(restored.map((card) => card.id))
  await persistCards(
    roleId,
    cards.map((card) => (restoredIds.has(card.id) ? { ...card, archived: false } : card))
  )
  return restored.length
}

export const onRoleSwitched = (role: Role) => {
  cancelExtraction(role.id)
  void cancelAlarm().catch(() => undefined)
  warmRole(role)
}

/** 卡片被读取：权重 +0.05（规格 §6.4） */
export const onCardsUsed = (roleId: string, cardIds: string[]): void => {
  void markCardsUsed(roleId, cardIds).catch(() => undefined)
}

/** 设置页「本轮不提取」用一次就复位 */
export const consumeSkipMemory = (): boolean => {
  const state = useSettings.getState()
  if (!state.skipMemoryThisRound) {
    return false
  }
  useSettings.setState({ skipMemoryThisRound: false })
  return true
}

export const cancelAllExtraction = () => {
  for (const controller of extractionControllers.values()) {
    controller.abort()
  }
  extractionControllers.clear()
}
