import { create } from 'zustand'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import type { ChatModel, CreateMessageRequest, CustomTool, MessageParam } from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import {
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { useSettings, setLastChatId } from '../settings.js'
import { shouldThrottle } from '../cost/throttle.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { notifyAttachmentsSaved } from './attachmentSync.js'
import { createLatestReminder } from './latestReminder.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
} from './reply.js'
import { toSessionSummary } from './types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  Session,
  SessionSummary,
  UserMessage,
} from './types.js'
import { buildCompanionPrompt, type CompanionTurn } from '../context/build.js'
import { onCardsUsed, onRoundForgotten, onRoundRestored, onTurnFinished } from '../companion/hooks.js'
import { clearCardSource, createCard } from '../memory/cards.js'
import { searchRawByKeyword, searchRawMessages } from '../search/rawSearch.js'
import { activeRoleId, getRole } from '../roles/roles.js'
import type { CardType } from '../companion/types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (
  search: boolean,
  withSearchHistory = false
): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  if (withSearchHistory) {
    tools.push(SEARCH_HISTORY_TOOL)
  }
  return tools
}

/**
 * search_history(keyword)：规格 §6.5 要求模型可自行追加原文检索。
 * 这是一次性的客户端工具，调用结果只进入本轮请求，不写入消息历史。
 */
const SEARCH_HISTORY_TOOL: CustomTool = {
  type: 'custom',
  name: 'search_history',
  description:
    '在本地聊天原文里再检索一次。当用户问的细节在上下文里没有、或你需要核对原话时调用。返回带时间与说话人的原文片段。',
  input_schema: {
    type: 'object',
    properties: {
      keyword: { type: 'string', description: '要检索的关键词，名词优先，不要用「上次」「那天」这类词' },
    },
    required: ['keyword'],
  },
}

/** 服务端不支持自定义客户端工具时，本次运行内不再声明（保守降级，不让对话中断） */
let customToolUnsupported = false

const toolErrorMentionsSchema = (error: unknown): boolean => {
  if (!(error instanceof ApiError) || error.kind !== 'http') {
    return false
  }
  return /tool|schema|input_schema|unknown field/i.test(error.message)
}

const parseToolKeyword = (json: string): string => {
  try {
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed === 'object' && parsed !== null) {
      const keyword = (parsed as { keyword?: unknown }).keyword
      if (typeof keyword === 'string') {
        return keyword.trim()
      }
    }
  } catch {
    // 参数不完整时按没有关键词处理，模型会继续按已有上下文回答
  }
  return ''
}

const formatToolExcerpts = (excerpts: { line: string }[]): string =>
  excerpts.length > 0
    ? excerpts.map((excerpt) => excerpt.line).join('\n')
    : '没有检索到相关记录。请如实告诉用户没找到，不要编造。'

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

