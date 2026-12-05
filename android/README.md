# DeepMate · Android 容器（Capacitor 9）

> 桌面显示名 **DeepMate**，applicationId / namespace **`com.deepmate.app`**。
> 本目录由 `npx cap add android` 的 Capacitor 9.0.0 官方模板生成后按规格 §18 定制。
> Web 层（React + TS + rspack）构建产物在 `dist/`，由 `npx cap sync android` 复制进
> `android/app/src/main/assets/public`，**不使用远程 URL**。

## 1. 目录结构

```
android/
├─ build.gradle                     # AGP 9.4.1（Capacitor 9 模板默认值）
├─ settings.gradle                  # include ':app' + apply capacitor.settings.gradle（cap sync 生成）
├─ variables.gradle                 # compileSdk 37 / targetSdk 37 / minSdk 26（Capacitor 9 模板默认值）
├─ gradle.properties
├─ gradle/wrapper/                  # Gradle 9.8.2 wrapper（jar 已随模板提供）
├─ gradlew / gradlew.bat
├─ capacitor.settings.gradle        # cap sync 生成：:capacitor-android → node_modules
├─ app/
│  ├─ build.gradle                  # applicationId com.deepmate.app；Java 21；release 开启 R8
│  ├─ capacitor.build.gradle        # cap sync 生成：compileOptions + 插件依赖
│  ├─ proguard-rules.pro            # 保留 com.deepmate.app.** 与 Capacitor 插件反射入口
│  └─ src/main/
│     ├─ AndroidManifest.xml        # 权限 / FileProvider / AlarmReceiver / BootReceiver
│     ├─ assets/                    # cap sync 生成的 capacitor.config.json、plugins.json、public/
│     ├─ java/com/deepmate/app/
│     │  ├─ MainActivity.java       # 边到边、返回键、通知进会话、WebView 销毁
│     │  ├─ Remember2Plugin.java    # 原生能力插件（插件名 Remember2Platform）
│     │  ├─ Remember2WebChromeClient.java # 麦克风放行 / onShowFileChooser
│     │  ├─ AlarmScheduler.java     # setExactAndAllowWhileIdle + spec 持久化
│     │  ├─ AlarmReceiver.java      # 到点判断，通知或前台事件
│     │  ├─ BootReceiver.java       # 开机 / 升级后重排闹钟
│     │  ├─ KeystoreHelper.java     # Android Keystore AES/GCM（别名 remember2-api-key）
│     │  └─ NotificationHelper.java # 单条覆盖、点击进会话
│     └─ res/                       # 主题、占位色、启动图、FileProvider 路径、通知小图标
└─ README.md
```

占位资源（后续换品牌时只改这些，不要改 Java）：

- `app/src/main/res/values/colors.xml`、`values-night/colors.xml`：原生主题色占位；
- `app/src/main/res/values/bools.xml`、`values-night/bools.xml`：系统栏图标明暗；
- `app/src/main/res/drawable/ic_stat_deepmate.xml`：通知栏小图标（纯白剪影）；
- `app/src/main/res/mipmap-*/ic_launcher.png`：launcher 图标，5 档方形 PNG
  （mdpi 48 / hdpi 72 / xhdpi 96 / xxhdpi 144 / xxxhdpi 192 px），已替换为用户品牌图标；
  `ic_launcher_round.png` 为同内容方形副本。**不使用自适应图标**：`mipmap-anydpi-v26/`、
  `drawable/ic_launcher_background.xml`、`drawable-v24/ic_launcher_foreground.xml` 已删除，
  Manifest 的 `android:icon` / `android:roundIcon` 都只引用 `@mipmap/ic_launcher`；
  `values/ic_launcher_background.xml` 仅保留品牌底色 `#203EFC`，不参与图标渲染。

## 2. 环境与同步/构建步骤

