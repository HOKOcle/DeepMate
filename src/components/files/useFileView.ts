import { useEffect, useState } from 'react'
import { getFileViewType } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import { useAttachmentEpoch } from '../../services/chat/attachmentSync.js'

/**
 * 图片格式嗅探：有些来源（Android 相机/相册、第三方文件选择器）给的文件名没有扩展名或
 * 扩展名与实际内容不符（例如 HEIC、JPEG 共用名字），只靠后缀判断会显示成文件卡片甚至「无法预览」。
 * 这里按魔数判断前 16 字节，后缀只作为兜底。
 */
const sniffImageType = (bytes: Uint8Array): string => {
  const at = (offset: number, values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value)
  if (bytes.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png'
  }
  if (bytes.length >= 3 && at(0, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6 && (at(0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || at(0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))) {
    return 'image/gif'
  }
  if (bytes.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) {
    return 'image/webp'
  }
  if (bytes.length >= 12 && at(4, [0x66, 0x74, 0x79, 0x70]) && at(8, [0x61, 0x76, 0x69, 0x66])) {
    return 'image/avif'
  }
  if (bytes.length >= 12 && at(4, [0x66, 0x74, 0x79, 0x70]) && (at(8, [0x68, 0x65, 0x69, 0x63]) || at(8, [0x68, 0x65, 0x69, 0x78]) || at(8, [0x6d, 0x69, 0x66, 0x31]))) {
    return 'image/heic'
  }
  if (bytes.length >= 2 && at(0, [0x42, 0x4d])) {
    return 'image/bmp'
  }
  if (bytes.length >= 2 && (at(0, [0x49, 0x49]) || at(0, [0x4d, 0x4d]))) {
    return 'image/tiff'
  }
  return ''
}

const createViewUrl = (original: Blob, type: string) => {
  const blob = original.slice(0, original.size, type || 'application/octet-stream')
  if (type !== 'image/svg+xml') {
    return URL.createObjectURL(blob)
  }
  // SVG 缩略图用 data: 地址，单独打开图片时也与应用隔离。
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * 解析展示类型：后缀 → 文件自带 MIME → 字节魔数，依次兜底。
 * 返回的 `type` 会作为 `<img>` blob 的 MIME，避免 Android WebView 因 MIME 不对而显示成「已损坏」。
 */
const resolveView = async (blob: Blob, name: string): Promise<{ type: string; image: boolean }> => {
  const declared = getFileViewType(name)
  const head = await blob.slice(0, 16).arrayBuffer()
  const sniffed = sniffImageType(new Uint8Array(head))
  const type = declared || sniffed || (blob.type.startsWith('image/') ? blob.type : '')
  return { type, image: type.startsWith('image/') }
}

/** 草稿传 File，已发送的附件传 IndexedDB/OPFS 原件 ID。 */
export const useFileView = (source: File | string, name: string) => {
  // 附件落盘完成后 epoch+1：重新从 OPFS 读取，用新生成的 blob URL 替换发送时用暂存 Blob 生成的 URL
  const epoch = useAttachmentEpoch((state) => state.epoch)
  const [state, setState] = useState<{
    source: File | string
    type: string
    image: boolean
    url: string | null
  }>()
  useEffect(() => {
    let active = true
    const original = typeof source === 'string' ? loadFile(source) : Promise.resolve(source)
    const pending = original
      .then(async (blob) => {
        if (!blob) {
          return null
        }
        const view = await resolveView(blob, name)
        const url = await createViewUrl(blob, view.type)
        return { ...view, url }
      })
      .catch(() => null)
    void pending.then((view) => {
      if (active) {
        setState({
          source,
          type: view?.type ?? '',
          image: view?.image ?? false,
          url: view?.url ?? null,
        })
      }
    })
    return () => {
      active = false
      void pending.then((view) => {
        const url = view?.url
        if (url?.startsWith('blob:')) {
          // 延迟回收：effect 重跑（暂存 Blob → 存储 Blob）时，<img> 可能还短暂指向旧 URL，
          // 立刻 revoke 会让它报错并显示成「已损坏」；等新 URL 生效后再回收。
          window.setTimeout(() => URL.revokeObjectURL(url), 1500)
        }
      })
    }
  }, [source, name, epoch])

  const current = state?.source === source ? state : undefined
  const url = current?.url ?? null
  const image = current?.image ?? false
  const type = current?.type ?? ''
  const openInTab = type === 'application/pdf' || (image && type !== 'image/svg+xml')
  const action = openInTab ? { target: '_blank', rel: 'noreferrer' } : { download: name }
  return { url, image, link: url ? { href: url, ...action } : undefined }
}
