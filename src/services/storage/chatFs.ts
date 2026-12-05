/**
 * 聊天数据的文件存储（替代上游的 IndexedDB 实现，规格 §4）。
 *
 * 对外保持上游 `services/chat/db.ts` 的导出接口不变，store 与历史导入逻辑无需改动：
 * 每个会话落到 `chats/{chatId}/chat.json` + `messages.json`，附件原件落在 `chats/{chatId}/att/`。
 * messages.json 按规格字段 `{ id, chatId, speaker, content, ts, attachments[], excluded }` 落盘，
 * 上游渲染需要的分支 / 内容块等字段一并保留（不影响规格字段的读取）。
 */
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  Session,
  SessionSummary,
  UserMessage,
} from '../chat/types.js'
import { attachmentPath, attachmentsDir, chatDir, chatPath, chatsRoot, messagesPath } from './paths.js'
import { readVersioned, writeVersioned } from './records.js'
import {
  clearVfsTree,
  listVfs,
  removeVfs,
  readVfsBlob,
  writeVfsBlob,
} from './vfs.js'

/** 文件原件：附件的本地 id + Blob；所有引用同一 id 的消息共用一份 */
export type StoredFile = {
  id: string
  blob: Blob
}

/* ---------------- 落盘格式 ---------------- */

type MessageRecord = {
  id: string
  chatId: string
  speaker: 'user' | 'assistant'
  content: string
  ts: number
  attachments: FileAttachment[]
  excluded: boolean
  // 以下字段供上游渲染与续写使用，规格未规定但必须保留
  [key: string]: unknown
}

type MessagesFile = {
  version: number
  chatId: string
  /** 摘要已覆盖到的消息序号，由 messages.json 自己记录，避免摘要文件丢失后重复覆盖 */
  coveredUpTo: number
  messages: MessageRecord[]
}

type ChatFile = {
  version: number
  id: string
  roleId: string
  title: string
  createdAt: number
  lastActive: number
  rootMessageId?: string | null
}

const assistantText = (message: AssistantMessage): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

const toRecord = (chatId: string, message: Message): MessageRecord => {
  const { createdAt, role, ...rest } = message
  const base: MessageRecord = {
    ...rest,
    id: message.id,
    chatId,
    speaker: role,
    content: role === 'user' ? message.content : assistantText(message),
    ts: createdAt,
    attachments: role === 'user' ? message.files : [],
    excluded: message.excluded === true,
  }
  return base
}

const fromRecord = (record: MessageRecord): Message => {
  const { speaker, content, ts, attachments, excluded, chatId, ...rest } = record
  // chatId 已由文件路径承载，读取时不再需要
  void chatId
  if (speaker === 'user') {
    return {
      ...rest,
      id: record.id,
      role: 'user',
      content,
      files: Array.isArray(attachments) ? attachments : [],
      createdAt: ts,
      ...(excluded ? { excluded: true } : {}),
    } as UserMessage
  }
  return {
    ...rest,
    id: record.id,
    role: 'assistant',
    createdAt: ts,
    ...(excluded ? { excluded: true } : {}),
  } as AssistantMessage
}

const toChatFile = (session: Session): ChatFile => ({
  version: 0,
  id: session.id,
  roleId: session.roleId,
  title: session.title,
  createdAt: session.createdAt,
  lastActive: session.updatedAt,
  rootMessageId: session.rootMessageId,
})

const fromChatFile = (file: ChatFile, messages: Message[]): Session => ({
  id: file.id,
  roleId: file.roleId,
  title: file.title,
  createdAt: file.createdAt,
  updatedAt: file.lastActive,
  messages,
  rootMessageId: file.rootMessageId,
})

const toSummary = (file: ChatFile): SessionSummary => ({
  id: file.id,
  roleId: file.roleId,
  title: file.title,
  createdAt: file.createdAt,
  updatedAt: file.lastActive,
})

/* ---------------- 附件索引 ---------------- */

/** fileId → 绝对路径；保存/导入后增量维护，缺失时重建一次 */
let attachmentIndex: Map<string, string> | null = null
const stagedAttachments = new Map<string, StoredFile>()