工程已在本机实际完成一次完整构建（2026-12-05）：`pnpm build` → `cap sync android` →
Gradle 9.8.2 `assembleDebug` 全部成功，产物
`android/app/build/outputs/apk/debug/app-debug.apk`（约 6.8MB）。
本机原本没有 Android SDK，是在**仓库外**临时准备了 SDK（见 §2.3）后才验证的。

> 注意：`package.json` 里 `@capacitor/core`、`@capacitor/android`、`@capacitor/cli` 固定 `9.0.0`。
> 三者必须同版本；升级要一起升并重跑 `npx cap sync android`。

### 2.1 安装依赖 + 构建 Web 产物

```powershell
$NODE = "C:\Users\<用户名>\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
$PNPM = "C:\Users\<用户名>\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs"
& $NODE $PNPM install --node-linker=hoisted
& $NODE $PNPM build          # 产出 dist/（必须先有 dist，cap sync 才不报 Could not find the web assets directory）
```

### 2.2 同步到 Android

```powershell
cd D:\Software\AI\DeepSeekHarness\workspace\Remember2
& $NODE $PNPM exec cap sync android
# 等价写法：& $NODE node_modules\@capacitor\cli\bin\capacitor sync android
```

`cap sync android` = `cap update android` + `cap copy android`，会重新生成：

- `android/capacitor.settings.gradle`
- `android/app/capacitor.build.gradle`
- `android/app/src/main/assets/capacitor.config.json`、`capacitor.plugins.json`
- `android/app/src/main/assets/public/**`（`dist` 的拷贝）

`cap sync` 只覆盖上面这些生成文件与 web assets，**不会**重新生成或覆盖
`app/src/main/res/**`（含 `mipmap-*` launcher 图标）与 `AndroidManifest.xml`，
所以替换过的图标不会被同步回退。

**不要**在已有 `android/` 时执行 `npx cap add android`（会要求先删除整个工程）。
本目录已经是 `cap add` 的产物，只需要 `sync`。

### 2.3 构建 APK（已在本机验证）

本机实测环境（2026-12-05）：

- JDK 25（`C:\Program Files\Microsoft\jdk-25.0.4.7-hotspot`）。Gradle 9.8.2 支持 JDK 25，
  `assembleDebug` 实际通过；javac 仅提示 `DeviceAuthHelper` 使用已过时 API
  （`KeyguardManager.createConfirmDeviceCredentialIntent`，API 26–29 兜底路径需要它）；
- Android SDK 放在**仓库外**：`D:\Software\AI\DeepSeekHarness\workspace\_android_sdk`
  （`platforms/android-37.0`、`build-tools/36.0.0` + `37.0.0`、`platform-tools`、`licenses`）；
- `android/local.properties`（已被 `.gitignore` 忽略）：

  ```properties
  sdk.dir=D\:\\Software\\AI\\DeepSeekHarness\\workspace\\_android_sdk
  ```

- 构建时需把 Gradle / Android 工具的用户目录指到可写位置（本机 DSH 沙箱不允许写
  `C:\Users\<你>\.gradle`、`C:\Users\<你>\.android`），否则 Gradle 报
  `Could not initialize native services` / SDK 缓存写失败；
- Gradle 发行版从 `https://mirrors.huaweicloud.com/gradle/` 获取：官方
  `services.gradle.org` 会 302 到 `github.com`，本机不可达；仓库里的 `gradlew` 默认走官方地址，
  所以本机验证时直接用解压后的 `gradle.bat`，没有改 `gradle-wrapper.properties`。

实测命令（PowerShell）：

```powershell
$ws = "D:\Software\AI\DeepSeekHarness\workspace"
$sdk = "$ws\_android_sdk"
$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-25.0.4.7-hotspot"
$env:GRADLE_USER_HOME = "$ws\_gradle_home"
$env:TEMP = "$ws\_tmp"; $env:TMP = "$ws\_tmp"
$env:ANDROID_USER_HOME = "$ws\_android_user_home"
& "$sdk\_tools\gradle-9.8.2\bin\gradle.bat" --project-dir "$ws\Remember2\android" assembleDebug --no-daemon --no-watch-fs --console=plain
```

