/**
 * 价格与峰谷判定（规格 §11.7 / §16）。
 *
 * 规格：输入 1 元 / 百万 tokens、输出 4 元 / 百万 tokens 为「空闲时段」价格；
 * 峰值 01:00–04:00 与 06:00–10:00 UTC（工作日）价格翻倍，其余时段按空闲价。
 * 所有金额单位都是人民币元，界面自己格式化显示。
 */

/** 空闲时段单价（元 / 百万 tokens） */
export const OFF_PEAK_INPUT_PRICE = 1
export const OFF_PEAK_OUTPUT_PRICE = 4
/** 缓存命中同样归在「输入」一行，按输入单价计价（规格只给出一个输入单价）。 */
export const OFF_PEAK_CACHE_HIT_PRICE = OFF_PEAK_INPUT_PRICE
/** 峰值时段价格翻倍 */
export const PEAK_MULTIPLIER = 2

const HOUR = 3_600_000

/** 峰值窗口：UTC 小时区间 [start, end) */
const PEAK_WINDOWS: readonly { start: number; end: number }[] = [
  { start: 1, end: 4 },
  { start: 6, end: 10 },
]

export type PricePeriod = {
  /** 峰值时段价格翻倍 */
  peak: boolean
  /** 元 / 百万 tokens */
  inputPrice: number
  outputPrice: number
  /** 缓存命中单价（元 / 百万 tokens） */
  cacheHitPrice: number
}

/** 是否峰值时段：UTC 工作日 01:00–04:00、06:00–10:00（本地时间换算成 UTC 后判断）。 */
export const isPeakTime = (now: number = Date.now()): boolean => {
  const date = new Date(now)
  const weekday = date.getUTCDay()
  // 0 = 周日，6 = 周六；规格写的是「工作日」
  if (weekday === 0 || weekday === 6) {
    return false
  }
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return PEAK_WINDOWS.some(
    (window) => minutes >= window.start * 60 && minutes < window.end * 60
  )
}

/** 当前时段的价格表；传入时间戳便于测试与费率展示。 */
export const getPricePeriod = (now: number = Date.now()): PricePeriod => {
  const peak = isPeakTime(now)
  const factor = peak ? PEAK_MULTIPLIER : 1
  return {
    peak,
    inputPrice: OFF_PEAK_INPUT_PRICE * factor,
    outputPrice: OFF_PEAK_OUTPUT_PRICE * factor,
    cacheHitPrice: OFF_PEAK_CACHE_HIT_PRICE * factor,
  }
}

/** 下一个峰谷切换点，界面可用来提示；不用定时器，只在打开面板时算一次。 */
export const nextPeriodChange = (now: number = Date.now()): number => {
  const date = new Date(now)
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  const candidates: number[] = []
  for (const window of PEAK_WINDOWS) {
    const start = window.start * 60
    const end = window.end * 60
    if (minutes < start) {
      candidates.push((start - minutes) * 60_000)
    } else if (minutes < end) {
      candidates.push((end - minutes) * 60_000)
    }
  }
  // 次日 01:00 UTC（周末与否不影响「大致时段」提示）
  candidates.push((24 * 60 - minutes + 60) * 60_000)
  const delta = Math.min(...candidates)
  return now + Math.min(delta, 24 * HOUR)
}

/** 按百万 tokens 折算；tokens 为 0 时返回 0，未知（null）由调用方保留为 null。 */
export const priceTokens = (tokens: number, pricePerMillion: number): number =>
  (tokens / 1_000_000) * pricePerMillion

/** 展示用金额：保留 6 位小数（与规格示例 0.000713 元一致），去掉多余的 0。 */
export const formatAmount = (amount: number): string => {
  const fixed = amount.toFixed(6)
  const trimmed = fixed.replace(/\.?0+$/, '')
  return trimmed === '' ? '0' : trimmed
}
