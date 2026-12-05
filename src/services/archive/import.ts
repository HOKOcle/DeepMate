/**
 * 导入导出包（规格 §12.2）。
 *
 * 流程：校验 manifest（格式/版本/总卷数/每卷 CRC32）→ 全部解压到 staging/package/{importId}/
 * → 校验包内结构 → 处理人设卡与会话冲突后合并。缺卷、换卷、字节损坏都会在写正式目录之前终止，
 * 不会出现「只导入了一半」的状态。
 *
 * 人设卡冲突（规格 §12.2 表格）：
 * - ID 相同、内容相同：跳过（保留本机，包内会话归到本机角色）；
 * - ID 相同、内容不同 / ID 不同、名字相同：询问保留本机 / 使用包内 / 两者都留；
 *   「两者都留」自动生成新 ID，名字加 (2)；
 * - 默认保留本机（由 UI 决定默认值，这里只按回调结果执行）。
 * 会话重复：询问覆盖 / 另存一份；另存时重新生成会话 ID、附件 ID 并改写引用。
 */
import { createId } from '../../utils/id.js'
import { useChatStore } from '../chat/store.js'
import * as db from '../chat/db.js'
import { BackupError, fail } from '../chat/history/errors.js'
import {
  ArchiveError,
  isZipFile,
  readArchive,
  skipEntry,
  type ArchiveEntry,
} from '../chat/history/zipReader.js'
import type { Role } from '../companion/types.js'
import { loadRoles, uniqueRoleName, useRoles } from '../roles/roles.js'
import {
  attachmentsDir,
  avatarPath,
  cardsPath,
  chatDir,
  chatPath,
  DATA_VERSION,
  messagesPath,
  roleDir,
  rolePath,
  statePath,
  summariesDir,
} from '../storage/paths.js'
import {
  clearVfsTree,
  existsVfs,
  listVfs,
  openVfsFile,
  readVfsText,
  removeVfs,
  writeVfsStream,
  writeVfsText,
} from '../storage/vfs.js'
import { Crc32 } from './checksum.js'
import { readPackageManifest, sameVolumeList } from './manifest.js'
import {
  PACKAGE_FORMAT,
  PACKAGE_MANIFEST,
  PACKAGE_VERSION,
  stagingPackageContainer,
  stagingPackageRoot,
} from './paths.js'
import type {
  PackageCounts,
  PackageImportHandlers,
  PackageImportProgress,
  PackageImportResult,
  PackageManifest,
} from './types.js'

/** ui-settings 直接 import 本模块时用到的类型（与 types.ts 保持同一份定义）。 */
export type {
  PackageImportHandlers,
  PackageImportResult,
  RoleConflict,
  RoleConflictChoice,
  SessionConflict,
  SessionConflictChoice,
} from './types.js'

/* ---------------- 分卷校验 ---------------- */

type PreparedVolume = { index: number; file: File; manifest: PackageManifest }

const readJsonEntry = async (entry: ArchiveEntry): Promise<unknown> => {
  const decoder = new TextDecoder('utf-8')
  let text = ''
  for await (const chunk of entry.stream) {
    text += decoder.decode(chunk, { stream: true })
  }
  text += decoder.decode()
  try {
    return JSON.parse(text)
  } catch {
    return fail('backupInvalidJson')
  }
}

const readFirstManifest = async (file: File): Promise<PackageManifest> => {
  if (!(await isZipFile(file))) {
    return fail('$archiveUnrecognizedPackage')
  }
  try {
    for await (const entry of readArchive(file)) {
      if (entry.path !== PACKAGE_MANIFEST) {
        return fail('$archiveUnrecognizedPackage')
      }
      const manifest = readPackageManifest(await readJsonEntry(entry))
      if (!manifest || manifest.format !== PACKAGE_FORMAT) {
        return fail('$archiveUnrecognizedPackage')
      }
      if (manifest.version > PACKAGE_VERSION) {
        return fail('backupNewerVersion')
      }
      if (manifest.version !== PACKAGE_VERSION) {
        return fail('backupInvalidVersion')
      }
      return manifest
    }
    return fail('$archiveUnrecognizedPackage')
  } catch (error) {
    throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
  }
}