结果：`BUILD SUCCESSFUL`。

- 产物：`android/app/build/outputs/apk/debug/app-debug.apk`
  （7,152,732 字节 ≈ 6.8MB，debug 签名，`package=com.deepmate.app`，
  compileSdk 37 / targetSdk 37 / minSdk 26）；
- APK 内已包含新加的 `androidx.biometric` 与 `DeviceAuthHelper` / `UnencryptedApiKeyStore`；
- 安装：`adb install -r app-debug.apk`。

> 首次构建时 AGP 会从 `dl.google.com` 自动补装 `platforms;android-37.0`（约 65MB），
> 并从 Google Maven 下载 `androidx.biometric:biometric:1.1.0` 等依赖。
> AGP 9.4.1 默认要求 `build-tools 36.0.0`（不是 37.0.0），临时 SDK 里两份都装了。
> 正式构建建议直接用 Android Studio 的 SDK Manager 安装对应组件。

`webContentsDebuggingEnabled` 在 `capacitor.config.ts` 中固定开启，debug 包可用
`chrome://inspect` 连接 WebView 排查白屏。

### 2.4 release keystore 签名（debug 与 release 共用）

签名凭据放在 **本地** `android/keystore.properties`（已被 `android/.gitignore` 忽略，
不提交仓库），字段：

```properties
storeFile=<release.keystore 的绝对路径，用正斜杠或双反斜杠>
storePassword=<store password>
keyAlias=<key alias>
keyPassword=<key password>
```

`app/build.gradle` 以 UTF-8 读取该文件（中文路径也不会乱码），`signingConfigs.release`
从 properties 取 `storeFile` / `storePassword` / `keyAlias` / `keyPassword`；
`buildTypes.debug` 与 `buildTypes.release` **都**绑定 `signingConfigs.release`——
`assembleDebug` 与 `assembleRelease` 用同一证书，避免设备上覆盖安装时
`INSTALL_FAILED_UPDATE_INCOMPATIBLE`。`keystore.properties` 缺失时配置阶段告警：
debug 回退 AGP 默认 debug 签名，release 产出未签名 APK。

构建后验证证书：

```powershell
& "$sdk\build-tools\37.0.0\apksigner.bat" verify --print-certs `
  "$ws\Remember2\android\app\build\outputs\apk\debug\app-debug.apk"
```

## 3. 白屏排查清单（规格 §18.4）

按顺序排查，前一项不解决不进下一项：

1. **是否执行了 `npx cap sync android`**
   - `android/app/src/main/assets/public/index.html` 是否存在？
   - `android/app/src/main/assets/capacitor.config.json` 的 `server.androidScheme` 是否为 `https`？
2. **看 logcat**
   ```powershell
   adb logcat | Select-String -Pattern "chromium|console|DeepMate|Capacitor"
   # Git Bash / WSL: adb logcat | grep -i "chromium\|console"
   ```
   - `net::ERR_FILE_NOT_FOUND` / 404：`publicPath` 与资源相对路径问题；
   - `Refused to connect to ... because it violates CSP`：见第 5 条；
   - `net::ERR_CLEARTEXT_NOT_PERMITTED`：不应出现（androidScheme 已是 https，且未开 mixed content）。
3. **是否存在绝对路径 `/xxx`**
   - 资源必须由 rspack 的 `publicPath: 'auto'` 相对推导，不能出现以 `/` 开头的静态资源引用。
4. **history 路由是否需改 hash**
   - 本项目用状态页栈（`useUiStore`），**没有前端路由**，此项无需改动；
   - 若以后引入路由，必须使用 hash 模式（`file://` / 本地服务下 history 模式会白屏）。
