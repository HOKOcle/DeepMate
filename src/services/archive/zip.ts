/**
 * 分卷规划、写入前校验与 ZIP 写入（规格 §12.1）。
 *
 * 复用上游 `services/chat/history/zipWriter.ts` 的流式写法：条目内容按块从 VFS 读、
 * 通过 `ZipPassThrough` 边读边写，不会把图片整块载入内存；ZIP 使用 STORE，不二次压缩
 * （图片本身已压缩，再 deflate 只会拖慢导出）。每个分卷是一个独立、可单独校验的 ZIP。
 */
import { fail } from '../chat/history/errors.js'
import { ArchiveLimitError, writeArchive } from '../chat/history/zipWriter.js'
import { Crc32 } from './checksum.js'
import { MAX_VOLUME_BYTES, PACKAGE_MANIFEST } from './paths.js'
import type { ArchiveSource } from './source.js'
import type { PackageVolume } from './types.js'

/** 每个 ZIP 条目在本地头 + 目录项上的固定开销，规划分卷时预留。 */
const ENTRY_OVERHEAD = 128

/** 第一卷要给 manifest 留出空间（manifest 记录全部分卷，本身不能提前知道大小）。 */
const MANIFEST_RESERVE = 1024 * 1024

const readBlob = async (blob: Blob, onChunk: (chunk: Uint8Array) => void): Promise<void> => {
  const reader = blob.stream().getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return
      }
      onChunk(value)
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * 按单卷上限切分条目；单个条目本身超过上限时直接报错（规格只允许分卷，不允许拆文件）。
 * 返回值保持条目原始顺序，写卷时按该顺序写入。
 */
export const planVolumes = (
  sources: readonly ArchiveSource[],
  maxBytes = MAX_VOLUME_BYTES
): ArchiveSource[][] => {
  const volumes: ArchiveSource[][] = []
  let current: ArchiveSource[] = []
  let used = MANIFEST_RESERVE
  for (const source of sources) {
    const cost = source.size + ENTRY_OVERHEAD
    if (cost > maxBytes) {
      return fail('$archiveTooLarge')
    }
    if (current.length > 0 && used + cost > maxBytes) {
      volumes.push(current)
      current = []
      used = 0
    }
    current.push(source)
    used += cost
  }
  if (current.length > 0) {
    volumes.push(current)
  }
  if (volumes.length === 0) {
    return fail('$archiveNoData')
  }
  return volumes
}

/**
 * 写入前先算校验（规格 §12.1）：按卷序流式读一遍载荷，累计 CRC32 与字节数。
 * 同时校验文件大小没有在导出过程中变化，避免写出与 manifest 不符的包。
 */
export const hashVolumes = async (
  volumes: readonly ArchiveSource[][]
): Promise<PackageVolume[]> => {
  const result: PackageVolume[] = []
  for (const [position, sources] of volumes.entries()) {
    const checksum = new Crc32()
    let size = 0
    for (const source of sources) {
      const blob = await source.open()
      if (!blob) {
        return fail('backupIncomplete')
      }
      if (blob.size !== source.size) {
        return fail('backupIncomplete')
      }
      const before = size
      await readBlob(blob, (chunk) => {
        checksum.update(chunk)
        size += chunk.length
      })
      if (size - before !== source.size) {
        return fail('backupIncomplete')
      }
    }
    result.push({
      index: position + 1,
      entries: sources.length,
      size,
      crc32: checksum.hex,
    })
  }
  return result
}

/** 生成一个分卷的 ZIP Blob（manifest 必须是第一条，读取端据此先校验格式）。 */
export const buildVolumeBlob = async (
  manifestJson: string,
  sources: readonly ArchiveSource[]
): Promise<Blob> => {
  const entries: { name: string; blob: Blob }[] = [
    { name: PACKAGE_MANIFEST, blob: new Blob([manifestJson], { type: 'application/json' }) },
  ]
  for (const source of sources) {
    const blob = await source.open()
    if (!blob) {
      return fail('backupIncomplete')
    }
    entries.push({ name: source.name, blob })
  }
  try {
    return await writeArchive(entries)
  } catch (error) {
    if (error instanceof ArchiveLimitError) {
      return fail('$archiveTooLarge')
    }
    throw error
  }
}
