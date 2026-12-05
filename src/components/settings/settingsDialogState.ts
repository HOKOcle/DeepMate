/**
 * 设置页入口（规格 §11.6）：设置是整页而不是弹窗，走 `app/uiStore.ts` 的页面栈。
 *
 * 保留上游的 `openSettings / closeSettings / ensureApiKey` 三个导出名，
 * Sider、ChatInput、AssistantMessage、UserMessage 里已有的调用不用改。
 */
import {
  navigateSettings,
  popPage,
  pushPage,
  useUiStore,
  type SettingsSection,
  type UiPage,
} from '../../app/uiStore.js'
import { hasVault } from '../../services/security/keyVault.js'
import { useSettings } from '../../services/settings.js'

export type { SettingsSection }

/** 页面栈顶；setter 里不能用 hook，统一从 store 直接取 */
const currentPage = (): UiPage | undefined => useUiStore.getState().stack.at(-1)

/** 当前是否停在设置页（组件里订阅页面栈用） */
export const useSettingsOpen = (): boolean =>
  useUiStore((state) => state.stack.at(-1)?.name === 'settings')

/**
 * 打开设置并选中分组：已经在设置页时只切换分组（不新增栈层，返回键仍逐级返回），
 * 否则把设置页压栈。没有 Key 时上游调用方会传 'api'，与新的页面栈语义一致。
 */
export const openSettings = (section: SettingsSection) => {
  const current = currentPage()
  if (current?.name === 'settings') {
    navigateSettings(section)
    return
  }
  pushPage({ name: 'settings', section })
}

/** 关闭设置：栈里没有设置页时什么也不做 */
export const closeSettings = () => {
  if (currentPage()?.name === 'settings') {
    popPage()
  }
}

/**
 * 没有 API Key 时打开设置并选中 API 页，返回是否已有 Key。
 * Key 以内存中的解密结果为准；已经存在加密文件说明启动时会走解锁流程。
 */
export const ensureApiKey = (): boolean => {
  if (useSettings.getState().apiKey || hasVault()) {
    return true
  }
  openSettings('api')
  return false
}
