import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { rootPaths } from './storage/paths.js'
import { readVersioned, writeVersioned } from './storage/records.js'
import { readVfsText } from './storage/vfs.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/**
 * 本机设置。规格 §4 要求落到 settings.json；localStorage 只作为首屏快速回填的镜像，
 * 避免异步读文件期间主题/字号闪一下。API Key 不在这里明文存储（见 services/security/keyVault.ts）。
 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
  /** 字号 14–24px（规格 §11.6 外观） */
  fontSize: number
  /** 自动记忆总开关；按角色的开关在 role.autoMemory */
  autoMemoryGlobal: boolean
  /** 会话记忆互通：默认开；关闭后每个会话只看自己提取的卡 */
  memorySharedAcrossChats: boolean
  /** 本轮不提取：只对下一轮生效（规格 §16） */
  skipMemoryThisRound: boolean
  /** 用户手动改卡的代数；提取开始与结束不一致时丢弃结果（规格 §6.2） */
  memoryRevision: number
  lowMotion: boolean
  /** 上次退出的会话（规格 §11.1 启动回到上次退出的会话） */
  lastChatId: string | null
}

const KEYS = {
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  fontSize: 'remember2:font-size',
  autoMemoryGlobal: 'remember2:auto-memory',
  memorySharedAcrossChats: 'remember2:memory-shared',
  lowMotion: 'remember2:low-motion',
  lastChatId: 'remember2:last-chat',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const initialFontSize = (): number => {
  const value = Number(read(KEYS.fontSize))
  return Number.isFinite(value) && value >= 14 && value <= 24 ? value : 14
}

export const useSettings = create<Settings>(() => ({
  apiKey: null,
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  fontSize: initialFontSize(),
  autoMemoryGlobal: read(KEYS.autoMemoryGlobal) !== 'false',
  memorySharedAcrossChats: read(KEYS.memorySharedAcrossChats) !== 'false',
  skipMemoryThisRound: false,
  memoryRevision: 0,
  lowMotion: read(KEYS.lowMotion) === 'true',
  lastChatId: read(KEYS.lastChatId),
}))

/* ---------------- settings.json（规格 §4） ---------------- */

type SettingsFile = {
  version: number
  themePreference: ThemePreference
  fontSize: number
  locale: Locale
  autoMemoryGlobal: boolean
  memorySharedAcrossChats: boolean
  lowMotion: boolean
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
  ttsVoice: TtsVoice
  location: UserLocation | null
  /** 上次退出的会话；只用于启动恢复，不写进 settings.json 的稳定字段也可接受（这里一并存） */
  lastChatId: string | null
}

const toFile = (state: Settings): SettingsFile => ({
  version: 0,
  themePreference: state.themePreference,
  fontSize: state.fontSize,
  locale: state.locale,
  autoMemoryGlobal: state.autoMemoryGlobal,
  memorySharedAcrossChats: state.memorySharedAcrossChats,
  lowMotion: state.lowMotion,
  thinking: state.thinking,
  search: state.search,
  siderCollapsed: state.siderCollapsed,
  ttsVoice: state.ttsVoice,
  location: state.location,
  lastChatId: state.lastChatId,
})

let saveTimer: ReturnType<typeof setTimeout> | null = null
let fileReady = false

/** 写 settings.json：合并 300ms 内的连续修改，避免频繁落盘 */
const scheduleSave = () => {
  if (!fileReady) {
    return
  }
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
  }
  saveTimer = setTimeout(() => {
    saveTimer = null
    void writeVersioned(rootPaths.settings, toFile(useSettings.getState())).catch(() => undefined)
  }, 300)
}