5. **CSP 的 `connect-src` 是否包含 `https://api.deepseek.com`**
   - 建议的 `meta` CSP（由 lead 在 `src/index.html` 应用，见交付报告）：
     `connect-src 'self' https://api.deepseek.com; img-src 'self' data: blob:; media-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:`
6. **构建 target 是否兼容目标 WebView**
   - `rspack.config.ts` 的 targets 为 `chrome >= 105` / `safari >= 16` 等；
   - Android 7–9 老设备 WebView 版本可能低于 105，表现为语法错误白屏；
   - 兜底：`android.minWebViewVersion`（`capacitor.config.ts`）可设置最低版本，不满足时 Capacitor 会报错而不是白屏。
7. **其它**
   - 首屏崩溃可查 `adb logcat -s AndroidRuntime`；
   - 确认 `dist/index.html` 存在且 `#root` 被填充；
   - 通知/闹钟/相机权限问题不会导致白屏，但会在 logcat 打 `DeepMatePlatform` / `DeepMateAlarm` tag。

## 4. 原生能力与 Web 桥对照

插件名固定为 `Remember2Platform`（Web 层 `src/services/platform/index.ts` 与
`src/services/security/keyVault.ts` 按这个名字取；**改名需同步改 Web 层**）。

| Web 调用（callNative） | 实现 | 说明 |
|---|---|---|
| `requestNotificationPermission` | 运行时权限 `POST_NOTIFICATIONS`（13+） | 返回 `{granted}` |
| `showNotification` | NotificationHelper | 单条覆盖（tag + 固定 id），点击进会话 |
| `clearNotifications` | NotificationHelper.clear | 回复后由 Web 调用清除 |
| `setExactAlarm` | AlarmManager.setExactAndAllowWhileIdle | `{at, chatId, roleId, title, body, notBefore}`；无权时退化 + `needsPermission` |
| `cancelExactAlarm` | AlarmScheduler.cancel | 固定 PendingIntent |
| `openBatterySettings` | ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS → 电池优化列表 | 规格 §10.4 |
| `openStorageFolder` | ACTION_VIEW(file/resource-folder) → 应用详情页兜底 | 部分 ROM 无 folder 处理器 |
| `setSystemBarsTheme` | `WindowInsetsControllerCompat` | `{dark}` → `{ok:boolean}`；`isAppearanceLightStatusBars/NavigationBars = !dark`；状态栏/导航栏背景透明由主题 + EdgeToEdge 保证，这里只改图标明暗；Web 主题切换时调用 |
| `storageLocation` | `filesDir/DeepMate` 绝对路径 | OPFS 真实目录在 WebView 私有区，Android 侧只暴露应用根目录 |
| `requestMicPermission` | RECORD_AUDIO 运行时权限 | WebChromeClient 另有独立放行逻辑 |
| `pickCamera` | ACTION_IMAGE_CAPTURE + FileProvider(cache/camera) | 返回 `{base64,name,mimeType,size}`；取消返回 `{}` |
| `pickGallery` | ACTION_PICK_IMAGES(13+) / ACTION_PICK(旧) | 同上 |
| `pickDocument` | ACTION_OPEN_DOCUMENT + takePersistableUriPermission | 同上 |
| `saveFile` | ACTION_CREATE_DOCUMENT 写入 base64 | 返回 `{path: content://..., name}` |
| `encryptKey` / `decryptKey` | KeystoreHelper AES/GCM | `{plaintext}` → `{cipher}` / 反向；错误码 `KEY_INVALIDATED` / `KEYSTORE_UNAVAILABLE`；密钥 `setUserAuthenticationRequired(false)`，不绑定用户认证 |
| `hasDeviceCredential` | `KeyguardManager.isDeviceSecure()` | 返回 `{secure}`；设备是否已设锁屏（设计决策 2026-12-05） |
| `authenticateDeviceCredential` | API 30+ androidx.biometric `BiometricPrompt`（`BIOMETRIC_WEAK \| DEVICE_CREDENTIAL`）；API 26–29 `createConfirmDeviceCredentialIntent` 兜底 | 返回 `{authenticated, reason?}`；取消/失败/不支持一律 resolve `{authenticated:false}`，不抛异常 |
| `openSecuritySettings` | `Settings.ACTION_SECURITY_SETTINGS` → `ACTION_SETTINGS` 兜底 | 设备未设锁屏时引导用户去系统设置 |
| `saveApiKeyUnencrypted` / `loadApiKeyUnencrypted` / `clearApiKeyUnencrypted` | `UnencryptedApiKeyStore`（SharedPreferences 明文） | 设备未设锁屏且用户拒绝设置锁屏时的兜底；`{saved, encrypted:false}` / `{apiKey, present, encrypted:false}` / `{cleared}`；界面必须明确提示风险 |
| `consumePendingChatId` | 启动通知携带的 chatId | 兜底：事件可能早于 Web 监听注册 |
| `requestExactAlarmPermission` | ACTION_REQUEST_SCHEDULE_EXACT_ALARM | Android 12+ 精确闹钟授权页 |
| `getPlatformInfo` | 诊断信息 | SDK/WebView 版本、Keystore、通知、精确闹钟状态 |

