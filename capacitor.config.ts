import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Capacitor 9 容器配置（规格 §18.1）。
 *
 * - 本地加载 `dist`（`webDir`），不使用远程 URL：不设 `server.url`。
 * - `server.androidScheme: 'https'`：WebView 内以 https 源加载，OPFS / WebCrypto /
 *   Notification API 等安全上下文能力才可用；Android 端资源由 Capacitor 本地服务提供。
 * - `webContentsDebuggingEnabled` 打开：便于 `chrome://inspect` 与 `adb logcat` 排查白屏。
 * - `allowMixedContent` 保持关闭（规格要求）。
 * - 不配置 `plugins`：原生能力由本工程内注册的 Remember2Platform 插件提供，
 *   没有需要 Configuration 的 npm 插件。
 */
const config: CapacitorConfig = {
  appId: 'com.deepmate.app',
  appName: 'DeepMate',
  webDir: 'dist',
  // 生产下只保留错误日志，避免把调试输出带进发布包
  loggingBehavior: 'debug',
  server: {
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: true,
  },
}

// eslint-disable-next-line import/no-default-export
export default config
