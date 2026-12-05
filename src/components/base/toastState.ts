import { create } from 'zustand'
import type { LinkedMessage, TranslationKey } from '../../i18n/index.js'

/** 轻提示：同一时间只显示一条，新的替换旧的，到时自动消失；文案在渲染时按当前语言翻译 */
export type ToastAction = { key: TranslationKey; onClick: () => void }
type ToastMessage = LinkedMessage & { action?: ToastAction }
type ToastState = { id: number; message: ToastMessage | string | null }

export const useToast = create<ToastState>(() => ({ id: 0, message: null }))

const DURATION = 3000
/** 带链接时多留一些时间，方便点击 */
const LINK_DURATION = 5000
let timer = 0

export const showToast = (message: ToastMessage | string) => {
  window.clearTimeout(timer)
  useToast.setState((state) => ({ id: state.id + 1, message }))
  const duration =
    typeof message !== 'string' && (message.link || message.action) ? LINK_DURATION : DURATION
  timer = window.setTimeout(() => useToast.setState({ message: null }), duration)
}
