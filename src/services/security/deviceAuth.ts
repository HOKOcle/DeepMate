/**
 * Android 系统身份验证的统一入口（设计决策：手机端不设 App 内 PIN，改用系统锁屏验证）。
 *
 * 只有「进入 API 设置页」时才调用 `authenticateDeviceCredential`：
 * 原生侧用 BiometricPrompt（DEVICE_CREDENTIAL，允许锁屏密码/图案/指纹），
 * 通过后才允许查看/修改 API Key。聊天过程不验证。
 *
 * 实现统一放在 `services/platform/index.ts`（原生桥），这里只做一层语义化转发，
 * 避免两处各自直连 Capacitor 插件造成漂移。Web 端不会走到这些函数（Web 保持 PIN + PBKDF2）。
 */
import {
  authenticateDeviceCredential as platformAuthenticate,
  clearApiKeyUnencrypted as platformClearUnencrypted,
  hasDeviceCredential as platformHasDeviceCredential,
  isNative,
  loadApiKeyUnencrypted as platformLoadUnencrypted,
  openSecuritySettings as platformOpenSecuritySettings,
  saveApiKeyUnencrypted as platformSaveUnencrypted,
} from '../platform/index.js'

/** 是否是 Android 原生容器（Web 永远 false） */
export const usesDeviceCredential = (): boolean => isNative()

/** 设备是否设置了锁屏（未设置时无法用系统身份验证） */
export const hasDeviceCredential = (): Promise<boolean> => platformHasDeviceCredential()

/** 拉起系统身份验证（锁屏密码/图案/指纹）；取消或失败返回 false，不抛异常 */
export const authenticateDeviceCredential = (): Promise<boolean> => platformAuthenticate()

/** 打开系统「设置锁屏」入口 */
export const openSecuritySettings = async (): Promise<void> => {
  await platformOpenSecuritySettings()
}

/** 设备没有锁屏、用户拒绝设置时的兜底：不加密保存 API Key（明确风险提示后由用户确认） */
export const saveApiKeyUnencrypted = (apiKey: string): Promise<boolean> =>
  platformSaveUnencrypted(apiKey)

export const loadApiKeyUnencrypted = (): Promise<string | null> => platformLoadUnencrypted()

/** 改回加密存储 / 清除 Key 时清掉明文副本 */
export const clearApiKeyUnencrypted = (): Promise<void> => platformClearUnencrypted()
