/**
 * 附件保留策略（规格 §13）。
 *
 * - 上传后只留缩略图与文件名：缩略图写到 `chats/{id}/att/{fileId}.thumb`；
 * - 7 天内保留原图，7–30 天替换为 1024px 压缩版，30 天以上替换为 512px 低质量版；
 * - 压缩不新建文件：直接覆盖原文件，原始尺寸与压缩日期记录在 `chats/{id}/att/meta.json`；
 * - 点开图片时由 UI 调 attachmentNotice 显示「这张原图已清理，留下的是压缩版」；
 * - 长按「保留原图」标记 keep，之后的压缩任务跳过该文件。
 *
 * 全部处理逐个文件进行：一次只解码一张图，bitmap 用完即 close，不整包进内存。
 */
import { translate } from '../../i18n/index.js'
import type { AttachmentRecord } from '../dataTypes.js'
import {
  attachmentPath,
  attachmentsDir,
  chatsRoot,
  messagesPath,
} from '../storage/paths.js'
import {
  listVfs,
  openVfsFile,
  readVfsText,
  removeVfs,
  writeVfsBlob,
  writeVfsText,
} from '../storage/vfs.js'
import {
  type CompressTier,
  TIER_QUALITY,
  TIER_SIDE,
  canProcessImages,
  imageDimensions,
  resizeImage,
  targetTier,
  thumbnailImage,
} from './image.js'

const META_FILE = 'meta.json'
const THUMB_SUFFIX = '.thumb'
const META_VERSION = 1

/** meta.json 里的一项：在共享 AttachmentRecord 上补充缩略图/已清理/解码失败标记。 */
export type AttachmentMeta = AttachmentRecord & {
  /** 已生成缩略图 */
  thumb?: boolean
  /** 非图片附件原件已按「一次性使用」清理 */
  purged?: boolean
  /** 解码失败，下次保留任务再试 */
  decodeFailed?: boolean
}

type AttachmentMetaFile = {
  version: number
  records: Record<string, AttachmentMeta>
}

/** 包内/本地附件 meta 路径（规格外自定义，放在 att/ 下不参与附件索引匹配）。 */
export const attachmentMetaPath = (chatId: string) => `${attachmentsDir(chatId)}/${META_FILE}`

export const attachmentThumbPath = (chatId: string, fileId: string) =>
  `${attachmentPath(chatId, fileId)}${THUMB_SUFFIX}`

type AttachmentInfo = {
  name: string
  mimeType: string
  isImage: boolean
  savedAt: number
}

const parseObject = (text: string | null): Record<string, unknown> | null => {
  if (text === null) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const readMeta = async (chatId: string): Promise<AttachmentMetaFile> => {
  const value = parseObject(await readVfsText(attachmentMetaPath(chatId)))
  const records: Record<string, AttachmentMeta> = {}
  const raw = value?.records
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [fileId, record] of Object.entries(raw)) {
      if (typeof record === 'object' && record !== null) {
        records[fileId] = record as AttachmentMeta
      }
    }
  }
  return { version: META_VERSION, records }
}

const writeMeta = async (chatId: string, meta: AttachmentMetaFile): Promise<void> => {
  await writeVfsText(attachmentMetaPath(chatId), JSON.stringify(meta))
}

/** 从 messages.json 的 attachments[] 里取文件名 / MIME / 上传时间（消息 ts）。 */
const readAttachmentInfos = async (chatId: string): Promise<Map<string, AttachmentInfo>> => {
  const infos = new Map<string, AttachmentInfo>()
  const value = parseObject(await readVfsText(messagesPath(chatId)))
  const messages = Array.isArray(value?.messages) ? value.messages : []
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) {
      continue
    }
    const record = message as Record<string, unknown>
    const attachments = Array.isArray(record.attachments) ? record.attachments : []
    const savedAt = typeof record.ts === 'number' ? record.ts : 0
    for (const attachment of attachments) {
      if (typeof attachment !== 'object' || attachment === null) {
        continue
      }
      const file = attachment as Record<string, unknown>
      const id = typeof file.id === 'string' ? file.id : ''
      if (!id || infos.has(id)) {
        continue
      }
      infos.set(id, {
        name: typeof file.name === 'string' ? file.name : id,
        mimeType: typeof file.mimeType === 'string' ? file.mimeType : '',
        isImage: file.isImage === true,
        savedAt,
      })
    }
  }
  return infos
}

const dimsOf = (record: AttachmentMeta | undefined): { width: number; height: number } | null => {
  if (!record || record.width === null || record.height === null) {
    return null
  }
  if (!record.width || !record.height) {
    return null
  }
  return { width: record.width, height: record.height }
}

const tierRank = (variant: 'original' | CompressTier): number =>
  variant === 'original' ? 0 : variant === 'p1024' ? 1 : 2

const makeRecord = (
  chatId: string,
  fileId: string,
  info: AttachmentInfo | undefined,
  size: number,
  savedAt: number
): AttachmentMeta => ({
  version: 1,
  chatId,
  fileId,
  name: info?.name ?? fileId,
  mimeType: info?.mimeType ?? '',
  savedAt,
  size,
  originalWidth: null,
  originalHeight: null,
  width: null,
  height: null,
  keep: false,
  variant: 'original',
  compressedAt: null,
})

