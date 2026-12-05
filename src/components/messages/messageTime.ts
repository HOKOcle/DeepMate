/** 消息时间戳（规格 §11.3 / §9.5）：统一 `YYYY-MM-DD HH:MM`。 */

const pad = (value: number) => String(value).padStart(2, '0')

/** 相邻消息间隔超过 10 分钟才显示时间戳 */
export const TIMESTAMP_GAP_MS = 10 * 60 * 1000

export const formatMessageTime = (timestamp: number): string => {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 第一条消息总是显示；相隔超过 10 分钟（含分支切换造成的时间倒挂）也显示 */
export const shouldShowTimestamp = (current: number, previous: number | undefined): boolean =>
  previous === undefined || Math.abs(current - previous) > TIMESTAMP_GAP_MS
