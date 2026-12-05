/**
 * 附件图片处理（规格 §13）：解码前尽量先缩放、用完立即释放。
 *
 * - 已知当前尺寸时，`createImageBitmap(blob, { resizeWidth, resizeHeight })` 让浏览器在解码阶段
 *   直接缩到目标尺寸，避免大图整块进内存；
 * - 未知尺寸时只解码一次拿原图尺寸，再按比例缩放；
 * - 输出统一重编码为 JPEG（透明图先铺白底），`bitmap.close()`、canvas 归零，逐个文件处理。
 */

export type ResizedImage = {
  blob: Blob
  width: number
  height: number
  /** 处理前的实际像素尺寸（记录到 meta，供下次按比例缩放） */
  originalWidth: number
  originalHeight: number
}

export const canProcessImages = (): boolean =>
  typeof createImageBitmap === 'function' &&
  (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')

const decodeBitmap = async (blob: Blob): Promise<ImageBitmap | null> => {
  try {
    return await createImageBitmap(blob)
  } catch {
    return null
  }
}

const decodeResized = async (
  blob: Blob,
  width: number,
  height: number
): Promise<ImageBitmap | null> => {
  try {
    return await createImageBitmap(blob, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'medium',
    })
  } catch {
    return null
  }
}

type AnyContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const paint = (ctx: AnyContext, bitmap: ImageBitmap, width: number, height: number) => {
  // JPEG 不支持透明：先铺白底，避免 PNG 透明区域变黑。
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bitmap, 0, 0, width, height)
}

const encode = async (
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number
): Promise<Blob | null> => {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) {
      return null
    }
    paint(context, bitmap, width, height)
    try {
      return await canvas.convertToBlob({ type: 'image/jpeg', quality })
    } catch {
      return null
    } finally {
      // 尽快释放画布占用的显存 / 内存
      canvas.width = 0
      canvas.height = 0
    }
  }
  if (typeof document === 'undefined') {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) {
    return null
  }
  paint(context, bitmap, width, height)
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality)
  })
  canvas.width = 0
  canvas.height = 0
  return blob
}

/** 只读图片尺寸（用于上传时登记原图信息），读完立即 close。 */
export const imageDimensions = async (
  blob: Blob
): Promise<{ width: number; height: number } | null> => {
  if (!canProcessImages()) {
    return null
  }
  const bitmap = await decodeBitmap(blob)
  if (!bitmap) {
    return null
  }
  try {
    return { width: bitmap.width, height: bitmap.height }
  } finally {
    bitmap.close()
  }
}

/**
 * 把图片缩到长边不超过 maxSide 并重编码为 JPEG。
 * known 为当前文件已知尺寸；缺失时解码一次取得（大图会有一次完整解码）。
 */
export const resizeImage = async (
  blob: Blob,
  maxSide: number,
  quality: number,
  known?: { width: number; height: number } | null
): Promise<ResizedImage | null> => {
  if (!canProcessImages()) {
    return null
  }
  if (known && known.width > 0 && known.height > 0) {
    const ratio = Math.min(1, maxSide / Math.max(known.width, known.height))
    const width = Math.max(1, Math.round(known.width * ratio))
    const height = Math.max(1, Math.round(known.height * ratio))
    const bitmap = await decodeResized(blob, width, height)
    if (!bitmap) {
      return null
    }
    try {
      const output = await encode(bitmap, width, height, quality)
      if (!output) {
        return null
      }
      return { blob: output, width, height, originalWidth: known.width, originalHeight: known.height }
    } finally {
      bitmap.close()
    }
  }
  const bitmap = await decodeBitmap(blob)
  if (!bitmap) {
    return null
  }
  try {
    const originalWidth = bitmap.width
    const originalHeight = bitmap.height
    const ratio = Math.min(1, maxSide / Math.max(originalWidth, originalHeight))
    const width = Math.max(1, Math.round(originalWidth * ratio))
    const height = Math.max(1, Math.round(originalHeight * ratio))
    const output = await encode(bitmap, width, height, quality)
    if (!output) {
      return null
    }
    return { blob: output, width, height, originalWidth, originalHeight }
  } finally {
    bitmap.close()
  }
}

/** 缩略图：长边 160px、够辨认即可（规格 §13「只留缩略图与文件名」）。 */
export const THUMBNAIL_SIDE = 160
export const thumbnailImage = (blob: Blob, known?: { width: number; height: number } | null) =>
  resizeImage(blob, THUMBNAIL_SIDE, 0.6, known)

/** 压缩档位（规格 §13 表格） */
export type CompressTier = 'p1024' | 'p512'

export const TIER_SIDE: Record<CompressTier, number> = { p1024: 1024, p512: 512 }
export const TIER_QUALITY: Record<CompressTier, number> = { p1024: 0.8, p512: 0.55 }

const DAY = 24 * 60 * 60 * 1000

/** 按保存时间决定本次应保留的档位；7 天内原图、7–30 天 1024px、30 天以上 512px。 */
export const targetTier = (savedAt: number, now = Date.now()): 'original' | CompressTier => {
  const age = now - savedAt
  if (age <= 7 * DAY) {
    return 'original'
  }
  if (age <= 30 * DAY) {
    return 'p1024'
  }
  return 'p512'
}
