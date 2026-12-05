/**
 * 导出（规格 §12.1）：设置页「导出全部」与会话长按「导出」。
 *
 * 包内容：chats/{id}/chat.json、messages.json、summaries/、att/ 与 roles/（含人设卡、记忆卡、
 * 状态、头像），单会话导出也带该角色的人设卡。导出完成后交给平台的 `saveFile`：
 * Android 走 ACTION_CREATE_DOCUMENT 返回完整路径，Web 触发下载并返回文件名。
 *
 * 单卷上限 1.5GB，超出自动分卷；每卷都是独立 ZIP，manifest 记录总卷数与每卷 CRC32。
 * 多卷时逐卷保存，返回首卷的 name/path 与总字节数。
 */
import { fail } from '../chat/history/errors.js'
import { saveFile } from '../platform/index.js'
import { DATA_VERSION } from '../storage/paths.js'
import {
  addCounts,
  collectChatSources,
  collectRoleSources,
  listLocalChatIds,
  listLocalRoleIds,
  readChatMeta,
} from './entries.js'
import { PACKAGE_FORMAT, PACKAGE_VERSION, exportBaseName, volumeFileName } from './paths.js'
import type { ArchiveSource } from './source.js'
import { buildVolumeBlob, hashVolumes, planVolumes } from './zip.js'
import type { ExportResult, PackageCounts, PackageManifest, PackageScope } from './types.js'

/** 同时只允许一个导出，避免分卷文件交错或重复触发下载。 */
let exportQueue: Promise<unknown> = Promise.resolve()

const enqueueExport = <T>(task: () => Promise<T>): Promise<T> => {
  const next = exportQueue.then(task, task)
  exportQueue = next.catch(() => undefined)
  return next
}

const emptyCounts = (): PackageCounts => ({
  chats: 0,
  messages: 0,
  roles: 0,
  summaries: 0,
  attachments: 0,
})

const collectSources = async (
  scope: PackageScope,
  chatId?: string
): Promise<{ sources: ArchiveSource[]; counts: PackageCounts; title: string }> => {
  let counts = emptyCounts()
  const sources: ArchiveSource[] = []
  let title = ''
  let roleIds: string[] = []

  if (scope === 'all') {
    const chatIds = await listLocalChatIds()
    if (chatIds.length === 0) {
      return fail('$archiveNoData')
    }
    for (const id of chatIds) {
      const chat = await collectChatSources(id)
      sources.push(...chat.sources)
      counts = addCounts(counts, {
        chats: 1,
        messages: chat.messageCount,
        summaries: chat.summaries,
        attachments: chat.attachments,
      })
    }
    roleIds = await listLocalRoleIds()
  } else {
    if (!chatId) {
      return fail('$archiveNoData')
    }
    const meta = await readChatMeta(chatId)
    if (!meta) {
      return fail('$archiveNoData')
    }
    title = meta.title
    const chat = await collectChatSources(chatId)
    sources.push(...chat.sources)
    counts = addCounts(counts, {
      chats: 1,
      messages: chat.messageCount,
      summaries: chat.summaries,
      attachments: chat.attachments,
    })
    if (meta.roleId) {
      roleIds = [meta.roleId]
    }
  }

  for (const roleId of roleIds) {
    const roleSources = await collectRoleSources(roleId)
    sources.push(...roleSources)
  }
  counts = { ...counts, roles: roleSourcesCount(sources) }
  return { sources, counts, title }
}

/** 角色条目数按包内 roles/{id}/role.json 计（一个角色一份）。 */
const roleSourcesCount = (sources: readonly ArchiveSource[]) =>
  sources.filter((source) => /^roles\/[^/]+\/role\.json$/.test(source.name)).length

const runExport = (scope: PackageScope, chatId?: string): Promise<ExportResult> =>
  enqueueExport(async () => {
    const { sources, counts, title } = await collectSources(scope, chatId)
    const plans = planVolumes(sources)
    const volumes = await hashVolumes(plans)
    const base = exportBaseName(scope, title)
    const createdAt = Date.now()
    const shared = {
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION,
      dataVersion: DATA_VERSION,
      scope,
      createdAt,
      volumeCount: volumes.length,
      counts,
      volumes,
    }
    let totalSize = 0
    let firstPath: string | null = null
    for (const [index, plan] of plans.entries()) {
      const manifest: PackageManifest = { ...shared, volumeIndex: index + 1 }
      const name = volumeFileName(base, index + 1, plans.length)
      const blob = await buildVolumeBlob(JSON.stringify(manifest), plan)
      totalSize += blob.size
      const path = await saveFile(name, blob)
      if (path === null) {
        throw new Error(`Export package was not saved: ${name}`)
      }
      if (index === 0) {
        firstPath = path
      }
    }
    return {
      name: volumeFileName(base, 1, plans.length),
      path: firstPath,
      size: totalSize,
    }
  })

/** 设置页「导出全部」：所有会话 + 所有人设卡 + 记忆卡 + 附件 + 摘要。 */
export const exportAll = (): Promise<ExportResult> => runExport('all')

/** 会话长按「导出」：该会话 + 所属角色的完整人设卡与记忆卡。 */
export const exportSession = (sessionId: string): Promise<ExportResult> =>
  runExport('session', sessionId)
