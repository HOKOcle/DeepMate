/** Android 与系统能力 文案（键名以 pf 开头，避免与上游 / 其它域的键冲突）。中英各一份，缺英文时自动回落中文。 */

export const platformZh = {
  /* 平台概览 */
  pfPlatformAndroid: 'Android（Capacitor）',
  pfPlatformAndroidBridgeMissing: 'Android（原生桥未注入）',
  pfPlatformWeb: 'Web（浏览器）',
  pfNativeOnly: '仅 Android 应用内可用',
  pfNotSupported: '当前平台不支持此能力',
  pfOpenSystemSettings: '打开系统设置',

  /* 通知 */
  pfNotificationSection: '通知',
  pfNotificationRequest: '允许通知',
  pfNotificationRequestDesc: '主动开口时用系统通知提醒；正文就是角色说的那句话',
  pfNotificationDenied: '通知权限被拒绝，可在系统设置里手动开启',
  pfNotificationDisabled: '系统通知已关闭',
  pfNotificationTitle: '主动消息',
  pfNotificationClearFailed: '清除通知失败',

  /* 精确闹钟 / 后台 */
  pfAlarmSection: '后台与提醒',
  pfExactAlarmAllowed: '精确闹钟已允许',
  pfExactAlarmDenied: '未允许精确闹钟，提醒可能被系统推迟',
  pfExactAlarmRequest: '允许精确闹钟',
  pfExactAlarmRequestDesc: '用于在约定时间主动开口，不使用前台服务常驻',
  pfBatteryWhitelist: '电池优化白名单',
  pfBatteryWhitelistDesc: '把 DeepMate 加入白名单，减少后台提醒被系统打断',
  pfAutoStart: '自启动权限',
  pfAutoStartDesc: '部分手机需要手动在系统设置里允许自启动',
  pfBackgroundHint: '提醒成功率不保证：打开 App 时会补发一条作为兜底',

  /* 文件与拍照 */
  pfFileSection: '文件与照片',
  pfTakePhoto: '拍照',
  pfPickPhoto: '从相册选择',
  pfPickFile: '选择文件',
  pfCameraPermissionDenied: '相机权限被拒绝，请在系统设置里开启',
  pfGalleryUnavailable: '系统没有可用的相册应用',
  pfDocumentUnavailable: '系统没有可用的文件选择器',
  pfFileTooLarge: '文件超过 32MB，无法通过应用内选择',
  pfSaveCancelled: '已取消保存',
  pfSavePathLabel: '保存位置',
  pfOpenFolder: '打开文件夹',
  pfOpenFolderFailed: '系统文件管理器无法打开该目录',
  pfStorageLocation: '存储位置',
  pfStorageLocationDesc: 'DeepMate 的导出文件保存在应用外部私有目录（文件管理器可见）',
  pfStorageOpfsNote: 'Web 数据存于 WebView 的 OPFS，Android 侧只展示应用可见根目录',

  /* 录音 */
  pfMicPermissionDenied: '麦克风权限被拒绝，语音输入不可用',
  pfMicPermissionRequest: '允许麦克风',
  pfMicBackgroundStopped: '已切到后台，录音已停止',

  /* 安全 */
  pfKeystoreSection: '安全',
  pfKeystoreAvailable: '密钥由 Android Keystore 保护',
  pfKeystoreUnavailable: 'Android Keystore 不可用，已回退 Web 加密',
  pfKeystoreInvalidated: '系统密钥已失效（可能换过签名），请重新填写 API Key',
  pfKeyReentryRequired: '需要重新填写 API Key',

  /* 诊断 */
  pfDiagnostics: '能力自检',
  pfCopyDiagnostics: '复制诊断信息',
  pfCopied: '已复制',
  pfWebViewVersion: 'WebView 版本',
  pfAndroidSdk: 'Android SDK',
  pfMissingMethods: '缺失的原生方法',
} as const

export const platformEn = {
  pfPlatformAndroid: 'Android (Capacitor)',
  pfPlatformAndroidBridgeMissing: 'Android (native bridge missing)',
  pfPlatformWeb: 'Web (browser)',
  pfNativeOnly: 'Available only in the Android app',
  pfNotSupported: 'This capability is not supported on this platform',
  pfOpenSystemSettings: 'Open system settings',

  pfNotificationSection: 'Notifications',
  pfNotificationRequest: 'Allow notifications',
  pfNotificationRequestDesc: 'Proactive messages use a system notification; the text is exactly what the character says',
  pfNotificationDenied: 'Notification permission denied; enable it in system settings',
  pfNotificationDisabled: 'System notifications are turned off',
  pfNotificationTitle: 'Proactive message',
  pfNotificationClearFailed: 'Failed to clear notifications',

  pfAlarmSection: 'Background & reminders',
  pfExactAlarmAllowed: 'Exact alarms allowed',
  pfExactAlarmDenied: 'Exact alarms not allowed; reminders may be delayed',
  pfExactAlarmRequest: 'Allow exact alarms',
  pfExactAlarmRequestDesc: 'Used to speak up at the agreed time without a foreground service',
  pfBatteryWhitelist: 'Battery optimization whitelist',
  pfBatteryWhitelistDesc: 'Whitelist DeepMate so reminders are less likely to be interrupted',
  pfAutoStart: 'Auto-start permission',
  pfAutoStartDesc: 'Some devices require enabling auto-start in system settings',
  pfBackgroundHint: 'Reminders are best-effort: one message is posted when you next open the app',

  pfFileSection: 'Files & photos',
  pfTakePhoto: 'Take photo',
  pfPickPhoto: 'Choose from gallery',
  pfPickFile: 'Choose file',
  pfCameraPermissionDenied: 'Camera permission denied; enable it in system settings',
  pfGalleryUnavailable: 'No gallery app available',
  pfDocumentUnavailable: 'No file picker available',
  pfFileTooLarge: 'File exceeds 32MB and cannot be picked in-app',
  pfSaveCancelled: 'Save cancelled',
  pfSavePathLabel: 'Saved to',
  pfOpenFolder: 'Open folder',
  pfOpenFolderFailed: 'The system file manager cannot open this folder',
  pfStorageLocation: 'Storage location',
  pfStorageLocationDesc: 'DeepMate exports live in the app external files directory (visible in file managers)',
  pfStorageOpfsNote: 'Web data lives in the WebView OPFS; Android only exposes the app-visible root',

  pfMicPermissionDenied: 'Microphone permission denied; voice input unavailable',
  pfMicPermissionRequest: 'Allow microphone',
  pfMicBackgroundStopped: 'App moved to background; recording stopped',

  pfKeystoreSection: 'Security',
  pfKeystoreAvailable: 'Key is protected by Android Keystore',
  pfKeystoreUnavailable: 'Android Keystore unavailable; falling back to web encryption',
  pfKeystoreInvalidated: 'System key invalidated (signing key may have changed); please re-enter the API key',
  pfKeyReentryRequired: 'Please re-enter the API key',

  pfDiagnostics: 'Capability check',
  pfCopyDiagnostics: 'Copy diagnostics',
  pfCopied: 'Copied',
  pfWebViewVersion: 'WebView version',
  pfAndroidSdk: 'Android SDK',
  pfMissingMethods: 'Missing native methods',
} as const
