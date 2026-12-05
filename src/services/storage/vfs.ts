/**
 * 本地文件系统（规格 §4「存储：本地文件（不是 IndexedDB）」）。
 *
 * Android：所有数据存在**外部私有目录** `/storage/emulated/0/Android/data/<pkg>/files/DeepMate`
 * （通过原生 `vfsList/vfsRead/vfsWrite/vfsDelete/vfsStat` 桥读写），文件管理器可见、无需存储权限。
 * 首次从旧版本升级时：
 *   1) 原生把旧的内部目录 `files/DeepMate` 迁到外部目录（原目录有数据且新目录为空时）；
 *   2) JS 把旧版 WebView OPFS 里的数据也搬到外部目录，逐文件校验大小后清空 OPFS，并写 `storage-meta.json` 标记。
 *
 * Web：使用 Origin Private File System（OPFS）；两者都不用时退化为内存文件系统。
 */

export type VfsEntry = {
  name: string
  /** 相对根的路径，例如 `chats/abc/messages.json` */
  path: string
  kind: 'file' | 'directory'
}

type MemoryNode = Map<string, string | Blob | MemoryNode>

type NativeVfsApi = {
  vfsList?: (args: { path: string }) => Promise<{ entries?: { name: string; kind: string }[] }>
  vfsRead?: (args: {
    path: string
    binary?: boolean
  }) => Promise<{ exists?: boolean; text?: string; base64?: string; size?: number }>
  vfsWrite?: (args: {
    path: string
    text?: string
    base64?: string
    append?: boolean
  }) => Promise<{ ok?: boolean; size?: number }>
  vfsDelete?: (args: { path: string }) => Promise<{ ok?: boolean }>
  vfsStat?: (args: { path: string }) => Promise<{
    exists?: boolean
    kind?: string
    size?: number
  }>
  migrateLegacyStorage?: () => Promise<{
    migrated?: boolean
    files?: number
    bytes?: number
    reason?: string
  }>
}

type Mode = 'unset' | 'native' | 'opfs' | 'memory'

let root: FileSystemDirectoryHandle | null = null
let memoryRoot: MemoryNode | null = null
let mode: Mode = 'unset'
let initTask: Promise<void> | null = null
let available = false

const nativePlugin = (): NativeVfsApi | undefined => {
  const global = globalThis as unknown as {
    Capacitor?: { Plugins?: { Remember2Platform?: NativeVfsApi } }
  }
  return global.Capacitor?.Plugins?.Remember2Platform
}

const hasNativeVfs = (): boolean => {
  const plugin = nativePlugin()
  return Boolean(plugin?.vfsList && plugin?.vfsRead && plugin?.vfsWrite && plugin?.vfsDelete)
}

const callNative = async <T>(method: keyof NativeVfsApi, args: Record<string, unknown> = {}): Promise<T> => {
  const plugin = nativePlugin()
  const fn = plugin?.[method]
  if (typeof fn !== 'function') {
    throw new Error('Native storage bridge is not available')
  }
  return (await (fn as (input: Record<string, unknown>) => Promise<T>)(args)) as T
}

/** OPFS 不可用时的说明，交给设置页展示 */
export const isFileSystemAvailable = () => available

const logStorage = (...args: unknown[]) => {
  // eslint-disable-next-line no-console
  console.info(...args)
}

const warnStorage = (...args: unknown[]) => {
  // eslint-disable-next-line no-console
  console.warn(...args)
}

const splitPath = (path: string): string[] =>
  path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== '.')

const joinPath = (base: string, name: string): string => (base ? `${base}/${name}` : name)

/** TS 7 的 DOM 类型区分 Uint8Array<ArrayBufferLike> 与 BufferSource；运行期都是普通字节视图 */
const asBytes = (chunk: Uint8Array): ArrayBufferView<ArrayBuffer> =>
  chunk as unknown as ArrayBufferView<ArrayBuffer>

const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}


const base64ToBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/* ---------------- 外部目录原生桥 ---------------- */

const nativeReadText = async (path: string): Promise<string | null> => {
  const result = await callNative<{ exists?: boolean; text?: string }>('vfsRead', { path })
  return result?.exists && typeof result.text === 'string' ? result.text : null
}

const nativeReadBlob = async (path: string): Promise<Blob | null> => {
  const result = await callNative<{ exists?: boolean; base64?: string }>('vfsRead', {
    path,
    binary: true,
  })
  if (!result?.exists || typeof result.base64 !== 'string') {
    return null
  }
  return new Blob([base64ToBytes(result.base64)])
}

const nativeWriteText = async (path: string, text: string, append = false): Promise<void> => {
  await callNative('vfsWrite', { path, text, append })
}