/** 同一轮的重复发送闸门：统一用 cost/throttle 的 30 秒去重（规格 §16） */
const isDuplicateSend = (sessionId: string | null, text: string): boolean =>
  shouldThrottle(`send:${sessionId ?? 'new'}:${text.trim()}`)

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        // 落盘完成：释放内存暂存，并通知界面改用「从存储读出的数据」重建 blob URL
        if (files && files.length > 0) {
          db.dropStagedFiles(files.map((file) => file.id))
          notifyAttachmentsSaved()
        }
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  /** 刷新/关闭页面：先中断连接并落盘，避免半截回答留在内存里（规格 §14） */
  const abortAll = () => {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  const onPageHide = () => {
    abortAll()
    save()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)
  return () => {
    abortAll()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', onPageHide)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: MODEL,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    const activeId = get().activeId
    // 切换会话/新建对话时中断仍在流式输出的请求（规格 §14/§20 资源释放要求）
    if (activeId !== null) {
      getStreamController(activeId)?.abort()
    }
    set({ activeId: null })
    setLastChatId(null)
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    const previous = get().activeId
    if (previous !== null && previous !== id) {
      getStreamController(previous)?.abort()
    }
    touchSession(id)
    set({ activeId: id })
    // 记录上次退出的会话，下次启动回到这里（规格 §11.1）
    setLastChatId(id)
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    if (get().activeId === null) {
      setLastChatId(null)
    }
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  // 断网重试去重：同一会话同一句话 30 秒内不重复发送（规格 §16）
  if (isDuplicateSend(targetSessionId, text)) {
    return false
  }
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    // 新建对话必须先选角色卡（规格 §5）
    const roleId = activeRoleId()
    if (!roleId) {
      return false
    }
    const session: Session = {
      id: createId(),
      roleId,
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
    setLastChatId(session.id)
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 草稿附件已上传成功，每张图片都在上传前检查过长边，超限的已缩小。
      imageSizeChecked: isImage,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  // 先把附件 Blob 放进内存暂存：保存到 OPFS 是异步的，刚发送的图片要能立刻渲染
  void db.saveFiles(files.map(({ id, blob }) => ({ id, blob }))).catch(() => undefined)
  persist(sessionId)
  clearSentDraft(targetSessionId)
  // 用户回复后清掉主动开口通知（规格 §10.5）
  void import('../platform/index.js')
    .then((platform) => platform.clearNotifications())
    .catch(() => undefined)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  // 同一提问下已有的回答数就是「本轮已重新生成」次数（规格 §14）
  const previousReplies = path.filter(
    (message, position) => message.role === 'assistant' && path[position - 1]?.id === question.id
  ).length
  const reply = { ...createReply(), regenCount: previousReplies }
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question }, true)
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/**
 * 将 serverId 写回所有引用同一附件的消息。传入 null 会清除超限旧图的 ID，触发补传。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveServerIds = (sessionId: string, serverIds: ReadonlyMap<string, string | null>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const serverId = serverIds.get(file.id)
              return serverId === undefined
                ? file
                : { ...file, serverId, imageSizeChecked: file.isImage && serverId !== null }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId && serverId !== file.serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).reverse()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    throwIfAborted(signal)
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (
  sessionId: string,
  initial: AssistantMessage,
  request: Request,
  regenerated = false
) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState(), new Date())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        // 陪伴层上下文：角色卡 + 记忆 + 摘要 + 相关原文进稳定 system，最近对话与本轮走 messages。
        // 任何一步失败都退回上游默认拼装，保证能继续说下去。
        let system = SYSTEM_PROMPT
        let messages: MessageParam[] = toRequestMessages(
          prepared.history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder
        )
        const sessionSnapshot = getSession(sessionId)
        const role = getRole(sessionSnapshot?.roleId)
        if (role && sessionSnapshot) {
          try {
            const turn: CompanionTurn = {
              session: sessionSnapshot,
              role,
              history: prepared.history,
              question: prepared.question,
              prefix: prepared.prefix,
              latestReminder,
              signal: controller.signal,
            }
            const companion = await buildCompanionPrompt(turn)
            if (companion) {
              system = companion.system
              messages = companion.messages
              onCardsUsed(role.id, companion.cardIds)
            }
          } catch (error) {
            db.reportStorageError('build companion prompt')(error)
          }
        }
        const withTool = Boolean(role) && !customToolUnsupported
        let toolRounds = 0
        for (;;) {
          const events = streamMessage(
            useSettings.getState().apiKey ?? '',
            {
              model: initial.model ?? MODEL,
              system,
              messages,
              thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
              safety_check: SAFETY_CHECK,
              tools: serverTools(initial.search ?? false, withTool),
              stream_options: { include_usage: true },
              ...(titleRequests.has(controller) ? { title: { enabled: true } } : {}),
            },
            controller.signal
          )
          const blockIndexes = new Map<number, number>()
          let toolCall: { id: string; name: string; json: string } | null = null
          for await (const event of events) {
            receivedContent ||= event.type === 'content_block_start'
            if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
              toolCall = { id: event.content_block.id, name: event.content_block.name, json: '' }
            } else if (
              event.type === 'content_block_delta' &&
              event.delta.type === 'input_json_delta' &&
              toolCall
            ) {
              toolCall.json += event.delta.partial_json
            }
            if (
              event.type === 'message_delta' &&
              (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
              event.delta.title?.trim() &&
              titleRequests.has(controller) &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
              titleRequests.delete(controller)
            }
            reply = applyEvent(reply, event, Date.now(), blockIndexes)
            if (document.visibilityState === 'hidden') {
              flush()
            } else {
              frame ||= requestAnimationFrame(flush)
            }
          }
          // 模型要求追加原文检索：跑一次本地检索，带着结果再请求一次（最多两次）
          if (toolCall && toolCall.name === 'search_history' && role && toolRounds < 2) {
            const keyword = parseToolKeyword(toolCall.json)
            // 关闭会话记忆互通时，模型追加检索也只能看到当前会话的原文
            const shared = useSettings.getState().memorySharedAcrossChats !== false
            const excerpts = keyword
              ? shared
                ? await searchRawByKeyword(role.id, keyword)
                : (await searchRawMessages(role.id, keyword, sessionId)).excerpts
              : []
            messages = [
              ...messages,
              {
                role: 'assistant',
                content: [
                  { type: 'tool_use', id: toolCall.id, name: 'search_history', input: { keyword } },
                ],
              },
              {
                role: 'user',
                content: [
                  { type: 'tool_result', tool_use_id: toolCall.id, content: formatToolExcerpts(excerpts) },
                ],
              },
            ]
            // 工具轮本身不进入回答，丢弃已收到的空壳块
            reply = { ...reply, blocks: [], status: 'pending', stopReason: undefined }
            updateReply(sessionId, reply)
            toolRounds += 1
            continue
          }
          reply = settleReply(reply, 'done', Date.now())
          break
        }
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        // 服务端不接受自定义客户端工具时，本次运行内降级为不声明工具后重试一次
        if (!customToolUnsupported && toolErrorMentionsSchema(error)) {
          customToolUnsupported = true
          continue
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    // 回答结束后的后台任务：记忆写入、情绪变化、摘要（失败不影响对话，规格 §6.2/§9.2/§8）
    if (reply.status === 'done') {
      const session = getSession(sessionId)
      const role = getRole(session?.roleId)
      if (session && role) {
        try {
          onTurnFinished({
            session,
            role,
            question: request.question,
            reply,
            history: request.history,
            regenerated,
          })
        } catch (error) {
          db.reportStorageError('post turn tasks')(error)
        }
      }
    }
  }
}

/* ---------------- 陪伴层消息操作（规格 §11.3） ---------------- */

/** 中断全部正在进行的生成（切页、清空数据、组件卸载时调用） */
export const abortAllStreams = () => {
  for (const controller of Object.values(get().streaming)) {
    controller.abort()
  }
}

const pairedMessageId = (session: Session, message: Message): string | null => {
  if (message.role === 'user') {
    const reply = session.messages.find(
      (item) => item.parentId === message.id && item.role === 'assistant'
    )
    return reply?.id ?? null
  }
  return message.parentId ?? null
}

/**
 * 「忘掉这轮」：该问该答不进入记忆、不进入上下文，但记录保留可翻。
 * 同时撤掉这一轮已经产出的记忆卡。
 */
export const excludeRound = (sessionId: string, messageId: string): boolean => {
  if (get().importingHistory) {
    return false
  }
  const session = getSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  if (!session || !message) {
    return false
  }
  const ids = new Set([message.id, pairedMessageId(session, message)].filter(Boolean) as string[])
  updateSession(sessionId, (current) => ({
    ...current,
    messages: current.messages.map((item) =>
      ids.has(item.id) ? { ...item, excluded: true } : item
    ),
  }))
  persist(sessionId)
  onRoundForgotten(session.roleId, [...ids])
  return true
}

/**
 * 「恢复这一轮」：清掉该轮问+答的 excluded 标记，并取消该轮记忆卡的归档。
 * 返回这一轮是否恢复成功；卡片恢复是异步的，传 onCardsRestored 可拿到张数（失败为 null）。
 */
export const restoreRound = (
  sessionId: string,
  messageId: string,
  onCardsRestored?: (count: number | null) => void
): boolean => {
  if (get().importingHistory) {
    return false
  }
  const session = getSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  if (!session || !message || !message.excluded) {
    return false
  }
  const ids = new Set([message.id, pairedMessageId(session, message)].filter(Boolean) as string[])
  updateSession(sessionId, (current) => ({
    ...current,
    messages: current.messages.map((item) =>
      ids.has(item.id) ? { ...item, excluded: false } : item
    ),
  }))
  persist(sessionId)
  const restored = onRoundRestored(session.roleId, [...ids])
  if (onCardsRestored) {
    void restored.then(onCardsRestored, () => onCardsRestored(null))
  } else {
    void restored.catch(() => undefined)
  }
  return true
}

/**
 * 真删：删除该消息与配对的另一条（问↔答），其余分支保留。
 * 同时清空引用它的卡片的 sourceMsgId，卡片正文保留（规格 §11.3）。
 */
export const deleteMessage = (sessionId: string, messageId: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  if (!session || !message) {
    return false
  }
  const pairId = pairedMessageId(session, message)
  const removed = new Set([message.id, ...(pairId ? [pairId] : [])])
  const parentId = message.role === 'user' ? (message.parentId ?? null) : message.parentId ?? null
  const messages = session.messages
    .filter((item) => !removed.has(item.id))
    .map((item) =>
      item.parentId !== null && item.parentId !== undefined && removed.has(item.parentId)
        ? { ...item, parentId }
        : item
    )
  const root = messages.find((item) => item.parentId === null)?.id ?? null
  updateSession(sessionId, (current) => ({
    ...current,
    messages,
    rootMessageId: current.rootMessageId && removed.has(current.rootMessageId) ? root : current.rootMessageId,
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void clearCardSource(session.roleId, message.id).catch(() => undefined)
  if (pairId) {
    void clearCardSource(session.roleId, pairId).catch(() => undefined)
  }
  return true
}

/** 「记住这句」：把一句话手动记成卡片，evidence 用该句原文 */
export const rememberMessage = async (
  sessionId: string,
  messageId: string,
  input: { type: CardType; text: string }
): Promise<boolean> => {
  const session = getSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  const role = getRole(session?.roleId)
  if (!session || !message || !role) {
    return false
  }
  const original =
    message.role === 'user'
      ? message.content
      : message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
  const text = input.text.trim() || original.trim()
  if (!text) {
    return false
  }
  await createCard(role, {
    type: input.type,
    text,
    evidence: original.slice(0, 200),
    ctx: '',
    sourceMsgId: message.id,
    keep: true,
  })
  return true
}

/**
 * 主动开口落地：把角色说的话写进最近会话（没有会话就新建一条），并返回 chatId。
 * 通知由主动开口服务负责发，这里只落数据。
 */
export const deliverProactive = async (
  roleId: string,
  content: string,
  meta: { reason: string; ts: number }
): Promise<string | null> => {
  if (get().importingHistory || !content.trim()) {
    return null
  }
  const candidates = get()
    .sessions.filter((session) => session.roleId === roleId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  let chatId = candidates.find((session) => !getStreamController(session.id))?.id ?? null
  if (chatId !== null && !getSession(chatId)) {
    // 只存在列表里的会话，先把详情读出来，再追加消息
    await ensureSessionLoaded(chatId)
  }
  const now = meta.ts || Date.now()
  if (chatId === null) {
    const session: Session = {
      id: createId(),
      roleId,
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    chatId = session.id
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
    }))
  }
  const session = getSession(chatId)
  if (!session) {
    return null
  }
  const last = getVisibleMessages(session).at(-1)
  const message: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: now,
    model: MODEL,
    thinking: false,
    search: false,
    prefix: true,
    status: 'done',
    blocks: [{ type: 'text', text: content }],
    regenCount: 0,
  }
  updateSession(chatId, (current) => ({
    ...appendBranch(current, last?.id ?? null, [message]),
    updatedAt: now,
  }))
  persist(chatId)
  return chatId
}

