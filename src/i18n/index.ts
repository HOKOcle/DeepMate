import { useSettings } from '../services/settings.js'
import { companionEn, companionZh } from './companion/index.js'
import { en as baseEn } from './en.js'
import { zh as baseZh } from './zh.js'

/** 上游文案 + 陪伴层文案；陪伴层的键由 `i18n/companion/*.ts` 提供（各自 `as const`） */
const zh: Record<string, string> = { ...baseZh, ...companionZh }
const en: Record<string, string> = { ...baseEn, ...companionEn }

export type CompanionKey = Extract<keyof typeof companionZh, string>
export type TranslationKey = Extract<keyof typeof baseZh, string> | CompanionKey
export type TranslationParams = Record<string, string | number>
export type TranslationMessage = { key: TranslationKey; params?: TranslationParams }
/** 带文字链接的提示：link 跟在正文后，在新窗口打开；type 为 error 时前面带错误图标 */
export type LinkedMessage = TranslationMessage & {
  type?: 'error'
  link?: { key: TranslationKey; href: string }
}

export const isTranslationKey = (key: unknown): key is TranslationKey =>
  typeof key === 'string' && Object.hasOwn(zh, key)

/** 缺英文文案时回落中文，避免新增页面在英文环境显示键名 */
const createTranslate =
  (messages: Record<string, string>, fallback: Record<string, string>) =>
  (key: string, params?: TranslationParams): string =>
    (messages[key] ?? fallback[key] ?? key).replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = params?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
    })

const translators: Record<string, (key: string, params?: TranslationParams) => string> = {
  'zh-CN': createTranslate(zh, zh),
  'en-US': createTranslate(en, zh),
}

/** 组件订阅语言变化；普通函数在调用时读取当前语言。 */
export const useTranslate = () => useSettings((state) => translators[state.locale])

export const translate = (key: TranslationKey, params?: TranslationParams): string =>
  translators[useSettings.getState().locale](key, params)
