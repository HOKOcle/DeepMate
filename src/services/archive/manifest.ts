/**
 * 导出包（`remember2.package` v1）的类型与 manifest 校验（规格 §12）。
 *
 * 与上游「历史会话 ZIP v3」是两套格式：
 * - 上游 v3（services/chat/history/**）用于「导入历史对话」，只包含 chat_sessions/ 与图片；
 * - 本包用于「导出全部 / 导出单个会话」，保留 roles/、summaries/、附件原件，可原样再导入本应用。
 */
import type { PackageCounts, PackageManifest, PackageVolume } from './types.js'

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const stringValue = (value: unknown): string | null =>
  typeof value === 'string' ? value : null

const countValue = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

const readVolume = (value: unknown): PackageVolume | null => {
  const item = asRecord(value)
  if (!item) {
    return null
  }
  const index = countValue(item.index)
  const entries = countValue(item.entries)
  const size = countValue(item.size)
  const crc32 = stringValue(item.crc32)
  if (index === null || index < 1 || entries === null || size === null || crc32 === null) {
    return null
  }
  if (!/^[0-9a-f]{8}$/.test(crc32)) {
    return null
  }
  return { index, entries, size, crc32 }
}

const readCounts = (value: unknown): PackageCounts | null => {
  const item = asRecord(value)
  if (!item) {
    return null
  }
  const chats = countValue(item.chats)
  const messages = countValue(item.messages)
  const roles = countValue(item.roles)
  const summaries = countValue(item.summaries)
  const attachments = countValue(item.attachments)
  if (
    chats === null ||
    messages === null ||
    roles === null ||
    summaries === null ||
    attachments === null
  ) {
    return null
  }
  return { chats, messages, roles, summaries, attachments }
}

/** 从 manifest.json 的 JSON 值还原类型；结构不合法时返回 null，由调用方给出明确提示。 */
export const readPackageManifest = (value: unknown): PackageManifest | null => {
  const item = asRecord(value)
  if (!item) {
    return null
  }
  const format = stringValue(item.format)
  const version = countValue(item.version)
  const dataVersion = countValue(item.dataVersion)
  const scope = item.scope === 'session' || item.scope === 'all' ? item.scope : null
  const createdAt = countValue(item.createdAt)
  const volumeCount = countValue(item.volumeCount)
  const volumeIndex = countValue(item.volumeIndex)
  const counts = readCounts(item.counts)
  const rawVolumes = Array.isArray(item.volumes) ? item.volumes : null
  if (
    format === null ||
    version === null ||
    dataVersion === null ||
    scope === null ||
    createdAt === null ||
    volumeCount === null ||
    volumeIndex === null ||
    counts === null ||
    rawVolumes === null
  ) {
    return null
  }
  const volumes: PackageVolume[] = []
  for (const entry of rawVolumes) {
    const volume = readVolume(entry)
    if (!volume) {
      return null
    }
    volumes.push(volume)
  }
  if (volumes.length !== volumeCount || volumeIndex < 1 || volumeIndex > volumeCount) {
    return null
  }
  for (const [position, volume] of volumes.entries()) {
    if (volume.index !== position + 1) {
      return null
    }
  }
  return {
    format,
    version,
    dataVersion,
    scope,
    createdAt,
    volumeCount,
    volumeIndex,
    counts,
    volumes,
  }
}

/** 分卷清单完全一致才算同一套导出包（缺卷/混入别的包都会在这里被发现）。 */
export const sameVolumeList = (left: readonly PackageVolume[], right: readonly PackageVolume[]) =>
  left.length === right.length &&
  left.every(
    (volume, index) =>
      volume.index === right[index].index &&
      volume.entries === right[index].entries &&
      volume.size === right[index].size &&
      volume.crc32 === right[index].crc32
  )