/** 让事件循环喘口气：逐文件处理时避免长时间占住主线程（不用 setInterval）。 */
const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const processChat = async (chatId: string, now: number): Promise<boolean> => {
  const infos = await readAttachmentInfos(chatId)
  const meta = await readMeta(chatId)
  let changed = false
  const files = (await listVfs(attachmentsDir(chatId))).filter(
    (entry) => entry.kind === 'file' && entry.name !== META_FILE && !entry.name.endsWith(THUMB_SUFFIX)
  )
  let handled = 0
  for (const entry of files) {
    const fileId = entry.name
    const info = infos.get(fileId)
    const existing = meta.records[fileId]
    if (!info && !existing) {
      // 未被任何消息引用的孤立附件：无法判断保留策略，交给用户手动清理，不自动删。
      continue
    }
    const file = await openVfsFile(entry.path)
    if (!file) {
      continue
    }
    const savedAt = existing?.savedAt ?? info?.savedAt ?? file.lastModified ?? now
    const record = existing ?? makeRecord(chatId, fileId, info, file.size, savedAt)
    let touched = false
    try {
      const isImage = info?.isImage ?? record.mimeType.startsWith('image/')
      if (isImage && canProcessImages()) {
        if (!record.thumb) {
          const thumb = await thumbnailImage(file, dimsOf(record))
          if (thumb) {
            await writeVfsBlob(attachmentThumbPath(chatId, fileId), thumb.blob)
            record.thumb = true
            touched = true
          }
        }
        const tier = targetTier(savedAt, now)
        if (
          !record.keep &&
          tier !== 'original' &&
          tierRank(tier) > tierRank(record.variant)
        ) {
          const compressed = await resizeImage(
            file,
            TIER_SIDE[tier],
            TIER_QUALITY[tier],
            dimsOf(record)
          )
          if (compressed) {
            await writeVfsBlob(entry.path, compressed.blob)
            record.size = compressed.blob.size
            record.width = compressed.width
            record.height = compressed.height
            record.originalWidth = record.originalWidth ?? compressed.originalWidth
            record.originalHeight = record.originalHeight ?? compressed.originalHeight
            record.variant = tier
            record.compressedAt = now
            record.decodeFailed = false
            touched = true
          } else {
            record.decodeFailed = true
            touched = true
          }
        }
      } else if (!isImage && !record.keep && !record.purged && targetTier(savedAt, now) !== 'original') {
        // 附件一次性使用：超过 7 天的非图片原件删除，只保留文件名与元数据（规格 §13 第一条）。
        await removeVfs(entry.path)
        record.purged = true
        record.compressedAt = now
        touched = true
      }
    } catch {
      record.decodeFailed = true
      touched = true
    }
    if (touched) {
      meta.records[fileId] = record
      changed = true
    }
    handled += 1
    if (handled % 8 === 0) {
      await yieldToMain()
    }
  }
  if (changed) {
    await writeMeta(chatId, meta)
  }
  return changed
}

let running: Promise<void> | null = null

/**
 * 跑一次保留策略（启动空闲时或设置页手动触发）。同一时间只跑一个实例，
 * 重复调用复用同一个 Promise，不会并发重写同一个文件。
 */
export const runAttachmentRetention = (): Promise<void> => {
  if (running) {
    return running
  }
  const task = (async () => {
    const now = Date.now()
    for (const entry of await listVfs(chatsRoot)) {
      if (entry.kind !== 'directory') {
        continue
      }
      await processChat(entry.name, now)
    }
  })()
  running = task.catch(() => undefined).finally(() => {
    running = null
  })
  return running
}

/** 长按「保留原图」：标记 keep，之后的压缩任务跳过该文件（规格 §13）。 */
export const keepOriginal = async (chatId: string, fileId: string): Promise<void> => {
  const meta = await readMeta(chatId)
  const info = (await readAttachmentInfos(chatId)).get(fileId)
  const file = await openVfsFile(attachmentPath(chatId, fileId))
  const existing = meta.records[fileId]
  const record =
    existing ?? makeRecord(chatId, fileId, info, file?.size ?? 0, info?.savedAt ?? Date.now())
  meta.records[fileId] = { ...record, keep: true }
  await writeMeta(chatId, meta)
}

/**
 * 点开图片时调用：返回是否已被压缩/清理以及提示文案。
 * 未压缩、未清理时返回 null，界面不显示提示。
 */
export const attachmentNotice = async (
  chatId: string,
  fileId: string
): Promise<{ compressed: boolean; note: string } | null> => {
  const meta = await readMeta(chatId)
  const record = meta.records[fileId]
  if (!record) {
    return null
  }
  if (!record.purged && record.variant === 'original') {
    return null
  }
  return { compressed: true, note: translate('$archiveOriginalCompressed') }
}

/**
 * 上传成功后调用一次（lead 在附件上传成功处接线）：
 * 记录原图尺寸 / 保存时间并生成缩略图，让保留策略第一次就能按比例缩放，不必整图解码。
 */
export const registerAttachment = async (
  chatId: string,
  fileId: string,
  file: File
): Promise<void> => {
  if (!canProcessImages()) {
    return
  }
  const meta = await readMeta(chatId)
  const info = (await readAttachmentInfos(chatId)).get(fileId)
  const dimensions = await imageDimensions(file)
  const now = Date.now()
  const record =
    meta.records[fileId] ??
    makeRecord(chatId, fileId, info, file.size, info?.savedAt ?? now)
  const next: AttachmentMeta = {
    ...record,
    savedAt: record.savedAt || now,
    width: dimensions?.width ?? record.width,
    height: dimensions?.height ?? record.height,
    originalWidth: dimensions?.width ?? record.originalWidth,
    originalHeight: dimensions?.height ?? record.originalHeight,
  }
  if (file.type.startsWith('image/')) {
    const thumb = await thumbnailImage(file, dimensions)
    if (thumb) {
      await writeVfsBlob(attachmentThumbPath(chatId, fileId), thumb.blob)
      next.thumb = true
    }
  }
  meta.records[fileId] = next
  await writeMeta(chatId, meta)
}