const prepareVolumes = async (files: readonly File[]): Promise<PreparedVolume[]> => {
  if (files.length === 0) {
    return fail('$archiveUnrecognizedPackage')
  }
  const prepared: PreparedVolume[] = []
  for (const file of files) {
    const manifest = await readFirstManifest(file)
    prepared.push({ index: manifest.volumeIndex, file, manifest })
  }
  prepared.sort((left, right) => left.index - right.index)
  const reference = prepared[0].manifest
  const indexes = new Set<number>()
  for (const item of prepared) {
    if (indexes.has(item.index)) {
      return fail('$archiveVolumeInvalid')
    }
    indexes.add(item.index)
    if (
      item.manifest.volumeCount !== reference.volumeCount ||
      item.manifest.scope !== reference.scope ||
      item.manifest.format !== reference.format ||
      !sameVolumeList(item.manifest.volumes, reference.volumes) ||
      item.manifest.dataVersion !== reference.dataVersion
    ) {
      return fail('$archiveVolumeInvalid')
    }
  }
  if (prepared.length !== reference.volumeCount) {
    return fail('$archiveMissingVolumes')
  }
  for (let index = 1; index <= reference.volumeCount; index += 1) {
    if (!indexes.has(index)) {
      return fail('$archiveMissingVolumes')
    }
  }
  return prepared
}

/* ---------------- 解压到暂存 ---------------- */

const PAYLOAD_PATTERN =
  /^(?:chats\/[^/]+\/(?:chat\.json|messages\.json|summaries\/[^/]+\.json|att\/[^/]+)|roles\/[^/]+\/(?:role\.json|cards\.json|state\.json|avatar))$/

const stageEntry = async (
  target: string,
  entry: ArchiveEntry,
  checksum: Crc32
): Promise<number> => {
  let size = 0
  const chunks = async function* (): AsyncGenerator<Uint8Array> {
    for await (const chunk of entry.stream) {
      checksum.update(chunk)
      size += chunk.length
      yield chunk
    }
  }
  await writeVfsStream(target, chunks())
  return size
}

const extractVolumes = async (
  prepared: readonly PreparedVolume[],
  stagingRoot: string,
  onProgress: PackageImportProgress
): Promise<void> => {
  const reference = prepared[0].manifest
  const total = reference.volumes.reduce((sum, volume) => sum + volume.entries, 0)
  let processed = 0
  const seen = new Set<string>()
  // 进度回调按条目计数，但不必每条都触发界面重绘。
  let lastReported = 0
  onProgress(0, total)
  for (const item of prepared) {
    const expected = reference.volumes[item.index - 1]
    const checksum = new Crc32()
    let size = 0
    let entries = 0
    let manifestSeen = false
    try {
      for await (const entry of readArchive(item.file)) {
        if (!manifestSeen) {
          if (entry.path !== PACKAGE_MANIFEST) {
            return fail('$archiveUnrecognizedPackage')
          }
          manifestSeen = true
          await skipEntry(entry)
          continue
        }
        if (!PAYLOAD_PATTERN.test(entry.path)) {
          return fail('backupIncomplete')
        }
        if (seen.has(entry.path)) {
          return fail('backupIncomplete')
        }
        seen.add(entry.path)
        entries += 1
        const staged = await stageEntry(`${stagingRoot}/${entry.path}`, entry, checksum)
        size += staged
        processed += 1
        if (processed - lastReported >= 16 || processed === total) {
          lastReported = processed
          onProgress(processed, total)
        }
      }
    } catch (error) {
      throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
    }
    if (
      !manifestSeen ||
      entries !== expected.entries ||
      size !== expected.size ||
      checksum.hex !== expected.crc32
    ) {
      return fail('$archiveVolumeInvalid')
    }
  }
  if (processed !== total) {
    return fail('$archiveVolumeInvalid')
  }
}

/* ---------------- 暂存内容解析与校验 ---------------- */

type StagedRole = {
  id: string
  name: string
  path: string
}