const nativeWriteBlob = async (path: string, blob: Blob): Promise<void> => {
  if (blob.size === 0) {
    await nativeWriteText(path, '')
    return
  }
  const reader = blob.stream().getReader()
  let first = true
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      await callNative('vfsWrite', {
        path,
        base64: bytesToBase64(value),
        append: !first,
      })
      first = false
    }
  } finally {
    reader.releaseLock()
  }
}

const nativeStat = async (path: string): Promise<{ exists: boolean; kind: string; size: number }> => {
  const result = await callNative<{ exists?: boolean; kind?: string; size?: number }>('vfsStat', {
    path,
  })
  return { exists: result?.exists === true, kind: result?.kind ?? 'none', size: result?.size ?? 0 }
}

const nativeList = async (path: string): Promise<VfsEntry[]> => {
  const result = await callNative<{ entries?: { name: string; kind: string }[] }>('vfsList', {
    path,
  })
  const base = splitPath(path).join('/')
  return (result?.entries ?? []).map((entry) => ({
    name: entry.name,
    path: joinPath(base, entry.name),
    kind: entry.kind === 'directory' ? 'directory' : 'file',
  }))
}

/* ---------------- 旧版 OPFS（Web 端继续使用；Android 首次启动迁移到外部目录） ---------------- */

const openOpfsRoot = async (): Promise<FileSystemDirectoryHandle | null> => {
  try {
    const storage = navigator.storage
    if (storage && typeof storage.getDirectory === 'function') {
      return await storage.getDirectory()
    }
  } catch {
    // 隐私模式或权限策略拒绝
  }
  return null
}

type OpfsFile = { path: string; handle: FileSystemFileHandle }

const collectOpfsFiles = async (
  handle: FileSystemDirectoryHandle,
  base: string,
  files: OpfsFile[]
): Promise<void> => {
  for await (const [name, child] of handle.entries()) {
    const path = joinPath(base, name)
    if (child.kind === 'file') {
      files.push({ path, handle: child as FileSystemFileHandle })
    } else {
      await collectOpfsFiles(child as FileSystemDirectoryHandle, path, files)
    }
  }
}

const clearOpfs = async (handle: FileSystemDirectoryHandle): Promise<void> => {
  const names: string[] = []
  for await (const [name] of handle.entries()) {
    names.push(name)
  }
  for (const name of names) {
    await handle.removeEntry(name, { recursive: true })
  }
}

/**
 * 把旧版 OPFS 数据搬到外部目录：
 * 读每个文件 → 原生写入 → 逐文件校验大小 → 全部通过后清空 OPFS。
 * 失败时保留 OPFS（仍可继续用），下次启动再试。
 */
const migrateOpfsToNative = async (): Promise<boolean> => {
  const opfsRoot = await openOpfsRoot()
  if (!opfsRoot) {
    return true
  }
  const files: OpfsFile[] = []
  await collectOpfsFiles(opfsRoot, '', files)
  if (files.length === 0) {
    return true
  }
  logStorage('[storage] migrating OPFS to external storage:', files.length, 'files')
  let total = 0
  for (const file of files) {
    const blob = await file.handle.getFile()
    total += blob.size
    await nativeWriteBlob(file.path, blob)
    const stat = await nativeStat(file.path)
    if (!stat.exists || stat.size !== blob.size) {
      throw new Error(`migration verify failed: ${file.path} (${stat.size}/${blob.size})`)
    }
  }
  await clearOpfs(opfsRoot)
  logStorage('[storage] migration done:', files.length, 'files,', total, 'bytes')
  return true
}

const getDirectory = async (path: string) => {
  if (!root) {
    throw new Error('File system is not initialized')
  }
  let current = root
  for (const part of splitPath(path)) {
    current = await current.getDirectoryHandle(part, { create: true })
  }
  return current
}

/* ---------------- 内存文件系统（两者都不可用时的退路） ---------------- */

const memoryAt = (parts: string[], create: boolean): MemoryNode | null => {
  let node = memoryRoot
  for (const part of parts) {
    if (!node) {
      return null
    }
    const next = node.get(part)
    if (next instanceof Map) {
      node = next
      continue
    }
    if (next !== undefined) {
      return null
    }
    if (!create) {
      return null
    }
    const created: MemoryNode = new Map()
    node.set(part, created)
    node = created
  }
  return node
}

const memoryWrite = (path: string, value: string | Blob) => {
  const parts = splitPath(path)
  if (parts.length === 0 || !memoryRoot) {
    return
  }
  const parent = memoryAt(parts.slice(0, -1), true)
  parent?.set(parts[parts.length - 1], value)
}

const memoryRead = (path: string) => {
  const parts = splitPath(path)
  if (parts.length === 0 || !memoryRoot) {
    return undefined
  }
  return memoryAt(parts.slice(0, -1), false)?.get(parts[parts.length - 1])
}

/* ---------------- 对外 API ---------------- */

