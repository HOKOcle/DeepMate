/**
 * 断网重试去重（规格 §16）：同一轮 30 秒内不重复发送。
 *
 * 纯本地时间戳表，不用 setInterval；调用方在发送前问一次 shouldThrottle(key)，
 * 返回 true 表示这次应当跳过。key 由调用方给（例如 `extract:${messageId}`）。
 */

/** 默认去重窗口：30 秒（规格 §16） */
export const THROTTLE_WINDOW_MS = 30_000
/** 表过大时顺手清理过期项，避免长时间运行后无限增长 */
const PRUNE_THRESHOLD = 128

const lastSent = new Map<string, number>()

const prune = (now: number) => {
  if (lastSent.size < PRUNE_THRESHOLD) {
    return
  }
  for (const [key, at] of lastSent) {
    if (now - at >= THROTTLE_WINDOW_MS) {
      lastSent.delete(key)
    }
  }
}

/**
 * 距离最近一次放行不足 windowMs 时返回 true 并拒绝本次；
 * 放行时记下当前时间。同轮重试幂等，不做定时器。
 */
export const shouldThrottle = (
  key: string,
  windowMs: number = THROTTLE_WINDOW_MS,
  now: number = Date.now()
): boolean => {
  prune(now)
  const last = lastSent.get(key)
  if (last !== undefined && now - last < windowMs) {
    return true
  }
  lastSent.set(key, now)
  return false
}

/** 只读查询，不占用时间戳（界面判断「是否在冷却中」） */
export const isThrottled = (
  key: string,
  windowMs: number = THROTTLE_WINDOW_MS,
  now: number = Date.now()
): boolean => {
  const last = lastSent.get(key)
  return last !== undefined && now - last < windowMs
}

/** 清除记录：一轮成功结束后可释放 key，避免表长期膨胀 */
export const clearThrottle = (key?: string): void => {
  if (key === undefined) {
    lastSent.clear()
  } else {
    lastSent.delete(key)
  }
}