type StagedChat = {
  id: string
  /** 包内角色 ID（合并时映射到本机角色） */
  roleId: string
  title: string
  path: string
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

const readStagedRoles = async (stagingRoot: string): Promise<StagedRole[]> => {
  const roles: StagedRole[] = []
  for (const entry of await listVfs(`${stagingRoot}/roles`)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const role = parseObject(await readVfsText(`${entry.path}/role.json`))
    if (!role || typeof role.name !== 'string') {
      return fail('backupIncomplete')
    }
    roles.push({ id: entry.name, name: role.name, path: entry.path })
  }
  return roles
}

const readStagedChats = async (stagingRoot: string): Promise<StagedChat[]> => {
  const chats: StagedChat[] = []
  for (const entry of await listVfs(`${stagingRoot}/chats`)) {
    if (entry.kind !== 'directory') {
      continue
    }
    const chatText = await readVfsText(`${entry.path}/chat.json`)
    const messagesText = await readVfsText(`${entry.path}/messages.json`)
    const chat = parseObject(chatText)
    const messages = parseObject(messagesText)
    if (!chat || !messages || !Array.isArray(messages.messages)) {
      return fail('backupIncomplete')
    }
    if (chat.id !== entry.name || messages.chatId !== entry.name) {
      return fail('backupIncomplete')
    }
    chats.push({
      id: entry.name,
      roleId: typeof chat.roleId === 'string' ? chat.roleId : '',
      title: typeof chat.title === 'string' ? chat.title : '',
      path: entry.path,
    })
  }
  return chats
}

const validateStaged = async (
  counts: PackageCounts,
  roles: readonly StagedRole[],
  chats: readonly StagedChat[]
): Promise<void> => {
  let messages = 0
  let summaries = 0
  let attachments = 0
  for (const chat of chats) {
    const parsed = parseObject(await readVfsText(`${chat.path}/messages.json`))
    const list = parsed?.messages
    if (!Array.isArray(list)) {
      return fail('backupIncomplete')
    }
    messages += list.length
    summaries += (await listVfs(`${chat.path}/summaries`)).filter(
      (item) => item.kind === 'file'
    ).length
    attachments += (await listVfs(`${chat.path}/att`)).filter((item) => item.kind === 'file')
      .length
  }
  if (
    counts.chats !== chats.length ||
    counts.roles !== roles.length ||
    counts.messages !== messages ||
    counts.summaries !== summaries ||
    counts.attachments !== attachments
  ) {
    return fail('$archiveVolumeInvalid')
  }
}

/* ---------------- 人设卡冲突 ---------------- */

const roleContentEqual = (local: Role, incoming: Record<string, unknown>): boolean => {
  const sameArray = (value: unknown, existing: readonly string[]) =>
    Array.isArray(value) &&
    value.length === existing.length &&
    value.every((item, index) => item === existing[index])
  return (
    local.name === incoming.name &&
    local.gender === (incoming.gender ?? '') &&
    local.persona === (incoming.persona ?? '') &&
    local.tone === (incoming.tone ?? '') &&
    local.savesAs === (incoming.savesAs ?? '') &&
    sameArray(incoming.willSay, local.willSay) &&
    sameArray(incoming.wontSay, local.wontSay) &&
    local.opening === (incoming.opening ?? '') &&
    local.autoMemory === (incoming.autoMemory === undefined ? true : incoming.autoMemory === true)
  )
}

type RolePlan = {
  sourceId: string
  targetId: string
  name: string
  replace: boolean
}

const planRoles = async (
  stagedRoles: readonly StagedRole[],
  handlers: PackageImportHandlers
): Promise<{
  roleMap: Map<string, string>
  plans: RolePlan[]
  renamed: number
  skipped: number
}> => {
  const roleMap = new Map<string, string>()
  const plans: RolePlan[] = []
  let renamed = 0
  let skipped = 0
  const local = useRoles.getState().roles
  const byId = new Map(local.map((role) => [role.id, role]))
  const byName = new Map(local.map((role) => [role.name, role]))
  for (const incoming of stagedRoles) {
    const record = await readVfsText(`${incoming.path}/role.json`)
    const value = parseObject(record)
    if (!value) {
      return fail('backupIncomplete')
    }
    const idMatch = byId.get(incoming.id)
    if (idMatch) {
      if (roleContentEqual(idMatch, value)) {
        roleMap.set(incoming.id, idMatch.id)
        skipped += 1
        continue
      }
      const choice = await handlers.onRoleConflict({
        kind: 'sameIdDifferentContent',
        incomingName: incoming.name,
        existingId: idMatch.id,
      })
      if (choice === 'keepLocal') {
        roleMap.set(incoming.id, idMatch.id)
        skipped += 1
        continue
      }
      if (choice === 'usePackage') {
        roleMap.set(incoming.id, idMatch.id)
        plans.push({
          sourceId: incoming.id,
          targetId: idMatch.id,
          name: incoming.name,
          replace: true,
        })
        continue
      }
      const targetId = createId()
      const name = uniqueRoleName(incoming.name)
      roleMap.set(incoming.id, targetId)
      plans.push({ sourceId: incoming.id, targetId, name, replace: false })
      renamed += 1
      continue
    }
    const nameMatch = byName.get(incoming.name)
    if (nameMatch) {
      const choice = await handlers.onRoleConflict({
        kind: 'sameNameDifferentId',
        incomingName: incoming.name,
        existingId: nameMatch.id,
      })
      if (choice === 'keepLocal') {
        roleMap.set(incoming.id, nameMatch.id)
        skipped += 1
        continue
      }
      if (choice === 'usePackage') {
        roleMap.set(incoming.id, nameMatch.id)
        plans.push({
          sourceId: incoming.id,
          targetId: nameMatch.id,
          name: incoming.name,
          replace: true,
        })
        continue
      }
      const targetId = createId()
      const name = uniqueRoleName(incoming.name)
      roleMap.set(incoming.id, targetId)
      plans.push({ sourceId: incoming.id, targetId, name, replace: false })
      renamed += 1
      continue
    }
    roleMap.set(incoming.id, incoming.id)
    plans.push({ sourceId: incoming.id, targetId: incoming.id, name: incoming.name, replace: false })
  }
  return { roleMap, plans, renamed, skipped }
}

const patchRoleFile = (text: string | null, plan: RolePlan): string | null => {
  const value = parseObject(text)
  if (!value) {
    return null
  }
  return JSON.stringify({ ...value, id: plan.targetId, name: plan.name })
}

const patchCardsFile = (text: string | null, roleId: string): string | null => {
  const value = parseObject(text)
  if (!value) {
    return null
  }
  const cards = Array.isArray(value.cards) ? value.cards : []
  return JSON.stringify({
    ...value,
    cards: cards.map((card) =>
      typeof card === 'object' && card !== null ? { ...card, roleId } : card
    ),
  })
}

const copyVfsFile = async (from: string, to: string): Promise<void> => {
  const file = await openVfsFile(from)
  if (!file) {
    return fail('backupIncomplete')
  }
  const reader = file.stream().getReader()
  const chunks = async function* (): AsyncGenerator<Uint8Array> {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          return
        }
        yield value
      }
    } finally {
      reader.releaseLock()
    }
  }
  await writeVfsStream(to, chunks())
}

