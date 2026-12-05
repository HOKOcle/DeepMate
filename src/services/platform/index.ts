/**
 * 平台能力桥（规格 §18）：Web 用浏览器原生能力，Android 走 Capacitor 原生插件。
 *
 * 原生侧插件名：Remember2Platform（android/app/src/main/java/com/deepmate/app/Remember2Plugin.java）。
 * 未注入原生桥时全部退化为浏览器实现，Web 层功能不受影响。
 *
 * 原生方法名清单见 NATIVE_METHODS；新增/改名必须同步 android 侧插件与 README。
 */

type NativeBridge = {
  isNativePlatform?: () => boolean
  plugin?: unknown
}

type CapacitorGlobal = {
  isNativePlatform?: () => boolean
  Plugins?: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>
}

const capacitor = (): CapacitorGlobal | undefined =>
  (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor

export const isNative = (): boolean => capacitor()?.isNativePlatform?.() === true

/** 原生插件当前实现的方法（与 android/README.md 的插件方法表保持一致） */
export const NATIVE_METHODS = [
  'requestNotificationPermission',
  'showNotification',
  'clearNotifications',
  'setExactAlarm',
  'cancelExactAlarm',
  'requestExactAlarmPermission',
  'openBatterySettings',
  'saveFile',
  'openStorageFolder',
  'storageLocation',
  'requestMicPermission',
  'pickCamera',
  'pickGallery',
  'pickDocument',
  'encryptKey',
  'decryptKey',
  'hasDeviceCredential',
  'authenticateDeviceCredential',
  'openSecuritySettings',
  'saveApiKeyUnencrypted',
  'loadApiKeyUnencrypted',
  'clearApiKeyUnencrypted',
  'setSystemBarsTheme',
  'vfsList',
  'vfsRead',
  'vfsWrite',
  'vfsDelete',
  'vfsStat',
  'migrateLegacyStorage',
  'consumePendingChatId',
  'getPlatformInfo',
] as const

export type NativeMethod = (typeof NATIVE_METHODS)[number]

/** 原生桥是否已注入（WebView 里 Capacitor 会把插件挂到 window.Capacitor.Plugins） */
export const hasNativeBridge = (): boolean =>
  capacitor()?.Plugins?.Remember2Platform !== undefined

/** 探测某个原生方法是否可用；Web 或旧版本 APK 缺方法时返回 false，调用方据此降级 */
export const hasNativeMethod = (method: string): boolean =>
  typeof capacitor()?.Plugins?.Remember2Platform?.[method] === 'function'

/** 当前插件缺失的方法（用于设置页「能力自检」与日志排查） */
export const missingNativeMethods = (): string[] =>
  isNative() ? NATIVE_METHODS.filter((method) => !hasNativeMethod(method)) : [...NATIVE_METHODS]

const callNative = async <T>(method: string, args: Record<string, unknown>): Promise<T | null> => {
  const plugin = capacitor()?.Plugins?.Remember2Platform
  const fn = plugin?.[method]
  if (!fn) {
    return null
  }
  return (await fn(args)) as T
}

/* ---------------- 通知 ---------------- */

export const canNotify = (): boolean =>
  isNative() || (typeof Notification !== 'undefined' && Notification.permission === 'granted')

export const requestNotifyPermission = async (): Promise<boolean> => {
  if (isNative()) {
    return (await callNative<{ granted: boolean }>('requestNotificationPermission', {}))?.granted ?? false
  }
  if (typeof Notification === 'undefined') {
    return false
  }
  if (Notification.permission === 'granted') {
    return true
  }
  return (await Notification.requestPermission()) === 'granted'
}

/** 通知正文即角色说的那句话，不写「你有新消息」（规格 §10.5） */
export const showNotification = async (input: {
  title: string
  body: string
  chatId: string
  roleId: string
}): Promise<void> => {
  if (isNative()) {
    try {
      await callNative('showNotification', input)
    } catch {
      // 权限被拒 / 正文为空时原生会 reject；通知失败不应打断聊天主流程
    }
    return
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return
  }
  // `renotify` 在部分 DOM 类型定义里缺失，但浏览器支持：显式扩宽类型
  const options: NotificationOptions & { renotify?: boolean } = {
    body: input.body,
    tag: 'remember2-proactive',
    // 单条存在，新的覆盖旧的
    renotify: true,
  }
  const notification = new Notification(input.title, options)
  notification.onclick = () => {
    window.focus()
    window.dispatchEvent(new CustomEvent('remember2:open-chat', { detail: input.chatId }))
    notification.close()
  }
}

export const clearNotifications = async (): Promise<void> => {
  if (isNative()) {
    try {
      await callNative('clearNotifications', {})
    } catch {
      // 清除失败不影响主流程
    }
  }
}

/** 点击通知进入会话：监听原生事件，并补取启动时携带的 chatId（事件可能早于监听注册） */
export const openChatFromNotification = (listener: (chatId: string) => void): (() => void) => {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail === 'string' && detail.length > 0) {
      listener(detail)
    }
  }
  window.addEventListener('remember2:open-chat', handler)
  if (isNative()) {
    void callNative<{ chatId?: string }>('consumePendingChatId', {})
      .then((result) => {
        if (result?.chatId) {
          listener(result.chatId)
        }
      })
      .catch(() => {})
  }
  return () => window.removeEventListener('remember2:open-chat', handler)
}

