/**
 * 本地文件系统（规格 §4「存储：本地文件（不是 IndexedDB）」）。
 *
 * Web / Android WebView 使用 Origin Private File System（OPFS）：它是一个真实的目录树，
 * 与规格里的 roles/ chats/ settings.json 一一对应，可以用 FileSystemDirectoryHandle 逐层读写、
 * 也可以 createWritable() 边写边落盘（导出、压缩、提炼都靠它避免整包进内存）。
 *
 * OPFS 不可用（老 WebView、非安全上下文）时退化为内存文件系统，并在设置页明确提示：
 * 本次会话的数据不落盘。这是规格允许范围内最保守的做法，不退回 IndexedDB。
 */

export type VfsEntry = {
  name: string
  /** 相对根的路径，例如 `chats/abc/messages.json` */
  path: string
  kind: 'file' | 'directory'
}

type MemoryNode = Map<string, string | Blob | MemoryNode>

let root: FileSystemDirectoryHandle | null = null
let memoryRoot: MemoryNode | null = null
let initTask: Promise<void> | null = null
let available = false

/** OPFS 不可用时的说明，交给设置页展示 */
export const isFileSystemAvailable = () => available

const splitPath = (path: string): string[] =>
  path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== '.')

/** TS 7 的 DOM 类型区分 Uint8Array<ArrayBufferLike> 与 BufferSource；运行期都是普通字节视图 */
const asBytes = (chunk: Uint8Array): ArrayBufferView<ArrayBuffer> =>
  chunk as unknown as ArrayBufferView<ArrayBuffer>

/** 逐段创建目录；已存在的目录直接复用 */
const ensureDirectory = async (handle: FileSystemDirectoryHandle, parts: string[]) => {
  let current = handle
  for (const part of parts) {
    current = await current.getDirectoryHandle(part, { create: true })
  }
  return current
}

const getDirectory = async (path: string) => {
  if (!root) {
    throw new Error('File system is not initialized')
  }
  return ensureDirectory(root, splitPath(path))
}

/* ---------------- 内存文件系统（OPFS 不可用时的退路） ---------------- */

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

/** 打开本地文件系统；重复调用复用同一个 Promise。 */
export const initVfs = (): Promise<void> => {
  if (initTask) {
    return initTask
  }
  initTask = (async () => {
    try {
      const storage = navigator.storage
      if (storage && typeof storage.getDirectory === 'function') {
        root = await storage.getDirectory()
        available = true
        // 申请持久化，避免系统在空间紧张时清掉数据（规格 §19）。
        await storage.persist?.().catch(() => false)
        return
      }
    } catch {
      // 隐私模式或权限策略拒绝时改用内存文件系统。
    }
    memoryRoot = new Map()
    root = null
    available = false
    initTask = null
  })()
  return initTask
}

/** 重新尝试打开（用户从设置页重试） */
export const retryInitVfs = async (): Promise<boolean> => {
  initTask = null
  root = null
  memoryRoot = null
  await initVfs()
  return available
}

export const existsVfs = async (path: string): Promise<boolean> => {
  if (!root) {
    const value = memoryRead(path)
    return value !== undefined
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
  if (!root) {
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
  if (!root) {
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
  if (!root) {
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
  if (!root) {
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
  if (!root) {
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
 * 流式写入：来源是分块产出的字节（ZIP 导出、图片转码），逐块写进 createWritable，
 * 内存里同一时间只有一块。写入中断时 close() 会丢弃未完成的内容。
 */
export const writeVfsStream = async (
  path: string,
  chunks: AsyncIterable<Uint8Array>,
  onAbort?: () => void
): Promise<void> => {
  if (!root) {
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
      // 每块单独 write，writable 内部按顺序落盘，不累积成整包
      await writable.write(asBytes(chunk))
    }
  } catch (error) {
    await writable.abort().catch(() => undefined)
    throw error
  }
  await writable.close()
}

export const appendVfsText = async (path: string, text: string): Promise<void> => {
  const previous = (await readVfsText(path)) ?? ''
  await writeVfsText(path, previous + text)
}

export const removeVfs = async (path: string): Promise<void> => {
  if (!root) {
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
  if (!root) {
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
  if (!root) {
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
        const handle = await openVfsFile(entry.path)
        bytes += handle?.size ?? 0
      }
    }
  }
  await walk(path)
  return { files, bytes }
}