const applyRolePlans = async (
  stagingRoot: string,
  plans: readonly RolePlan[]
): Promise<void> => {
  for (const plan of plans) {
    const sourceRoot = `${stagingRoot}/roles/${plan.sourceId}`
    const targetRoot = roleDir(plan.targetId)
    if (plan.replace) {
      await removeVfs(targetRoot)
    }
    const role = patchRoleFile(await readVfsText(`${sourceRoot}/role.json`), plan)
    if (role === null) {
      return fail('backupIncomplete')
    }
    await writeVfsText(rolePath(plan.targetId), role)
    const cards = patchCardsFile(await readVfsText(`${sourceRoot}/cards.json`), plan.targetId)
    if (cards !== null) {
      await writeVfsText(cardsPath(plan.targetId), cards)
    }
    const state = await readVfsText(`${sourceRoot}/state.json`)
    if (state !== null) {
      await writeVfsText(statePath(plan.targetId), state)
    }
    if (await existsVfs(`${sourceRoot}/avatar`)) {
      await copyVfsFile(`${sourceRoot}/avatar`, avatarPath(plan.targetId))
    }
  }
}

/* ---------------- 会话合并 ---------------- */

type ChatMergeResult = {
  sessions: number
  renamed: number
  created: string[]
}

const mergeChats = async (
  stagedChats: readonly StagedChat[],
  roleMap: Map<string, string>,
  fallbackRoleId: string,
  handlers: PackageImportHandlers
): Promise<ChatMergeResult> => {
  const created: string[] = []
  let sessions = 0
  let renamed = 0
  for (const staged of stagedChats) {
    const roleId = roleMap.get(staged.roleId) ?? fallbackRoleId
    if (!roleId) {
      return fail('backupIncomplete')
    }
    const exists = await existsVfs(chatPath(staged.id))
    let targetId = staged.id
    let duplicate = false
    if (exists) {
      const choice = await handlers.onSessionConflict({
        sessionId: staged.id,
        title: staged.title,
      })
      if (choice === 'overwrite') {
        await removeVfs(chatDir(staged.id))
      } else {
        targetId = createId()
        duplicate = true
        renamed += 1
      }
    }
    const attachmentIds = new Map<string, string>()
    const stagedAttachments = (await listVfs(`${staged.path}/att`)).filter(
      (item) => item.kind === 'file'
    )
    for (const item of stagedAttachments) {
      // meta.json 与 .thumb 是附件保留策略的派生数据：另存一份时文件 ID 会变，
      // 这两类文件里的引用会失效，直接跳过让保留任务下次重建；覆盖导入则原样保留。
      const auxiliary = item.name === 'meta.json' || item.name.endsWith('.thumb')
      if (duplicate && auxiliary) {
        continue
      }
      const fileId = duplicate ? createId() : item.name
      attachmentIds.set(item.name, fileId)
      await copyVfsFile(item.path, `${attachmentsDir(targetId)}/${fileId}`)
    }

    const chat = parseObject(await readVfsText(`${staged.path}/chat.json`))
    if (!chat) {
      return fail('backupIncomplete')
    }
    const nextChat = { ...chat, id: targetId, roleId }
    await writeVfsText(chatPath(targetId), JSON.stringify(nextChat))

    const messages = parseObject(await readVfsText(`${staged.path}/messages.json`))
    if (!messages || !Array.isArray(messages.messages)) {
      return fail('backupIncomplete')
    }
    const nextMessages = messages.messages.map((message) => {
      if (typeof message !== 'object' || message === null) {
        return message
      }
      const record = message as Record<string, unknown>
      const attachments = Array.isArray(record.attachments)
        ? record.attachments.map((file) => {
            if (typeof file !== 'object' || file === null) {
              return file
            }
            const attachment = file as Record<string, unknown>
            const id = typeof attachment.id === 'string' ? attachment.id : ''
            return { ...attachment, id: attachmentIds.get(id) ?? id }
          })
        : record.attachments
      return { ...record, chatId: targetId, attachments }
    })
    await writeVfsText(messagesPath(targetId), JSON.stringify({ ...messages, chatId: targetId, messages: nextMessages }))

    for (const summary of await listVfs(`${staged.path}/summaries`)) {
      if (summary.kind !== 'file') {
        continue
      }
      const value = parseObject(await readVfsText(summary.path))
      if (!value) {
        return fail('backupIncomplete')
      }
      const patched = { ...value, chatId: targetId }
      await writeVfsText(`${summariesDir(targetId)}/${summary.name}`, JSON.stringify(patched))
    }

    created.push(chatDir(targetId))
    sessions += 1
  }
  return { sessions, renamed, created }
}

