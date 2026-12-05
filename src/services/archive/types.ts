/**
 * 导入导出（规格 §12）的对外类型。
 *
 * `RoleConflict` / `RoleConflictChoice` / `PackageImportResult` 定义在
 * `services/dataTypes.ts`（跨域共享，避免循环依赖），这里重新导出方便 UI 只 import 本模块。
 */
import type {
  PackageImportResult,
  RoleConflict,
  RoleConflictChoice,
} from '../dataTypes.js'

export type { PackageImportResult, RoleConflict, RoleConflictChoice }

/** 导出的范围：单个会话（带人设卡）或全部数据（规格 §12.1）。 */
export type PackageScope = 'session' | 'all'

/** manifest 里的单卷记录：条目数、载荷字节数（不含 manifest）与载荷 CRC32。 */
export type PackageVolume = {
  /** 1 起 */
  index: number
  /** 本卷载荷条目数 */
  entries: number
  /** 本卷载荷字节数 */
  size: number
  /** 载荷 CRC32，8 位十六进制 */
  crc32: string
}

export type PackageCounts = {
  chats: number
  messages: number
  roles: number
  summaries: number
  attachments: number
}

/** manifest.json（每个分卷都带一份，volumeIndex 不同） */
export type PackageManifest = {
  format: string
  version: number
  /** 本地数据格式版本（storage/paths.ts 的 DATA_VERSION） */
  dataVersion: number
  scope: PackageScope
  createdAt: number
  volumeCount: number
  /** 当前分卷序号，1 起 */
  volumeIndex: number
  counts: PackageCounts
  volumes: PackageVolume[]
}

/** 导出结果：path 为平台保存后的完整路径；Web 下载时为文件名，null 表示保存失败。 */
export type ExportResult = {
  name: string
  path: string | null
  size: number
}

/** 会话重复导入的选择（规格 §12.2：覆盖 / 另存一份） */
export type SessionConflictChoice = 'overwrite' | 'saveCopy'

export type SessionConflict = {
  sessionId: string
  title: string
}

/** ui-settings 提供的两个冲突回调 */
export type PackageImportHandlers = {
  onRoleConflict: (conflict: RoleConflict) => Promise<RoleConflictChoice>
  onSessionConflict: (conflict: SessionConflict) => Promise<SessionConflictChoice>
}

export type PackageImportProgress = (processed: number, total: number) => void