WebView 事件（原生 → 页面）：

| 事件 | 触发 |
|---|---|
| `remember2:back` | 返回键；`preventDefault()` 表示 Web 已处理（如关闭弹层/页面栈回退） |
| `remember2:open-chat` | 点击通知进入对应会话，`detail` = chatId |
| `remember2:alarm` | 闹钟到点且 App 在前台，`detail` = 闹钟 spec JSON |
| `remember2:app-pause` / `remember2:app-resume` | 切后台 / 回前台（录音停止、权限重申请） |

### 4.1 系统锁屏身份验证（Android 无 App 内 PIN，设计决策 2026-12-05）

Android 不再使用 App 内 PIN / 验证码；**只有进入「API 设置页」时才验证身份**，聊天过程不验证。
Web 端保持 PIN + PBKDF2 不变。

- **Web 侧门禁流程**：`hasDeviceCredential()` → 未设锁屏则 `openSecuritySettings()` 引导设置；
  用户拒绝时明确提示风险，可用 `saveApiKeyUnencrypted()` 不加密保存；已设锁屏则
  `authenticateDeviceCredential()`，通过后才允许查看 / 修改 API Key。
- **原生实现**（`DeviceAuthHelper.java` + `Remember2Plugin.java`）：
  - API 30+：`androidx.biometric` 的 `BiometricPrompt`，
    `setAllowedAuthenticators(BIOMETRIC_WEAK | DEVICE_CREDENTIAL)`，允许指纹 + 锁屏密码 / 图案；
  - API 26–29：`BiometricPrompt` 不支持 `DEVICE_CREDENTIAL` 组合，改用
    `KeyguardManager.createConfirmDeviceCredentialIntent` 拉起系统锁屏确认页（RESULT_OK 视为通过）；
  - 取消 / 失败 / 无锁屏：一律 resolve `{authenticated:false, reason?}`，不抛异常、不崩溃；
  - 验证进行中切后台不丢回调（`PluginCall.setKeepAlive(true)`）。
- **Keystore 与身份验证解耦**：`KeystoreHelper` 生成密钥时显式
  `setUserAuthenticationRequired(false)`，解密 API Key 不会弹验证（聊天不能反复验证）；
  身份验证只是打开设置页的 UI 门禁，不是密钥使用条件。
- **不加密兜底**：`UnencryptedApiKeyStore` 用 SharedPreferences 明文保存，仅用于「设备无锁屏且
  用户拒绝设置锁屏」的场景，界面必须明确提示风险；用户之后设置锁屏、切回加密存储时应调用
  `clearApiKeyUnencrypted()` 清掉明文副本。
  ⚠️ Manifest 目前 `android:allowBackup="true"`，系统云备份可能把该明文带出去，正式发布前需评估
  （关闭 allowBackup 或用 dataExtractionRules 排除）。