const initNative = async (): Promise<boolean> => {
  const plugin = nativePlugin()
  if (!plugin?.migrateLegacyStorage || !hasNativeVfs()) {
    return false
  }
  const legacy = await callNative<{ migrated?: boolean; files?: number; bytes?: number }>(
    'migrateLegacyStorage'
  ).catch(() => null)
  if (legacy?.migrated) {
    logStorage('[storage] legacy internal directory migrated:', legacy.files, 'files', legacy.bytes, 'bytes')
  }
  const meta = await nativeStat('storage-meta.json')
  if (!meta.exists) {
    try {
      await migrateOpfsToNative()
      await nativeWriteText(
        'storage-meta.json',
        JSON.stringify({ version: 1, migratedAt: Date.now(), root: 'external' })
      )
    } catch (error) {
      warnStorage('[storage] OPFS migration failed, fallback to OPFS:', error)
      return false
    }
  }
  mode = 'native'
  available = true
  return true
}

/** 打开本地文件系统；重复调用复用同一个 Promise。 */
export const initVfs = (): Promise<void> => {
  if (initTask) {
    return initTask
  }
  initTask = (async () => {
    if (await initNative().catch(() => false)) {
      return
    }
    const opfsRoot = await openOpfsRoot()
    if (opfsRoot) {
      root = opfsRoot
      mode = 'opfs'
      available = true
      // 申请持久化，避免系统在空间紧张时清掉数据（规格 §19）。
      await navigator.storage.persist?.().catch(() => false)
      return
    }
    memoryRoot = new Map()
    root = null
    mode = 'memory'
    available = false
  })()
  return initTask
}

/** 重新尝试打开（用户从设置页重试） */
export const retryInitVfs = async (): Promise<boolean> => {
  initTask = null
  root = null
  memoryRoot = null
  mode = 'unset'
  await initVfs()
  return available
}

export const existsVfs = async (path: string): Promise<boolean> => {
  if (mode === 'native') {
    return (await nativeStat(path)).exists
  }
  if (mode === 'memory' || !root) {
    return memoryRead(path) !== undefined
  }
  try {
    const parts = splitPath(path)
    if (parts.length === 0) {
      return true
    }
    await getDirectory(parts.slice(0, -1).join('/')).then((dir) =>
      dir.getFileHandle(parts[parts.length - 1])
    )
    return true
  } catch {
    return false
  }
}

export const readVfsText = async (path: string): Promise<string | null> => {
  if (mode === 'native') {
    try {
      return await nativeReadText(path)
    } catch {
      return null
    }
  }
  if (mode === 'memory' || !root) {
    const value = memoryRead(path)
    return typeof value === 'string' ? value : value instanceof Blob ? await value.text() : null
  }
  try {
    const parts = splitPath(path)
    const dir = await getDirectory(parts.slice(0, -1).join('/'))
    const file = await (await dir.getFileHandle(parts[parts.length - 1])).getFile()
    return await file.text()
  } catch {
    return null
  }
}

export const readVfsBlob = async (path: string): Promise<Blob | null> => {
  if (mode === 'native') {
    try {
      return await nativeReadBlob(path)
    } catch {
      return null
    }
  }
  if (mode === 'memory' || !root) {
    const value = memoryRead(path)
    if (value instanceof Blob) {
      return value
    }
    return typeof value === 'string' ? new Blob([value]) : null
  }
  try {
    const parts = splitPath(path)
    const dir = await getDirectory(parts.slice(0, -1).join('/'))
    return await (await dir.getFileHandle(parts[parts.length - 1])).getFile()
  } catch {
    return null
  }
}

/** 打开一个可读文件（导出、压缩时按块读取，避免整包进内存） */
export const openVfsFile = async (path: string): Promise<File | null> => {
  if (mode === 'native') {
    const blob = await readVfsBlob(path)
    return blob ? new File([blob], splitPath(path).at(-1) ?? 'file') : null
  }
  if (mode === 'memory' || !root) {
    const value = memoryRead(path)
    if (value === undefined) {
      return null
    }
    const part: BlobPart = typeof value === 'string' ? value : value instanceof Blob ? value : ''
    return new File([part], splitPath(path).at(-1) ?? 'file')
  }
  try {
    const parts = splitPath(path)
    const dir = await getDirectory(parts.slice(0, -1).join('/'))
    return await (await dir.getFileHandle(parts[parts.length - 1])).getFile()
  } catch {
    return null
  }
}

export const writeVfsText = async (path: string, text: string): Promise<void> => {
  if (mode === 'native') {
    await nativeWriteText(path, text)
    return
  }
  if (mode === 'memory' || !root) {
    memoryWrite(path, text)
    return
  }
  const parts = splitPath(path)
  const dir = await getDirectory(parts.slice(0, -1).join('/'))
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(text)
  } finally {
    await writable.close()
  }
}

