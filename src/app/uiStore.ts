/**
 * 页面栈（规格 §11）：聊天页是常驻层，其余页面以覆盖层叠在上面。
 * 不用路由库，也不依赖 history / hash，Android 容器内 file:// 与 https:// 都能用。
 */
import { create } from 'zustand'
import { abortAllStreams, newChat, useChatStore } from '../services/chat/store.js'

export type SettingsSection =
  | 'general'
  | 'api'
  | 'appearance'
  | 'memory'
  | 'status'
  | 'data'
  | 'storage'
  | 'clear'
  | 'about'

export type UiPage =
  | { name: 'chat' }
  | { name: 'roles' }
  | { name: 'roleEditor'; roleId: string | null }
  | { name: 'memory' }
  | { name: 'cardEditor'; cardId: string | null }
  | { name: 'settings'; section: SettingsSection }
  | { name: 'usage'; chatId: string; messageId: string }

type UiState = {
  stack: UiPage[]
  /** 新建对话前必须先选角色卡（规格 §5）：为 true 时角色选择页不可返回跳过 */
  requireRole: boolean
  /** 完成选角后要立刻开始的新对话 */
  pendingNewChat: boolean
}

export const useUiStore = create<UiState>(() => ({
  stack: [{ name: 'chat' }],
  requireRole: false,
  pendingNewChat: false,
}))

const current = (state: UiState) => state.stack[state.stack.length - 1] ?? { name: 'chat' }

export const useCurrentPage = () => useUiStore((state) => current(state))

export const pushPage = (page: UiPage) => {
  useUiStore.setState((state) => ({ stack: [...state.stack, page] }))
}

export const popPage = () => {
  useUiStore.setState((state) => {
    if (state.requireRole) {
      return state
    }
    if (state.stack.length <= 1) {
      return state
    }
    return { stack: state.stack.slice(0, -1) }
  })
}

export const replacePage = (page: UiPage) => {
  useUiStore.setState((state) => ({
    stack: [...state.stack.slice(0, -1), page],
  }))
}

export const resetToChat = () => {
  useUiStore.setState({ stack: [{ name: 'chat' }], requireRole: false, pendingNewChat: false })
}

/** 新建对话：先进入角色选择（不能跳过） */
export const startNewChat = () => {
  useUiStore.setState((state) => ({
    requireRole: true,
    pendingNewChat: true,
    stack: [...state.stack, { name: 'roles' }],
  }))
}

/** 选完角色：回到聊天页并真正切到「新会话」（activeId 置空，下次发送才建新 sessionId） */
export const finishRoleSelection = () => {
  // 切角色时停掉所有旧会话的流，避免旧请求把发送状态拖住
  abortAllStreams()
  newChat()
  // 兜底清掉可能还没走完 finally 的 streaming/importing 锁，保证新会话立刻能发
  useChatStore.setState({ streaming: {}, importingHistory: false })
  useUiStore.setState({ requireRole: false, pendingNewChat: false, stack: [{ name: 'chat' }] })
}

export const canGoBack = () => {
  const state = useUiStore.getState()
  return !state.requireRole && state.stack.length > 1
}

export const goBack = (): boolean => {
  if (!canGoBack()) {
    return false
  }
  popPage()
  return true
}

/** 设置页内部层级：general=0，其余子页=1（系统返回键据此逐级返回） */
export const settingsSectionDepth = (section: SettingsSection): number =>
  section === 'general' ? 0 : 1

/** 在当前「设置」页内切换到某个子页；不新增页面栈层（返回键逐级返回由 App 处理） */
export const navigateSettings = (section: SettingsSection) => {
  useUiStore.setState((state) => {
    const index = state.stack.length - 1
    const top = state.stack[index]
    if (!top || top.name !== 'settings' || top.section === section) {
      return state
    }
    const stack = [...state.stack]
    stack[index] = { name: 'settings', section }
    return { stack }
  })
}

/**
 * 系统返回键/手势：如果当前在设置子页，先回设置首页（一级），返回 true；
 * 否则交给 App 的通用 `goBack()` 退栈。
 */
export const settingsBack = (): boolean => {
  const state = useUiStore.getState()
  const top = state.stack[state.stack.length - 1]
  if (top?.name === 'settings' && top.section !== 'general') {
    navigateSettings('general')
    return true
  }
  return false
}