### 4.2 系统栏跟随主题（全屏沉浸）

- Web 在应用内切换深浅色主题时调用 `setSystemBarsTheme({ dark })`；原生用
  `WindowInsetsControllerCompat.setAppearanceLightStatusBars/NavigationBars = !dark`，
  Activity 不可用 / 系统异常时 resolve `{ok:false}`，不抛异常。
- 已审计（2026-12-05）：`AndroidManifest.xml`、`res/values/styles.xml`、
  `res/layout/activity_main.xml` 中**没有** `android:fitsSystemWindows` /
  `windowFullscreen` 等会留黑边或退出沉浸的配置；
  `AppTheme` 已设 `statusBarColor` / `navigationBarColor = @android:color/transparent`、
  `windowDrawsSystemBarBackgrounds=true`、`windowLayoutInDisplayCutoutMode=shortEdges`、
  `enforceStatusBarContrast/enforceNavigationBarContrast=false`；
  `MainActivity.onCreate` 还会 `EdgeToEdge.enable(this)` +
  `WindowCompat.setDecorFitsSystemWindows(false)`，WebView 内容延伸到系统栏下方。
  **所以本功能不需要改 Manifest / 主题，只新增动态图标明暗方法。**
- `SystemBarsHelper.apply()` 在 API < 35 时额外显式设一次透明系统栏色（幂等兜底，
  API 35+ 系统强制 edge-to-edge，不再调用废弃的 `setStatusBarColor`）。

## 5. 稳定性与耗电约定（规格 §10.4 / §18.3）

- **不使用前台服务，不做常驻进程**；闹钟到点只做本地判断，不联网、不轮询；
- 未到 `notBefore` 阈值立即结束并重排，不产生任何通知；
- 一天最多 2 次、间隔 ≥ 4 小时、23:00–07:00 静音等频率策略在 Web 层 `services/proactive/**` 判断，
  原生只负责「到点唤醒 + 通知」；
- 闹钟 spec 存 SharedPreferences，重启/升级后由 `BootReceiver` 重排；
- 精确闹钟、电池优化白名单、自启动属于系统设置，本工程只提供入口，不保证用户真的打开；
- 相机/文件返回的 `content://` 在原生侧转 bytes 再 base64 交给前端（规格 §18.3），单次上限 32MB；
  更大的导出包走 `ACTION_CREATE_DOCUMENT` 直接写 SAF，不经过 base64；
- WebView 在 `onDestroy` 里依次 `setWebViewClient(null)` → `setWebChromeClient(null)` →
  `loadUrl("about:blank")` → `removeAllViews()` → `destroy()`，并清空 client 引用。

## 6. Web 层必须接的钩子（交给 lead / 对应域）

1. **返回键（`src/app/App.tsx`）**：现有监听器处理页面栈/抽屉回退后必须调用
   `event.preventDefault()`，原生据此判断「Web 已处理」。
   ```ts
   const onBack = (event: Event) => {
     if (canGoBack()) { goBack(); event.preventDefault(); return }
     if (isMobile && mobileSiderOpen) { closeMobileSider(); event.preventDefault() }
   }
   ```
   否则每次返回键都会直接被原生结束界面（`finish`），页面栈回退失效。
2. **通知点击进会话（`App.tsx`）**：
   ```ts
   useEffect(() => openChatFromNotification((chatId) => selectSession(chatId)), [])
   ```
3. **闹钟到点（`src/services/proactive/scheduler.ts`）**：
   ```ts
   useEffect(() => onProactiveAlarm(() => { void checkProactiveOnLaunch() }), [])
   ```
   当前 `scheduleNextAlarm()` 调 `setExactAlarm(next, { reason: 'proactive' })` 没有预置正文。
   到点时如果进程还在，原生派发 `remember2:alarm`，由 Web 生成内容后调用
   `showNotification`（正文即角色原话，单条覆盖）；进程已被系统回收时无法在后台生成内容，
   按规格 §10.4 依赖打开 App 时的 `checkProactiveOnLaunch()` 补一条。