/** 启动时读取 settings.json；失败时保留 localStorage 镜像的值 */
export const initSettingsFile = async (): Promise<void> => {
  try {
    const file = await readVersioned<SettingsFile>(rootPaths.settings, 'settings')
    if (file) {
      useSettings.setState({
        themePreference: file.themePreference ?? 'system',
        fontSize: typeof file.fontSize === 'number' ? file.fontSize : 14,
        locale: file.locale === 'en-US' ? 'en-US' : 'zh-CN',
        autoMemoryGlobal: file.autoMemoryGlobal !== false,
        memorySharedAcrossChats: file.memorySharedAcrossChats !== false,
        lowMotion: file.lowMotion === true,
        thinking: file.thinking === true,
        search: file.search === true,
        siderCollapsed: file.siderCollapsed === true,
        ttsVoice: file.ttsVoice === 'tide' ? 'tide' : 'stella',
        location: normalizeLocation(file.location),
        lastChatId: typeof file.lastChatId === 'string' ? file.lastChatId : null,
      })
      fileReady = true
      return
    }
    fileReady = true
    await writeVersioned(rootPaths.settings, toFile(useSettings.getState()))
  } catch {
    fileReady = true
  }
  // 首屏镜像可能在文件读取前就被写过；以文件为准后重新同步一次 localStorage
  syncMirror()
}

/** 供设置页直接读取原始 settings.json 文本（存储位置详情页展示用） */
export const readSettingsFileText = (): Promise<string | null> => readVfsText(rootPaths.settings)

const syncMirror = () => {
  const state = useSettings.getState()
  write(KEYS.locale, state.locale)
  write(KEYS.themePreference, state.themePreference)
  write(KEYS.ttsVoice, state.ttsVoice)
  write(KEYS.thinking, String(state.thinking))
  write(KEYS.search, String(state.search))
  write(KEYS.siderCollapsed, String(state.siderCollapsed))
  write(KEYS.fontSize, String(state.fontSize))
  write(KEYS.autoMemoryGlobal, String(state.autoMemoryGlobal))
  write(KEYS.memorySharedAcrossChats, String(state.memorySharedAcrossChats))
  write(KEYS.lowMotion, String(state.lowMotion))
  write(KEYS.location, state.location ? JSON.stringify(state.location) : null)
}

const update = (patch: Partial<Settings>, options: { persist?: boolean } = {}) => {
  useSettings.setState(patch)
  if (options.persist !== false) {
    syncMirror()
    scheduleSave()
  }
}

export const setLocale = (locale: Locale) => update({ locale })

export const setLocation = (value: UserLocation | null) => update({ location: normalizeLocation(value) })

export const setThemePreference = (themePreference: ThemePreference) => update({ themePreference })

export const setTtsVoice = (ttsVoice: TtsVoice) => update({ ttsVoice })

/** API Key 只在内存中保存；持久化走 keyVault（AES-GCM 密文），不写 localStorage（规格 §17） */
export const setApiKey = (apiKey: string | null) => useSettings.setState({ apiKey })

export const setThinking = (thinking: boolean) => update({ thinking })

export const setSearch = (search: boolean) => update({ search })

export const setSiderCollapsed = (siderCollapsed: boolean) => update({ siderCollapsed })

export const setFontSize = (fontSize: number) =>
  update({ fontSize: Math.min(24, Math.max(14, Math.round(fontSize))) })

export const setAutoMemoryGlobal = (autoMemoryGlobal: boolean) => update({ autoMemoryGlobal })

/** 会话记忆互通开关：false = 每个会话独立记忆 */
export const setMemorySharedAcrossChats = (memorySharedAcrossChats: boolean) =>
  update({ memorySharedAcrossChats })

export const setLowMotion = (lowMotion: boolean) => update({ lowMotion })

export const setSkipMemoryThisRound = (skipMemoryThisRound: boolean) =>
  useSettings.setState({ skipMemoryThisRound })

/** 用户手动改卡后调用，正在进行的提取会丢弃结果 */
export const bumpMemoryRevision = () =>
  useSettings.setState((state) => ({ memoryRevision: state.memoryRevision + 1 }))

/** 记录上次退出的会话（规格 §11.1）；切换频繁但写入很小，同步落 settings.json */
export const setLastChatId = (lastChatId: string | null) => {
  update({ lastChatId })
}
