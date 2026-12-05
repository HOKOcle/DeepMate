/**
 * 用量换算（规格 §11.7）：把 message.usage 换算成金额、峰谷标记与上下文占用。
 *
 * 拿不到 usage 时一律返回 null，界面据此显示「未知」，不得显示 0。
 */
import type { MessageUsage } from '../api/types.js'
import type { CostBreakdown, UsageSummary } from '../dataTypes.js'
import { getPricePeriod, priceTokens, type PricePeriod } from './pricing.js'

/**
 * 默认上下文窗口：与 `services/summary/manager.ts` 的 CONTEXT_TOKEN_LIMIT（40 万 token）一致。
 * 不直接 import 它，是因为 manager 会经 memory/usage 回头引用 cost，会形成 import 环；
 * 调用方（消耗面板）可以显式传入 CONTEXT_TOKEN_LIMIT。
 */
export const DEFAULT_CONTEXT_TOKEN_LIMIT = 400_000

/** 缓存写入的 token 按「未命中」计价（它同样没有命中缓存，价格与未命中一致）。 */
export const missTokens = (usage: MessageUsage): number =>
  usage.input_tokens + (usage.cache_creation_input_tokens ?? 0)

/** 缓存命中 token */
export const hitTokens = (usage: MessageUsage): number => usage.cache_read_input_tokens ?? 0

/** 本轮输入 + 输出 token 总和，即进入上下文的量 */
export const totalTokens = (usage: MessageUsage): number =>
  missTokens(usage) + hitTokens(usage) + (usage.output_tokens ?? 0)

/** 单位：元。输入（未命中）、输入（命中）、输出分三项计费。 */
export const estimateUsageCost = (
  usage: MessageUsage,
  period: PricePeriod = getPricePeriod()
): number => {
  return (
    priceTokens(missTokens(usage), period.inputPrice) +
    priceTokens(hitTokens(usage), period.cacheHitPrice) +
    priceTokens(usage.output_tokens ?? 0, period.outputPrice)
  )
}

/** 面板展示用的拆分明细；拿不到 usage 时返回 null。 */
export const costBreakdown = (
  usage: MessageUsage | null | undefined,
  now: number = Date.now()
): CostBreakdown | null => {
  if (!usage) {
    return null
  }
  const period = getPricePeriod(now)
  return {
    inputMiss: missTokens(usage),
    inputHit: hitTokens(usage),
    output: usage.output_tokens ?? 0,
    inputPrice: period.inputPrice,
    outputPrice: period.outputPrice,
    currency: 'CNY',
    peak: period.peak,
  }
}

/**
 * 上下文占用比例：本轮累计 tokens / 上下文窗口。
 * 窗口默认用与摘要阈值一致的 8 万 token；拿不到 usage 时为 null。
 */
export const contextRatio = (
  usage: MessageUsage | null | undefined,
  limit: number = DEFAULT_CONTEXT_TOKEN_LIMIT
): number | null => {
  if (!usage || limit <= 0) {
    return null
  }
  return totalTokens(usage) / limit
}

/** 一轮的完整消耗摘要；usage 缺失时整个返回 null（界面显示未知）。 */
export const summarizeUsage = (
  usage: MessageUsage | null | undefined,
  now: number = Date.now(),
  limit: number = DEFAULT_CONTEXT_TOKEN_LIMIT
): UsageSummary | null => {
  if (!usage) {
    return null
  }
  const period = getPricePeriod(now)
  return {
    inputMiss: missTokens(usage),
    inputHit: hitTokens(usage),
    output: usage.output_tokens ?? 0,
    cost: estimateUsageCost(usage, period),
    peak: period.peak,
    contextRatio: contextRatio(usage, limit),
  }
}