/* ---------------- 对外入口 ---------------- */

const refreshStores = async (touchedChatIds: readonly string[]): Promise<void> => {
  await loadRoles()
  const touched = new Set(touchedChatIds)
  const state = useChatStore.getState()
  const sessionCache = Object.fromEntries(
    Object.entries(state.sessionCache).filter(([id]) => !touched.has(id))
  )
  const sessions = await db.loadSessionSummaries()
  const sorted = [...sessions].sort((left, right) => right.updatedAt - left.updatedAt)
  useChatStore.setState({ ready: true, sessions: sorted, sessionCache })
}

/**
 * 导入一个分卷包；多卷包请用 importPackageVolumes 一次选中全部卷。
 * 冲突由 handlers 决定；导入期间不写正式目录，校验全部通过后才合并。
 */
export const importPackage = (
  file: File,
  handlers: PackageImportHandlers,
  onProgress: PackageImportProgress
): Promise<PackageImportResult> => importPackageVolumes([file], handlers, onProgress)

/** 导入串行化：两个导入同时合并会互相覆盖会话目录，排队执行。 */
let importQueue: Promise<unknown> = Promise.resolve()
const enqueueImport = <T>(task: () => Promise<T>): Promise<T> => {
  const next = importQueue.then(task, task)
  importQueue = next.catch(() => undefined)
  return next
}