/* ---------------- 精确闹钟（规格 §10.4） ---------------- */

export const setExactAlarm = async (at: number, payload: Record<string, string>): Promise<void> => {
  if (!isNative()) {
    // Web 端没有系统闹钟：打开 App 时由 services/proactive 的兜底补发处理
    return
  }
  try {
    await callNative('setExactAlarm', { at, ...payload })
  } catch {
    // 参数错误 / 系统限制：不影响页面
  }
}

export const cancelExactAlarm = async (): Promise<void> => {
  if (isNative()) {
    try {
      await callNative('cancelExactAlarm', {})
    } catch {
      // 忽略
    }
  }
}

/** Android 12+ 是否有精确闹钟权限（Web 端恒为 false） */
export const canScheduleExactAlarms = async (): Promise<boolean> => {
  if (!isNative()) {
    return false
  }
  const info = await callNative<{ exactAlarmAllowed?: boolean }>('getPlatformInfo', {})
  return info?.exactAlarmAllowed === true
}

/** 打开系统「精确闹钟」授权页；返回是否成功拉起 */
export const requestExactAlarmPermission = async (): Promise<boolean> => {
  const result = await callNative<{ opened?: boolean }>('requestExactAlarmPermission', {})
  return result?.opened === true
}

/** 打开系统设置页：电池优化白名单、自启动、精确闹钟权限（规格 §10.4） */
export const openBatterySettings = async (): Promise<void> => {
  await callNative('openBatterySettings', {})
}

/* ---------------- 文件与系统界面 ---------------- */

/** 保存导出包：Android 用 ACTION_CREATE_DOCUMENT，Web 用下载 */
export const saveFile = async (fileName: string, blob: Blob): Promise<string | null> => {
  if (isNative()) {
    try {
      const base64 = await blobToBase64(blob)
      const result = await callNative<{ path: string }>('saveFile', {
        fileName,
        base64,
        mimeType: blob.type || 'application/zip',
      })
      return result?.path ?? null
    } catch {
      // 用户取消 / 写入失败：返回 null，界面提示导出未完成
      return null
    }
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
  return fileName
}

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('read blob failed'))
    reader.readAsDataURL(blob)
  })

/** 「打开文件夹」：跳到系统文件管理对应目录 */
export const openStorageFolder = async (kind: string): Promise<boolean> => {
  const result = await callNative<{ opened?: boolean }>('openStorageFolder', { kind })
  return result?.opened === true
}

/** 存储位置展示：原生给真实路径，Web 给 OPFS 说明 */
export const storageLocation = async (): Promise<string> => {
  const native = await callNative<{ path: string }>('storageLocation', {})
  if (native?.path) {
    return native.path
  }
  return `${location.origin} · OPFS 根目录`
}

/** 录音权限：切后台停止，回前台重新申请（规格 §18.2） */
export const requestMicPermission = async (): Promise<boolean> => {
  if (!isNative()) {
    return true
  }
  return (await callNative<{ granted: boolean }>('requestMicPermission', {}))?.granted ?? true
}

/* ---------------- 相机 / 相册 / 文件 ---------------- */

export type ImageSource = 'camera' | 'gallery'

/** 相机 / 相册统一入口：原生拉起系统界面，Web 用 <input type=file> 降级 */
export const pickImage = async (source: ImageSource): Promise<File | null> =>
  source === 'camera' ? pickCamera() : pickGallery()

export const pickCamera = async (): Promise<File | null> =>
  isNative()
    ? pickNative('pickCamera')
    : pickBrowserFile({ accept: 'image/*', capture: 'environment' })

export const pickGallery = async (): Promise<File | null> =>
  isNative() ? pickNative('pickGallery') : pickBrowserFile({ accept: 'image/*' })

