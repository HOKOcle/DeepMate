/**
 * 清除全部本地数据（规格 §11.6 清除全部 / §17 二次确认）。
 *
 * 删除：会话与消息、记忆卡、人设卡、附件与图片、情绪亲近心结与变化记录、全部摘要。
 * 保留：API Key（在 API 页单独清除）、应用设置（主题、字号、动效）。
 */
import { useCards } from './memory/cards.js'
import { useRoles } from './roles/roles.js'
import { useChatStore, abortAllStreams } from './chat/store.js'
import { resetAttachmentCache } from './storage/chatFs.js'
import { chatsRoot, pendingHistoryRoot, rolesRoot } from './storage/paths.js'
import { clearVfsTree, listVfs, measureVfsTree, openVfsFile, readVfsText } from './storage/vfs.js'

export type DataCounts = {
  sessions: number
  messages: number
  cards: number
  roles: number
  /** 附件与图片占用字节 */
  attachmentBytes: number
  summaries: number
}

const countJsonArray = (text: string | null, field: string): number => {
  if (!text) {
    return 0
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) {
      return 0
    }
    const value = (parsed as Record<string, unknown>)[field]
    return Array.isArray(value) ? value.length : 0
  } catch {
    return 0
  }
}

/** 清理前展示的数量统计（逐项带实际数量） */
export const countAllData = async (): Promise<DataCounts> => {
  const chats = (await listVfs(chatsRoot)).filter((entry) => entry.kind === 'directory')
  let messages = 0
  let attachmentBytes = 0
  let summaries = 0
  for (const chat of chats) {
    messages += countJsonArray(await readVfsText(`chats/${chat.name}/messages.json`), 'messages')
    const att = await measureVfsTree(`chats/${chat.name}/att`)
    attachmentBytes += att.bytes
    summaries += (await listVfs(`chats/${chat.name}/summaries`)).filter(
      (entry) => entry.kind === 'file'
    ).length
  }
  const roleDirs = (await listVfs(rolesRoot)).filter((entry) => entry.kind === 'directory')
  let cards = 0
  for (const role of roleDirs) {
    cards += countJsonArray(await readVfsText(`roles/${role.name}/cards.json`), 'cards')
  }
  return {
    sessions: chats.length,
    messages,
    cards,
    roles: roleDirs.length,
    attachmentBytes,
    summaries,
  }
}

/** 逐文件删除的进度回调；执行中不可中断（规格 §11.6） */
export type ClearProgress = (fraction: number, label: string) => void

export const clearAllData = async (onProgress: ClearProgress): Promise<void> => {
  abortAllStreams()
  onProgress(0.02, '停止正在进行的生成')
  const steps: { label: string; path: string }[] = [
    { label: '删除会话与消息', path: chatsRoot },
    { label: '删除记忆卡、人设与状态', path: rolesRoot },
    { label: '删除待提炼历史', path: pendingHistoryRoot },
    { label: '删除导入暂存', path: 'staging' },
  ]
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    onProgress(0.05 + (index / steps.length) * 0.85, step.label)
    await clearVfsTree(step.path)
  }
  resetAttachmentCache()
  onProgress(0.95, '清理内存中的缓存')
  useCards.setState({ roleId: null, cards: [], ready: false })
  useRoles.setState({ roles: [], activeRoleId: null, ready: true })
  useChatStore.setState({
    sessions: [],
    sessionCache: {},
    sessionLoadErrors: {},
    sessionSaveErrors: {},
    activeId: null,
  })
  onProgress(1, '完成')
}

/** 单个附件的占用与目录（存储位置详情页展示用） */
export const attachmentSize = async (chatId: string, fileId: string): Promise<number> => {
  const file = await openVfsFile(`chats/${chatId}/att/${fileId}`)
  return file?.size ?? 0
}