export const writeVfsBlob = async (path: string, blob: Blob): Promise<void> => {
  if (mode === 'native') {
    await nativeWriteBlob(path, blob)
    return
  }
  if (mode === 'memory' || !root) {
    memoryWrite(path, blob)
    return
  }
  const parts = splitPath(path)
  const dir = await getDirectory(parts.slice(0, -1).join('/'))
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(blob)
  } finally {
    await writable.close()
  }
}

/**
 * 流式写入：来源是分块产出的字节（ZIP 导出、图片转码），逐块写入，避免整包进内存。
 */
export const writeVfsStream = async (
  path: string,
  chunks: AsyncIterable<Uint8Array>,
  onAbort?: () => void
): Promise<void> => {
  if (mode === 'native') {
    let index = 0
    for await (const chunk of chunks) {
      const base64 = bytesToBase64(chunk)
      await callNative('vfsWrite', { path, base64, append: index > 0 })
      index += 1
    }
    if (index === 0) {
      await nativeWriteText(path, '')
    }
    void onAbort
    return
  }
  if (mode === 'memory' || !root) {
    const parts: BlobPart[] = []
    for await (const chunk of chunks) {
      parts.push(asBytes(chunk))
    }
    memoryWrite(path, new Blob(parts))
    void onAbort
    return
  }
  const parts = splitPath(path)
  const dir = await getDirectory(parts.slice(0, -1).join('/'))
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true })
  const writable = await handle.createWritable()
  try {
    for await (const chunk of chunks) {
      await writable.write(asBytes(chunk))
    }
  } catch (error) {
    await writable.abort().catch(() => undefined)
    throw error
  }
  await writable.close()
}

export const appendVfsText = async (path: string, text: string): Promise<void> => {
  if (mode === 'native') {
    await nativeWriteText(path, text, true)
    return
  }
  const previous = (await readVfsText(path)) ?? ''
  await writeVfsText(path, previous + text)
}

export const removeVfs = async (path: string): Promise<void> => {
  if (mode === 'native') {
    try {
      await callNative('vfsDelete', { path })
    } catch {
      // 不存在时删除视为成功
    }
    return
  }
  if (mode === 'memory' || !root) {
    const parts = splitPath(path)
    memoryAt(parts.slice(0, -1), false)?.delete(parts[parts.length - 1])
    return
  }
  try {
    const parts = splitPath(path)
    const dir = await getDirectory(parts.slice(0, -1).join('/'))
    await dir.removeEntry(parts[parts.length - 1], { recursive: true })
  } catch {
    // 不存在时删除视为成功
  }
}

export const listVfs = async (path: string): Promise<VfsEntry[]> => {
  if (mode === 'native') {
    try {
      return await nativeList(path)
    } catch {
      return []
    }
  }
  if (mode === 'memory' || !root) {
    const node = splitPath(path).length === 0 ? memoryRoot : memoryAt(splitPath(path), false)
    if (!node) {
      return []
    }
    return [...node.entries()].map(([name, value]) => ({
      name,
      path: splitPath(path).length === 0 ? name : `${splitPath(path).join('/')}/${name}`,
      kind: value instanceof Map ? 'directory' : 'file',
    }))
  }
  try {
    const dir = await getDirectory(path)
    const entries: VfsEntry[] = []
    for await (const [name, handle] of dir.entries()) {
      entries.push({
        name,
        path: splitPath(path).length === 0 ? name : `${splitPath(path).join('/')}/${name}`,
        kind: handle.kind,
      })
    }
    return entries
  } catch {
    return []
  }
}

/** 递归删除目录内容（清空全部数据时用，逐层删除，不加载文件内容） */
export const clearVfsTree = async (path: string): Promise<void> => {
  const entries = await listVfs(path)
  for (const entry of entries) {
    await removeVfs(entry.path)
  }
}

/** 展示给用户的根位置说明（规格 §11.6「存储位置」页顶部） */
export const describeVfsRoot = (): string => {
  if (mode === 'native') {
    return '本机外部存储 · DeepMate'
  }
  if (mode === 'memory') {
    return '内存（本次会话有效，刷新后清空）'
  }
  return `${location.origin} · OPFS 根目录`
}

/** 统计目录占用字节数，分块遍历，不读入内容 */
export const measureVfsTree = async (path: string): Promise<{ files: number; bytes: number }> => {
  let files = 0
  let bytes = 0
  const walk = async (current: string) => {
    const entries = await listVfs(current)
    for (const entry of entries) {
      if (entry.kind === 'directory') {
        await walk(entry.path)
      } else {
        files += 1
        if (mode === 'native') {
          bytes += (await nativeStat(entry.path)).size
        } else {
          const handle = await openVfsFile(entry.path)
          bytes += handle?.size ?? 0
        }
      }
    }
  }
  await walk(path)
  return { files, bytes }
}
