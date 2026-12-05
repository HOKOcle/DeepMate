# DeepMate

**一个本地优先的情感陪伴型聊天应用**：角色有自己的设定、会记住你的事、有情绪变化，并会在合适的时候主动开口。基于 [`deepseek-ai/chat-demo`](https://github.com/deepseek-ai/chat-demo)（MIT）重构，Web + Android（Capacitor）双端。

> 核心不是「问答」而是「关系」：角色卡、长期记忆、心情/亲近度、主动开口、长对话摘要，数据全部留在本机。

## 说明

这是个人自用的项目，不是产品。

- 不保证后续维护，不保证兼容所有机型
- 不接 Issue / PR 的修复请求
- 接口和数据结构会随需要改，不保证向后兼容

代码按 MIT 开源，要用要改都随意。

## 截图

| 主页 | 聊天 |
| --- | --- |
| ![home](docs/screenshots/home.png) | ![chat](docs/screenshots/chat.png) |

| 设置 | 图片大图预览 |
| --- | --- |
| ![settings](docs/screenshots/settings.png) | ![image preview](docs/screenshots/image-preview.png) |

| 设置（系统栏安全区） | 侧边栏 |
| --- | --- |
| ![settings safe area](docs/screenshots/settings-safe-area.png) | ![sider](docs/screenshots/sider.png) |

| 图片：发送后立即可见 | 图片：粘贴发送 |
| --- | --- |
| ![image immediate](docs/screenshots/image-immediate.png) | ![image paste](docs/screenshots/image-paste.png) |

## 这是什么

- 技术栈：React 18 + TypeScript + rspack + zustand（全部沿用上游，没有引入额外的 UI / 状态 / 日期 / 工具库）
- 存储：本机文件（Origin Private File System，OPFS），不是 IndexedDB，也没有云端数据库
- 网络：浏览器 / WebView **直连 `https://api.deepseek.com`**，使用你自己的 API Key，没有自建后端
- 平台：Web（任意现代浏览器）、Android（Capacitor 容器，含系统通知 / 精确闹钟 / 相机相册 / 系统锁屏验证等原生能力）

功能概览：角色卡与人设、按维度自动记忆（含证据校验）、心情与亲近度、主动开口、长对话摘要、消息分支/重新生成/朗读/图片附件、导入导出与本地备份、API 用量与费用面板。项目结构：`src/` 为前端与业务逻辑，`android/` 为 Capacitor 容器，`docs/screenshots/` 为界面截图，`tools/` 为开发/自测脚本。

## 构建与运行

环境：Node ≥ 24、pnpm 11。

```bash
pnpm install
pnpm dev        # 开发服务器 http://localhost:8090
pnpm type       # 类型检查
pnpm lint       # 静态检查
pnpm build      # 产出 dist/（含 LICENSE）
```

### 填写 API Key

1. 首次打开应用会要求设置一个 **PIN**（Web 端），并用它派生密钥加密保存 API Key；Android 端改为进入 API 设置页时用系统锁屏验证，Key 由系统 Keystore 加密。
2. 在「设置 → API」中填入你自己的 DeepSeek API Key（在 DeepSeek 开放平台申请）。
3. Key 只保存在本机：Web 端是 OPFS 里的 AES-GCM 密文，Android 端是 Keystore 加密；不会上传到任何自建服务器，仓库与安装包中也没有任何内置 Key。

### Android

需要 Android SDK 37、JDK 21+（本项目用 JDK 25 验证过）、Gradle 9.8+：

```bash
pnpm build
npx cap sync android
cd android
./gradlew.bat assembleDebug     # 调试包
./gradlew.bat assembleRelease   # 发布包
```

发布包使用 `android/keystore.properties` 中配置的本地签名证书（该文件不入库，字段示例见 [android/README.md](android/README.md)）。Web 版可直接用 GitHub Actions 的 Pages 工作流发布（`.github/workflows/static.yml`）。

## 依赖的上游项目与协议

| 项目 | 用途 | 协议 |
| --- | --- | --- |
| [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) | 上游基础工程（聊天界面、消息渲染、输入框、会话管理等） | MIT |
| React / React DOM | UI 框架 | MIT |
| rspack | 构建工具 | MIT |
| zustand | 状态管理 | MIT |
| fflate | ZIP 导入导出 | MIT |
| clsx | className 拼接 | MIT |
| katex / mermaid / prismjs | 数学公式 / 图表 / 代码高亮 | MIT |
| mdast / micromark 系列 | Markdown 解析 | MIT |
| Capacitor | Android 容器与原生桥 | MIT |
| TypeScript | 类型检查 | Apache-2.0 |
| AndroidX / Android SDK | Android 运行时与兼容库 | Apache-2.0 |

完整第三方清单与版本见 `package.json` / `pnpm-lock.yaml`；上游 MIT 版权声明保留在 [LICENSE](LICENSE) 中，并随构建复制进 `dist/LICENSE`、打进 Android 安装包。

## 隐私说明

- **会话、角色卡、记忆卡、心情、设置、附件（图片等）全部只保存在本机**：浏览器是 OPFS；Android 保存在应用外部私有目录 /storage/emulated/0/Android/data/com.deepmate.app/files/DeepMate（升级旧版本时会自动从旧目录/OPFS 迁移并校验）；没有自建服务器，也不会上传到第三方。
- **唯一的网络请求是直接发往 `https://api.deepseek.com`**，使用你填写的 API Key；请求内容就是当前这一轮需要发给模型的上下文（角色设定、记忆、摘要、最近对话与本轮消息）。密钥不会发往其它地址（CSP 只允许 `api.deepseek.com`）。
- 没有统计、埋点或遥测；没有账号体系；卸载应用 / 清除站点数据会同时删除本地数据（可使用内置导出功能自行备份）。
- Android 端的「不加密兜底」仅在设备无锁屏且用户明确同意时使用，风险会显式提示。

## 已知限制

- 主动开口依赖系统定时任务（AlarmManager）和后台保活，不是推送通道。部分机型的省电策略会延迟或阻断，需要手动开「自启动」并关闭电池优化。

## 许可

本项目基于 `deepseek-ai/chat-demo`（MIT）重构，**沿用 MIT 协议**（不是独占协议）：上游版权声明与本项目版权声明都写在 [LICENSE](LICENSE) 里。你可以自由使用、修改、分发，但需保留版权与许可声明。

> 本项目与 DeepSeek 官方无隶属关系；它只是调用 DeepSeek 公开 API 的第三方客户端。