/** 多卷导入：files 顺序不限，按每卷 manifest 的 volumeIndex 排序并校验完整性。 */
const runImportPackage = async (
  files: readonly File[],
  handlers: PackageImportHandlers,
  onProgress: PackageImportProgress
): Promise<PackageImportResult> => {
  const prepared = await prepareVolumes(files)
  const reference = prepared[0].manifest
  // 包来自更新版本的数据格式时拒绝；更旧的版本由 storage/records 读入时逐级迁移。
  if (reference.dataVersion > DATA_VERSION) {
    return fail('backupNewerVersion')
  }
  const importId = createId()
  const stagingRoot = stagingPackageRoot(importId)
  // 上次异常退出遗留的暂存先清掉；这里已排队，不会踩到别的导入。
  await clearVfsTree(stagingPackageContainer)
  await removeVfs(stagingRoot)
  const createdChats: string[] = []
  const createdRoles: string[] = []
  try {
    await extractVolumes(prepared, stagingRoot, onProgress)
    const roles = await readStagedRoles(stagingRoot)
    const chats = await readStagedChats(stagingRoot)
    await validateStaged(reference.counts, roles, chats)

    const rolePlan = await planRoles(roles, handlers)
    for (const plan of rolePlan.plans) {
      if (!plan.replace) {
        createdRoles.push(plan.targetId)
      }
    }
    await applyRolePlans(stagingRoot, rolePlan.plans)
    await loadRoles()

    const fallbackRoleId = useRoles.getState().roles[0]?.id ?? ''
    const merged = await mergeChats(chats, rolePlan.roleMap, fallbackRoleId, handlers)
    createdChats.push(...merged.created)

    // 被覆盖或另存的会话详情缓存全部失效；会话列表用磁盘最新数据重建。
    await refreshStores(chats.map((chat) => chat.id))
    return {
      sessions: merged.sessions,
      roles: rolePlan.plans.length,
      renamed: rolePlan.renamed + merged.renamed,
      skipped: rolePlan.skipped,
    }
  } catch (error) {
    // 失败时撤掉本次新建的目录，覆盖过的旧目录无法还原（见实现报告）。
    for (const path of createdChats) {
      await removeVfs(path)
    }
    for (const roleId of createdRoles) {
      await removeVfs(roleDir(roleId))
    }
    throw error
  } finally {
    await removeVfs(stagingRoot)
  }
}

/** 多卷导入（对外）：排队后执行「校验 → 暂存 → 合并」。 */
export const importPackageVolumes = (
  files: readonly File[],
  handlers: PackageImportHandlers,
  onProgress: PackageImportProgress
): Promise<PackageImportResult> =>
  enqueueImport(() => runImportPackage(files, handlers, onProgress))

/** 供 UI 在导入前判断是否需要多选全部卷：返回包的总卷数（无法识别时返回 0）。 */
export const packageVolumeCount = async (file: File): Promise<number> => {
  const manifest = await readFirstManifest(file)
  return manifest.volumeCount
}

/** 读取单个分卷的 manifest（UI 展示范围/条数用）。 */
export const packageManifest = async (file: File): Promise<PackageManifest> =>
  readFirstManifest(file)
