/**
 * 导出时把 VFS 里的文件包装成「可重复打开的流式来源」。
 *
 * 分两遍处理：
 * 1) 先读一遍算每个分卷的 CRC32 与字节数（写入前先算校验，规格 §12.1）；
 * 2) 再读一遍写进 ZIP。两次都用 `openVfsFile` 重新打开，内容不会整块进内存。
 */
import { openVfsFile } from '../storage/vfs.js'

/** 导出包里的一个文件：name 为包内路径；open 每次返回新的 Blob/File 用于流式读取。 */
export type ArchiveSource = {
  name: string
  size: number
  open: () => Promise<Blob | null>
}

/** 文本条目（JSON）：体积小，直接生成 Blob，大小与内容在导出期间固定。 */
export const textSource = (
  name: string,
  text: string,
  type = 'application/json'
): ArchiveSource => {
  const bytes = new TextEncoder().encode(text)
  return {
    name,
    size: bytes.byteLength,
    open: async () => new Blob([bytes], { type }),
  }
}

/** VFS 文件条目：每次 open 重新取 File，导出期间文件被改会由大小校验发现。 */
export const fileSource = async (name: string, path: string): Promise<ArchiveSource | null> => {
  const file = await openVfsFile(path)
  if (!file) {
    return null
  }
  return {
    name,
    size: file.size,
    open: () => openVfsFile(path),
  }
}