export const pickDocument = async (): Promise<File | null> =>
  isNative() ? pickNative('pickDocument') : pickBrowserFile({ accept: '' })

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
}

const hasExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1
}

const pickNative = async (method: string): Promise<File | null> => {
  try {
    const result = await callNative<{
      base64: string
      name: string
      mimeType: string
    }>(method, {})
    if (!result?.base64) {
      return null
    }
    const bytes = Uint8Array.from(atob(result.base64), (char) => char.charCodeAt(0))
    // 有些系统/ROM 返回的文件名没有扩展名（如相册的 image、相机的 capture）：
    // 补上按 MIME 推断的扩展名，否则上传白名单与图片预览都会把它当未知文件。
    const name = hasExtension(result.name)
      ? result.name
      : `${result.name || 'file'}.${EXT_BY_MIME[result.mimeType] ?? 'bin'}`
    return new File([bytes], name, { type: result.mimeType })
  } catch {
    // 权限拒绝 / 超过 32MB / 用户取消：统一返回 null，由界面提示
    return null
  }
}

const pickBrowserFile = (options: {
  accept: string
  capture?: 'environment' | 'user'
}): Promise<File | null> =>
  new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = options.accept
    if (options.capture) {
      input.setAttribute('capture', options.capture)
    }
    input.style.display = 'none'
    let settled = false
    const finish = (file: File | null) => {
      if (settled) {
        return
      }
      settled = true
      input.remove()
      window.removeEventListener('focus', onWindowFocus)
      resolve(file)
    }
    // 部分浏览器取消选择不触发 cancel 事件：回到窗口后若没拿到文件，按取消处理
    const onWindowFocus = () => {
      window.setTimeout(() => {
        finish(input.files?.[0] ?? null)
      }, 800)
    }
    input.addEventListener('change', () => finish(input.files?.[0] ?? null))
    document.body.append(input)
    window.addEventListener('focus', onWindowFocus)
    input.click()
  })

/* ---------------- 系统身份验证（Android 进入 API 设置页的门禁，设计决策 2026-12-05） ----------------
 *
 * 背景：Android 不再设 App 内 PIN，只有进入「API 设置页」时才用系统锁屏身份验证
 * （锁屏密码 / 图案 / 指纹），聊天过程中不验证；Web 端保持 PIN + PBKDF2 不变。
 * 身份验证只做 UI 门禁，Keystore 密钥本身不绑定用户认证。
 */

/**
 * 设备是否已设锁屏（KeyguardManager.isDeviceSecure）。
 * Web / 桥缺失时恒为 true（Web 端不走身份验证路径，避免误伤现有 PIN 流程）。
 */
export const hasDeviceCredential = async (): Promise<boolean> => {
  if (!isNative()) {
    return true
  }
  const result = await callNative<{ secure?: boolean }>('hasDeviceCredential', {})
  // 旧 APK 没有该方法时 result 为 null：按「已设锁屏」处理，不把老版本用户锁在设置页外
  return result?.secure !== false
}

/**
 * 拉起系统身份验证：API 30+ 用 BiometricPrompt（DEVICE_CREDENTIAL 允许指纹 / 锁屏密码 / 图案），
 * API 26–29 用 KeyguardManager 锁屏确认页兜底。取消 / 失败返回 false，不抛异常。
 * 仅 Android 设置页使用；Web 恒为 true。
 */
export const authenticateDeviceCredential = async (): Promise<boolean> => {
  if (!isNative() || !hasNativeMethod('authenticateDeviceCredential')) {
    return true
  }
  try {
    const result = await callNative<{ authenticated?: boolean }>(
      'authenticateDeviceCredential',
      {}
    )
    return result?.authenticated === true
  } catch {
    return false
  }
}

/** 打开系统「安全 / 锁屏」设置页（设备未设锁屏时引导用户先设置）；返回是否成功拉起 */
export const openSecuritySettings = async (): Promise<boolean> => {
  if (!isNative() || !hasNativeMethod('openSecuritySettings')) {
    return false
  }
  try {
    const result = await callNative<{ opened?: boolean }>('openSecuritySettings', {})
    return result?.opened === true
  } catch {
    return false
  }
}

/**
 * 明文兜底保存 API Key：只在「设备未设锁屏且用户拒绝设置锁屏」时使用。
 * 原生侧是 SharedPreferences 明文存储，界面必须明确提示风险；返回是否保存成功。
 */