const rebuildAttachmentIndex = async () => {
  const index = new Map<string, string>()
  for (const entry of await listVfs(chatsRoot)) {
    if (entry.kind !== 'directory') {
      continue
    }
    for (const file of await listVfs(attachmentsDir(entry.name))) {
      if (file.kind === 'file') {
        index.set(file.name, file.path)
      }
    }
  }
  attachmentIndex = index
}

const rememberAttachment = (id: string, path: string) => {
  if (attachmentIndex) {
    attachmentIndex.set(id, path)
  }
}

const forgetAttachment = (id: string) => {
  attachmentIndex?.delete(id)
}

/* ---------------- 写入串行化 ---------------- */

/** 同一会话的写入按调用顺序串行，避免两次保存交错写出半个文件 */
const writeQueues = new Map<string, Promise<void>>()
const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.then(task, task)
  writeQueues.set(
    key,
    next.then(
      () => undefined,
      () => undefined
    )
  )
  return next
}

/* ---------------- 会话 ---------------- */

export const loadSessionSummaries = async (): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  for (const entry of await listVfs(chatsRoot)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const chat = await readVersioned<ChatFile>(chatPath(entry.name), 'chat')
    if (chat) {
      summaries.push(toSummary(chat))
    }
  }
  return summaries
}

export const loadSession = async (id: string): Promise<Session | undefined> => {
  const chat = await readVersioned<ChatFile>(chatPath(id), 'chat')
  if (!chat) {
    return undefined
  }
  const file = await readVersioned<MessagesFile>(messagesPath(id), 'messages')
  const messages = (file?.messages ?? []).map(fromRecord)
  return fromChatFile(chat, messages)
}

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  await enqueue(session.id, async () => {
    if (files.length > 0) {
      for (const file of files) {
        const path = attachmentPath(session.id, file.id)
        await writeVfsBlob(path, file.blob)
        rememberAttachment(file.id, path)
      }
    }
    const messages: MessagesFile = {
      version: 0,
      chatId: session.id,
      coveredUpTo: 0,
      messages: session.messages.map((message) => toRecord(session.id, message)),
    }
    await writeVersioned(chatPath(session.id), toChatFile(session))
    await writeVersioned(messagesPath(session.id), messages)
  })
}

/** 未打开的会话也可重命名，只读写 chat.json */
export const renameSession = async (id: string, title: string): Promise<void> => {
  await enqueue(id, async () => {
    const chat = await readVersioned<ChatFile>(chatPath(id), 'chat')
    if (chat) {
      await writeVersioned(chatPath(id), { ...chat, title })
    }
  })
}

/** 删除会话：连同 summaries/、att/ 一起删，卡片的 sourceMsgId 由记忆服务清理 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  await enqueue(sessionId, async () => {
    const index = await ensureAttachmentIndex()
    for (const fileId of [...index.keys()]) {
      if (index.get(fileId)?.startsWith(`${attachmentsDir(sessionId)}/`)) {
        forgetAttachment(fileId)
      }
    }
    await removeVfs(chatDir(sessionId))
  })
}

/* ---------------- 附件原件 ---------------- */

const ensureAttachmentIndex = async () => {
  if (!attachmentIndex) {
    await rebuildAttachmentIndex()
  }
  return attachmentIndex ?? new Map<string, string>()
}

/** 保存未并入会话的原件（导入前的暂存） */
export const saveFiles = async (files: StoredFile[]): Promise<void> => {
  for (const file of files) {
    stagedAttachments.set(file.id, file)
  }
}

export const loadFile = async (id: string): Promise<Blob | undefined> => {
  const staged = stagedAttachments.get(id)
  if (staged) {
    return staged.blob
  }
  const index = await ensureAttachmentIndex()
  let path = index.get(id)
  if (!path) {
    await rebuildAttachmentIndex()
    path = attachmentIndex?.get(id)
  }
  if (!path) {
    return undefined
  }
  const blob = await readVfsBlob(path)
  return blob ?? undefined
}

