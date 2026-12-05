/**
 * 当日记忆功能额外消耗台账（规格 §16）。
 *
 * 记忆提取、维度判断、摘要、主动开口各自单独发请求，这些不在正常回复的消耗面板里，
 * 所以记到独立文件 `data/cost-ledger.json`（不走 paths.ts，避免给已有目录常量加字段），
 * 按日聚合请求次数与 token；成本按请求发生时的峰谷价估算后累加，便于「今日已花」直接展示。
 *
 * 落盘在会话之外，清除全部数据时由 reset 一并清掉（见 services/reset.ts）。
 */
import type { MessageUsage } from '../api/types.js'
import { readVfsText, removeVfs, writeVfsText } from '../storage/vfs.js'
import { getPricePeriod, priceTokens } from './pricing.js'
import { hitTokens, missTokens } from './usage.js'

/** 记账类别：记忆提取 / 维度判断 / 摘要 / 主动开口 */
export type CostKind = 'extract' | 'dimension' | 'summary' | 'proactive'

export const COST_KINDS: readonly CostKind[] = ['extract', 'dimension', 'summary', 'proactive']

export type KindTotals = {
  requests: number
  inputMiss: number
  inputHit: number
  output: number
  /** 元 */
  cost: number
}

export type LedgerDay = {
  /** YYYY-MM-DD（本地日期） */
  date: string
  kinds: Record<CostKind, KindTotals>
  updatedAt: number
}

export type TodayMemoryUsage = {
  date: string
  requests: number
  /** 元 */
  cost: number
  byKind: Record<CostKind, KindTotals>
}

/** 台账文件路径（自由路径，规格 §4 目录结构之外） */
export const LEDGER_PATH = 'data/cost-ledger.json'
/** 只保留最近 60 天，避免文件无限增长 */
const KEEP_DAYS = 60

type LedgerFile = { version: number; days: Record<string, LedgerDay> }

const emptyKind = (): KindTotals => ({
  requests: 0,
  inputMiss: 0,
  inputHit: 0,
  output: 0,
  cost: 0,
})

const emptyDay = (date: string): LedgerDay => ({
  date,
  kinds: {
    extract: emptyKind(),
    dimension: emptyKind(),
    summary: emptyKind(),
    proactive: emptyKind(),
  },
  updatedAt: 0,
})

const pad = (value: number) => String(value).padStart(2, '0')

/** 本地日期 YYYY-MM-DD */
export const dayKey = (now: number = Date.now()): string => {
  const date = new Date(now)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const parseLedger = (text: string | null): LedgerFile => {
  if (!text) {
    return { version: 1, days: {} }
  }
  try {
    const raw: unknown = JSON.parse(text)
    if (typeof raw !== 'object' || raw === null) {
      return { version: 1, days: {} }
    }
    const days = (raw as { days?: unknown }).days
    if (typeof days !== 'object' || days === null) {
      return { version: 1, days: {} }
    }
    return { version: 1, days: days as Record<string, LedgerDay> }
  } catch {
    return { version: 1, days: {} }
  }
}

const normalizeDay = (day: LedgerDay | undefined, date: string): LedgerDay => {
  const base = emptyDay(date)
  if (!day || typeof day !== 'object') {
    return base
  }
  return {
    date,
    updatedAt: typeof day.updatedAt === 'number' ? day.updatedAt : 0,
    kinds: {
      extract: { ...base.kinds.extract, ...day.kinds?.extract },
      dimension: { ...base.kinds.dimension, ...day.kinds?.dimension },
      summary: { ...base.kinds.summary, ...day.kinds?.summary },
      proactive: { ...base.kinds.proactive, ...day.kinds?.proactive },
    },
  }
}

/** 写文件串行化：多轮后台任务可能同时记账，串行避免后写覆盖前写 */
let writeQueue: Promise<void> = Promise.resolve()

const readLedger = async (): Promise<LedgerFile> => parseLedger(await readVfsText(LEDGER_PATH))

const prune = (days: Record<string, LedgerDay>): Record<string, LedgerDay> => {
  const keys = Object.keys(days).sort()
  if (keys.length <= KEEP_DAYS) {
    return days
  }
  const kept: Record<string, LedgerDay> = {}
  for (const key of keys.slice(keys.length - KEEP_DAYS)) {
    kept[key] = days[key]
  }
  return kept
}

/**
 * 记录一次后台请求的用量。usage 为空时记一次「未知用量」请求（requests 仍加 1），
 * 成本按发生时的峰谷价计算。调用方不需要等待结果。
 */
export const recordMemoryUsage = (
  kind: CostKind,
  usage: MessageUsage | null | undefined,
  now: number = Date.now()
): Promise<void> => {
  const task = writeQueue.then(async () => {
    const file = await readLedger()
    const date = dayKey(now)
    const day = normalizeDay(file.days[date], date)
    const period = getPricePeriod(now)
    const totals = day.kinds[kind] ?? emptyKind()
    totals.requests += 1
    if (usage) {
      totals.inputMiss += missTokens(usage)
      totals.inputHit += hitTokens(usage)
      totals.output += usage.output_tokens ?? 0
      totals.cost +=
        priceTokens(missTokens(usage), period.inputPrice) +
        priceTokens(hitTokens(usage), period.cacheHitPrice) +
        priceTokens(usage.output_tokens ?? 0, period.outputPrice)
    }
    day.kinds[kind] = totals
    day.updatedAt = now
    file.days[date] = day
    file.days = prune(file.days)
    await writeVfsText(LEDGER_PATH, JSON.stringify(file))
  })
  writeQueue = task.catch(() => undefined)
  return task
}

/** 今日台账汇总；没有记录时返回全 0（与「未知」区分：这里是真的没有消耗）。 */
export const loadTodayMemoryUsage = async (now: number = Date.now()): Promise<TodayMemoryUsage> => {
  await writeQueue
  const file = await readLedger()
  const date = dayKey(now)
  const day = normalizeDay(file.days[date], date)
  let requests = 0
  let cost = 0
  for (const kind of COST_KINDS) {
    requests += day.kinds[kind].requests
    cost += day.kinds[kind].cost
  }
  return { date, requests, cost, byKind: day.kinds }
}

/** 当日总花费的扁平结构：给「数据」「记忆」页与提炼服务共用。 */
export type TodaySpend = {
  date: string
  /** 元 */
  total: number
}

/** 当日额外消耗读取接口（跨域用；data-io 的提炼流程也走这里，不重复实现） */
export const todaySpend = async (now: number = Date.now()): Promise<TodaySpend> => {
  const usage = await loadTodayMemoryUsage(now)
  return { date: usage.date, total: usage.cost }
}

/** 最近若干天的汇总（设置页只需要今日；保留给以后按周展示） */
export const loadRecentMemoryUsage = async (
  days = 7,
  now: number = Date.now()
): Promise<TodayMemoryUsage[]> => {
  await writeQueue
  const file = await readLedger()
  const result: TodayMemoryUsage[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const time = now - offset * 24 * 3_600_000
    const date = dayKey(time)
    const day = normalizeDay(file.days[date], date)
    let requests = 0
    let cost = 0
    for (const kind of COST_KINDS) {
      requests += day.kinds[kind].requests
      cost += day.kinds[kind].cost
    }
    result.push({ date, requests, cost, byKind: day.kinds })
  }
  return result
}

/** 清除全部数据时清空台账 */
export const clearCostLedger = async (): Promise<void> => {
  writeQueue = writeQueue.then(() => removeVfs(LEDGER_PATH))
  await writeQueue
}