export const saveApiKeyUnencrypted = async (apiKey: string): Promise<boolean> => {
  if (!isNative() || !hasNativeMethod('saveApiKeyUnencrypted') || apiKey.length === 0) {
    return false
  }
  try {
    const result = await callNative<{ saved?: boolean }>('saveApiKeyUnencrypted', { apiKey })
    return result?.saved === true
  } catch {
    return false
  }
}

/** 读取明文兜底的 API Key（原生侧未加密）；没有保存过返回 null */
export const loadApiKeyUnencrypted = async (): Promise<string | null> => {
  if (!isNative() || !hasNativeMethod('loadApiKeyUnencrypted')) {
    return null
  }
  try {
    const result = await callNative<{ apiKey?: string }>('loadApiKeyUnencrypted', {})
    return result?.apiKey ? result.apiKey : null
  } catch {
    return null
  }
}

/** 用户设置好锁屏、切回 Keystore 加密存储后清掉明文副本（可选清理入口） */
export const clearApiKeyUnencrypted = async (): Promise<void> => {
  if (!isNative() || !hasNativeMethod('clearApiKeyUnencrypted')) {
    return
  }
  try {
    await callNative('clearApiKeyUnencrypted', {})
  } catch {
    // 清除失败只会残留明文副本；下次切回加密存储时再清一次即可
  }
}

/* ---------------- 返回键与生命周期 ---------------- */

/**
 * 返回键（规格 §18.2）：原生派发 remember2:back，Web 返回 true 表示已处理
 * （事件 preventDefault → 原生不再结束界面），false 则退到桌面。
 */
export const registerBackHandler = (handler: () => boolean): (() => void) => {
  const listener = (event: Event) => {
    const handled = handler()
    if (handled) {
      event.preventDefault()
    }
  }
  window.addEventListener('remember2:back', listener)
  return () => window.removeEventListener('remember2:back', listener)
}

/** 兼容 lead 骨架里的旧导出，语义与 registerBackHandler 相同 */
export const onBackPressed = (handler: () => boolean): (() => void) =>
  registerBackHandler(handler)

/** 前后台切换（原生事件）：录音需要在 pause 时停止，resume 后可重新申请麦克风 */
export const onAppStateChange = (listener: {
  onPause?: () => void
  onResume?: () => void
}): (() => void) => {
  const pause = () => listener.onPause?.()
  const resume = () => listener.onResume?.()
  window.addEventListener('remember2:app-pause', pause)
  window.addEventListener('remember2:app-resume', resume)
  return () => {
    window.removeEventListener('remember2:app-pause', pause)
    window.removeEventListener('remember2:app-resume', resume)
  }
}

/** 闹钟到点且 App 在前台时的事件（原生把闹钟 spec JSON 作为 detail） */
export const onProactiveAlarm = (
  listener: (spec: Record<string, unknown>) => void
): (() => void) => {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail !== 'string' || detail.length === 0) {
      return
    }
    try {
      const parsed: unknown = JSON.parse(detail)
      if (parsed && typeof parsed === 'object') {
        listener(parsed as Record<string, unknown>)
      }
    } catch {
      // 非 JSON 的 detail 直接忽略
    }
  }
  window.addEventListener('remember2:alarm', handler)
  return () => window.removeEventListener('remember2:alarm', handler)
}

/* ---------------- 诊断与杂项 ---------------- */

/** 原生侧诊断信息（SDK / WebView 版本、Keystore、通知、精确闹钟状态），Web 返回 null */
export const nativePlatformInfo = async (): Promise<Record<string, unknown> | null> =>
  callNative<Record<string, unknown>>('getPlatformInfo', {})

/**
 * 系统栏跟随主题（状态栏/导航栏背景透明，图标明暗跟随深浅色）：
 * 内容避让系统栏由 Web 层 safe-area 负责，这里只改系统栏图标颜色。
 */
export const setSystemBarsTheme = async (dark: boolean): Promise<void> => {
  if (!isNative() || !hasNativeMethod('setSystemBarsTheme')) {
    return
  }
  try {
    await callNative('setSystemBarsTheme', { dark })
  } catch {
    // 老 APK 没有该方法：保持系统默认，不影响使用
  }
}

/** 原生能力不可用时给设置页的说明 */
export const platformSummary = (): string => {
  if (!isNative()) {
    return 'Web（浏览器）'
  }
  return hasNativeBridge() ? 'Android（Capacitor）' : 'Android（原生桥未注入）'
}

export const vibrate = (duration = 10): void => {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    navigator.vibrate(duration)
  }
}

export type { NativeBridge }
