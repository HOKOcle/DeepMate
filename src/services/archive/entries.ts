/**
 * 收集导出内容：把 chats/、roles/ 下的文件包装成分卷条目（规格 §12.1 包内容）。
 *
 * 只读 VFS，不写任何东西；聊天 JSON 原样打包，导入时原样合并，保证同一份数据反复
 * 导出 / 导入不丢字段（包括上游渲染需要的分支、内容块、思考与工具块）。
 */
import { fail } from '../chat/history/errors.js'
import {
  attachmentPath,
  attachmentsDir,
  avatarPath,
  cardsPath,
  chatPath,
  chatsRoot,
  messagesPath,
  rolePath,
  rolesRoot,
  statePath,
  summariesDir,
} from '../storage/paths.js'
import { listVfs, readVfsText } from '../storage/vfs.js'
import { fileSource, textSource, type ArchiveSource } from './source.js'
import type { PackageCounts } from './types.js'

const parseJson = (text: string, key: 'backupInvalidJson' | 'backupIncomplete'): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return fail(key)
  }
}

const messageCount = (text: string | null): number => {
  if (text === null) {
    return 0
  }
  const value = parseJson(text, 'backupIncomplete')
  if (typeof value !== 'object' || value === null) {
    return fail('backupIncomplete')
  }
  const messages = (value as { messages?: unknown }).messages
  return Array.isArray(messages) ? messages.length : fail('backupIncomplete')
}

const textEntry = async (
  name: string,
  path: string,
  required: boolean
): Promise<ArchiveSource | null> => {
  const text = await readVfsText(path)
  if (text === null) {
    return required ? fail('backupIncomplete') : null
  }
  return textSource(name, text)
}

/** 一个会话的全部条目：chat.json、messages.json、summaries/、att/。 */
export const collectChatSources = async (
  chatId: string
): Promise<{ sources: ArchiveSource[]; messageCount: number; summaries: number; attachments: number }> => {
  const sources: ArchiveSource[] = []
  const chat = await textEntry(`chats/${chatId}/chat.json`, chatPath(chatId), true)
  const rawMessages = await readVfsText(messagesPath(chatId))
  const messages = await textEntry(
    `chats/${chatId}/messages.json`,
    messagesPath(chatId),
    true
  )
  if (!chat || !messages) {
    return fail('backupIncomplete')
  }
  sources.push(chat, messages)

  let summaries = 0
  for (const entry of await listVfs(summariesDir(chatId))) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) {
      continue
    }
    const source = await textEntry(`chats/${chatId}/summaries/${entry.name}`, entry.path, false)
    if (source) {
      sources.push(source)
      summaries += 1
    }
  }

  let attachments = 0
  for (const entry of await listVfs(attachmentsDir(chatId))) {
    if (entry.kind !== 'file') {
      continue
    }
    const source = await fileSource(`chats/${chatId}/att/${entry.name}`, attachmentPath(chatId, entry.name))
    if (source) {
      sources.push(source)
      attachments += 1
    }
  }

  return { sources, messageCount: messageCount(rawMessages), summaries, attachments }
}

/** 一个角色卡的全部条目：role.json、cards.json、state.json、avatar。 */
export const collectRoleSources = async (roleId: string): Promise<ArchiveSource[]> => {
  const sources: ArchiveSource[] = []
  const role = await textEntry(`roles/${roleId}/role.json`, rolePath(roleId), true)
  if (!role) {
    return fail('backupIncomplete')
  }
  sources.push(role)
  for (const [name, path] of [
    ['cards.json', cardsPath(roleId)],
    ['state.json', statePath(roleId)],
  ] as const) {
    const source = await textEntry(`roles/${roleId}/${name}`, path, false)
    if (source) {
      sources.push(source)
    }
  }
  const avatar = await fileSource(`roles/${roleId}/avatar`, avatarPath(roleId))
  if (avatar) {
    sources.push(avatar)
  }
  return sources
}

/** 读 chat.json 的会话元数据；导出单会话时据此确定标题与所属角色。 */
export const readChatMeta = async (
  chatId: string
): Promise<{ roleId: string; title: string } | null> => {
  const text = await readVfsText(chatPath(chatId))
  if (text === null) {
    return null
  }
  const value = parseJson(text, 'backupIncomplete')
  if (typeof value !== 'object' || value === null) {
    return fail('backupIncomplete')
  }
  const record = value as { roleId?: unknown; title?: unknown }
  return {
    roleId: typeof record.roleId === 'string' ? record.roleId : '',
    title: typeof record.title === 'string' ? record.title : '',
  }
}

/** chats/ 下已有的会话 ID（导出全部时使用，不依赖内存里的列表）。 */
export const listLocalChatIds = async (): Promise<string[]> => {
  const ids: string[] = []
  for (const entry of await listVfs(chatsRoot)) {
    if (entry.kind === 'directory') {
      ids.push(entry.name)
    }
  }
  return ids
}

/** roles/ 下已有的角色 ID。 */
export const listLocalRoleIds = async (): Promise<string[]> => {
  const ids: string[] = []
  for (const entry of await listVfs(rolesRoot)) {
    if (entry.kind === 'directory') {
      ids.push(entry.name)
    }
  }
  return ids
}

export const addCounts = (target: PackageCounts, value: Partial<PackageCounts>): PackageCounts => ({
  chats: target.chats + (value.chats ?? 0),
  messages: target.messages + (value.messages ?? 0),
  roles: target.roles + (value.roles ?? 0),
  summaries: target.summaries + (value.summaries ?? 0),
  attachments: target.attachments + (value.attachments ?? 0),
})
