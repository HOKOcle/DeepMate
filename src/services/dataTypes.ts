/**
 * 跨模块共享的数据类型（避免各域互相 import 实现文件造成循环依赖）。
 */
import type { CardType, MemoryCard } from './companion/types.js'

/* ---------------- 导入导出（规格 §12） ---------------- */

export type RoleConflict = {
  kind: 'sameIdDifferentContent' | 'sameNameDifferentId'
  incomingName: string
  existingId: string | null
}

export type RoleConflictChoice = 'keepLocal' | 'usePackage' | 'keepBoth'

export type PackageImportResult = {
  sessions: number
  roles: number
  renamed: number
  skipped: number
}

/* ---------------- 历史导入与提炼（规格 §15） ---------------- */

export type PoolSession = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 只保留用户文本行，AI 回答不作为事实来源 */
  userMessages: { id: string; ts: number; text: string }[]
}

export type PoolMeta = {
  version: number
  importId: string
  roleId: string
  importedAt: number
  sessions: number
  messages: number
  /** 已处理到的批次序号 */
  progress: number
  batchSize: number
  status: 'pending' | 'running' | 'paused' | 'done' | 'error'
  estimatedCost: number
  spent: number
}

export type ExtractionBatch = {
  index: number
  sessions: { sessionId: string; messages: { id: string; ts: number; text: string }[] }[]
}

/* ---------------- 附件保留策略（规格 §13） ---------------- */

export type AttachmentRecord = {
  version: number
  chatId: string
  fileId: string
  name: string
  mimeType: string
  /** 最近一次写入 / 压缩的时间 */
  savedAt: number
  size: number
  originalWidth: number | null
  originalHeight: number | null
  width: number | null
  height: number | null
  /** 用户手动「保留原图」 */
  keep: boolean
  /** 压缩到哪一档 */
  variant: 'original' | 'p1024' | 'p512'
  compressedAt: number | null
}

/* ---------------- 消耗（规格 §11.7 / §16） ---------------- */

export type CostBreakdown = {
  /** 输入缓存未命中 tokens */
  inputMiss: number | null
  /** 输入缓存命中 tokens */
  inputHit: number | null
  output: number | null
  inputPrice: number
  outputPrice: number
  currency: string
  /** 峰谷标记：峰值时段价格翻倍 */
  peak: boolean
}

export type UsageSummary = {
  inputMiss: number | null
  inputHit: number | null
  output: number | null
  cost: number | null
  peak: boolean
  /** 上下文占用百分比；拿不到时 null，界面显示「未知」而不是 0 */
  contextRatio: number | null
}

/* ---------------- 记忆页展示（规格 §11.5） ---------------- */

export type MemorySentence = {
  card: MemoryCard
  /** 句子文本（以句号结尾） */
  text: string
}

export type MemorySection = {
  type: CardType
  sentences: MemorySentence[]
}