/** 落盘成功后释放内存暂存（暂存只用于「刚发送、还没写完」的这段时间） */
export const dropStagedFiles = (ids: string[]): void => {
  for (const id of ids) {
    stagedAttachments.delete(id)
  }
}

/** 清空全部附件索引缓存（清空数据后调用） */
export const resetAttachmentCache = () => {
  attachmentIndex = null
  stagedAttachments.clear()
}

/* ---------------- 导入暂存 ---------------- */

const stagingRoot = 'staging'
const stagedSessionsDir = `${stagingRoot}/sessions`
const stagedFilesDir = `${stagingRoot}/att`

export const clearStaging = async (): Promise<void> => {
  stagedAttachments.clear()
  await clearVfsTree(stagingRoot)
}

export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  for (const session of sessions) {
    const messages: MessagesFile = {
      version: 0,
      chatId: session.id,
      coveredUpTo: 0,
      messages: session.messages.map((message) => toRecord(session.id, message)),
    }
    await writeVersioned(`${stagedSessionsDir}/${session.id}.json`, {
      chat: toChatFile(session),
      messages,
    })
  }
}

export const saveStagingFiles = async (files: StoredFile[]): Promise<void> => {
  for (const file of files) {
    stagedAttachments.set(file.id, file)
    await writeVfsBlob(`${stagedFilesDir}/${file.id}`, file.blob)
  }
}

/** 回填 MIME，保留归档中的 isImage 标识 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  if (sessionIds.size === 0) {
    return
  }
  for (const id of sessionIds) {
    const path = `${stagedSessionsDir}/${id}.json`
    const staged = await readVersioned<{ chat: ChatFile; messages: MessagesFile }>(path, 'messages')
    if (!staged) {
      continue
    }
    let changed = false
    for (const message of staged.messages.messages) {
      for (const file of message.attachments) {
        const type = types.get(file.id) ?? ''
        if (file.mimeType !== type) {
          file.mimeType = type
          changed = true
        }
      }
    }
    if (changed) {
      await writeVersioned(path, staged)
    }
  }
}

const listStagedSessions = async () => {
  const sessions: { session: Session; fileIds: Set<string> }[] = []
  for (const entry of await listVfs(stagedSessionsDir)) {
    if (entry.kind !== 'file') {
      continue
    }
    const staged = await readVersioned<{ chat: ChatFile; messages: MessagesFile }>(
      entry.path,
      'messages'
    )
    if (!staged?.chat) {
      continue
    }
    const messages = (staged.messages?.messages ?? []).map(fromRecord)
    const session = fromChatFile(staged.chat, messages)
    const fileIds = new Set<string>()
    for (const message of messages) {
      if (message.role === 'user') {
        for (const file of message.files) {
          fileIds.add(file.id)
        }
      }
    }
    sessions.push({ session, fileIds })
  }
  return sessions
}

/**
 * 导入完成后用暂存替换正式数据：先清空 chats/，再把暂存会话逐条写入；
 * 附件按引用复制到各自会话的 att/，未被引用的暂存原件丢弃。
 * 全部成功后才删除暂存；中途失败时删除已写入的 chats/ 并从暂存重来的能力由调用方重试。
 */
export const commitStaging = async (): Promise<SessionSummary[]> => {
  const sessions = await listStagedSessions()
  attachmentIndex = null
  stagedAttachments.clear()
  await clearVfsTree(chatsRoot)
  const summaries: SessionSummary[] = []
  const stagedFiles = new Map<string, Blob>()
  for (const entry of await listVfs(stagedFilesDir)) {
    if (entry.kind !== 'file') {
      continue
    }
    const blob = await readVfsBlob(entry.path)
    if (blob) {
      stagedFiles.set(entry.name, blob)
    }
  }
  for (const { session, fileIds } of sessions) {
    for (const fileId of fileIds) {
      const blob = stagedFiles.get(fileId)
      if (blob) {
        const path = attachmentPath(session.id, fileId)
        await writeVfsBlob(path, blob)
        rememberAttachment(fileId, path)
      }
    }
    await saveSession(session)
    summaries.push(toSummary(toChatFile(session)))
  }
  await clearVfsTree(stagingRoot)
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
