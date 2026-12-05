const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

const toDate = (value: string | number | Date): Date | null => {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export const formatDate = (
  value: string | number | Date,
  separator: '/' | '-' = '-'
): string | null => {
  const date = toDate(value)
  if (!date) {
    return null
  }
  return [pad(date.getFullYear(), 4), pad(date.getMonth() + 1), pad(date.getDate())].join(separator)
}

/** 规格统一的时间格式：YYYY-MM-DD HH:MM */
export const formatDateTime = (value: string | number | Date): string | null => {
  const date = toDate(value)
  if (!date) {
    return null
  }
  const day = formatDate(date)
  return day === null ? null : `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 仅小时分钟 HH:MM，用于消息时间戳 */
export const formatTime = (value: string | number | Date): string | null => {
  const date = toDate(value)
  return date ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : null
}

export const monthKey = (value: string | number | Date): string | null => {
  const date = toDate(value)
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}` : null
}
