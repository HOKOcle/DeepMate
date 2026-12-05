/**
 * 规格 §4 的目录结构，所有路径集中在这里，避免各处拼字符串。
 *
 * roles/{roleId}/role.json | cards.json | state.json | avatar
 * chats/{chatId}/chat.json | messages.json | summaries/ | att/
 * settings.json
 */

export const DATA_VERSION = 1

export const rootPaths = {
  settings: 'settings.json',
  apiKey: 'secrets/api-key.json',
} as const

export const roleDir = (roleId: string) => `roles/${roleId}`
export const rolePath = (roleId: string) => `${roleDir(roleId)}/role.json`
export const cardsPath = (roleId: string) => `${roleDir(roleId)}/cards.json`
export const statePath = (roleId: string) => `${roleDir(roleId)}/state.json`
export const avatarPath = (roleId: string) => `${roleDir(roleId)}/avatar`
export const rolesRoot = 'roles'

export const chatDir = (chatId: string) => `chats/${chatId}`
export const chatPath = (chatId: string) => `${chatDir(chatId)}/chat.json`
export const messagesPath = (chatId: string) => `${chatDir(chatId)}/messages.json`
export const summaryPath = (chatId: string, branchHash: string) =>
  `${chatDir(chatId)}/summaries/${branchHash}.json`
export const summariesDir = (chatId: string) => `${chatDir(chatId)}/summaries`
export const attachmentsDir = (chatId: string) => `${chatDir(chatId)}/att`
export const attachmentPath = (chatId: string, fileId: string) =>
  `${attachmentsDir(chatId)}/${fileId}`
export const chatIndexPath = (chatId: string, shard: number) =>
  `${chatDir(chatId)}/index/${String(shard).padStart(4, '0')}.json`
export const chatIndexDir = (chatId: string) => `${chatDir(chatId)}/index`
export const chatsRoot = 'chats'

/** 导入上游历史后的「待提炼」池（规格 §15），不并入 chats/ */
export const pendingHistoryRoot = 'history'
export const pendingHistoryDir = (importId: string) => `${pendingHistoryRoot}/${importId}`
export const pendingHistorySessions = (importId: string) =>
  `${pendingHistoryDir(importId)}/sessions.json`
export const pendingHistoryProgress = (importId: string) =>
  `${pendingHistoryDir(importId)}/progress.json`
export const pendingHistoryMeta = (importId: string) => `${pendingHistoryDir(importId)}/meta.json`

/** 由路径反推 chatId / roleId（list 目录时使用） */
export const chatIdOfDir = (name: string) => name
export const roleIdOfDir = (name: string) => name