4. **录音切后台（`src/components/chatInput/useVoiceInput.ts` 调用处）**：
   ```ts
   useEffect(
     () => onAppStateChange({ onPause: () => voice.cancel() }),
     [voice.cancel]
   )
   ```
   原生已派发 `remember2:app-pause` / `remember2:app-resume`，回前台再次 `getUserMedia` 会重新走
   `onPermissionRequest` 放行。
5. **权限入口（设置页）**：`requestNotifyPermission()`、`requestMicPermission()`、
   `openBatterySettings()`、`canScheduleExactAlarms()` / `requestExactAlarmPermission()`。
6. **API Key（`src/services/security/keyVault.ts` 已实现）**：原生 `encryptKey` 返回
   `{cipher}`、`decryptKey` 返回 `{plaintext}`；失败码 `KEY_INVALIDATED` /
   `KEYSTORE_UNAVAILABLE`，由 keyVault 回落 WebCrypto 或提示重填。
   Android 进入 API 设置页前的身份验证见 §4.1。Web 桥已导出
   `src/services/platform/index.ts` 的 `hasDeviceCredential` / `authenticateDeviceCredential` /
   `openSecuritySettings` / `saveApiKeyUnencrypted` / `loadApiKeyUnencrypted` /
   `clearApiKeyUnencrypted`；与 `src/services/security/deviceAuth.ts` 的封装二选一即可
   （两者调用同一批原生方法）。使用明文兜底后 `keyVault.hasVault()` 仍为 false，
   启动 / 设置页需同时尝试 `loadApiKeyUnencrypted()`。

## 7. 已验证 / 未验证（本机限制）

已在本机验证（2026-12-05）：

- `pnpm build`（rspack）成功；`cap sync android` 成功（Node 24 + Capacitor 9.0.0）；
- Gradle 9.8.2 + AGP 9.4.1 + JDK 25 `assembleDebug` 成功，产出 debug APK（见 §2.3）；
- `assembleDebug` / `assembleRelease` 均用 release keystore（`android/keystore.properties`）
  签名成功，`apksigner verify --print-certs` 两个 APK 的证书 DN 都是 `CN=<签名证书>`；
  debug 与 release 同证书，可直接互相覆盖安装；
- APK 内已包含 `androidx.biometric` 与本插件新类（`DeviceAuthHelper` / `UnencryptedApiKeyStore`），
  DEX 中可检索到 `authenticateDeviceCredential` 等方法名。

未验证（本机没有真机 / 模拟器运行）：

- 真机安装、系统身份验证弹窗（指纹 / 锁屏密码 / 图案）与取消分支的端到端行为；
- API 26–29 的 `KeyguardManager` 兜底路径、无锁屏设备的提示与明文兜底流程；
- 相机、相册、文件、通知、闹钟的端到端行为；
- Android 13 相册选择器、Android 12 精确闹钟权限、Android 11 FileProvider 相机路径。

构建过程中修正的既有编译错误（`android/**`，非本功能引入）：

- `Remember2Plugin.java`：`import android.media.MediaStore` → `android.provider.MediaStore`
  （`MediaStore` 实际在 `android.provider`，原来从未编译过所以没暴露）；
- `MainActivity.java`：`onResume/onPause/onDestroy` 由 `protected` 改为 `public`
  （Capacitor 9 `BridgeActivity` 对应方法为 public，否则 javac 报「正在尝试分配更低的访问权限」）；
- `Remember2WebChromeClient.java`：`activity.isResumed()` → `MainActivity.isForeground()`
  （`isResumed()` 是 Fragment 的方法，Activity / MainActivity 没有）。
