/**
 * 记忆功能额外消耗的记账入口（规格 §11.6 / §16）。
 *
 * 统一记账在 `services/cost/**`（data/cost-ledger.json），这里只做「记忆调用 → 记账类别」的映射，
 * 不再维护第二本账。记忆提取、维度判断、摘要都是回答之外单独发的请求，费用不能算进本轮回复。
 */
import type { MessageUsage } from '../api/types.js'

/** 记忆域的三种后台请求；维度判断在 cost 台账里归到 dimension */
export type MemoryCallKind = 'extract' | 'retrieve' | 'summary'

const toCostKind = (kind: MemoryCallKind): 'extract' | 'dimension' | 'summary' =>
  kind === 'retrieve' ? 'dimension' : kind

/**
 * 记录一次记忆后台请求的用量；usage 为空时 cost 台账只累加请求次数。
 * 用动态 import 引用记账服务：cost 的统计模块引用摘要常量，静态引用会形成
 * cost → summary → memory/usage → cost 的循环依赖（oxlint import/no-cycle）。
 * 记账失败不影响对话，也不阻塞调用方。
 */
export const recordMemoryUsage = (kind: MemoryCallKind, usage: MessageUsage | null): void => {
  void import('../cost/index.js')
    .then(({ recordMemoryUsage: recordCost }) => recordCost(toCostKind(kind), usage))
    .catch(() => undefined)
}

/* ---------------- 旧版 localStorage 账本的兼容读取（仅供迁移兜底，不再写入） ---------------- */

const LEGACY_KEY = 'remember2:memory-usage'

export type LegacyMemoryUsageDay = {
  date: string
  requests: number
  inputMiss: number
  inputHit: number
  output: number
  cost: number | null
}

/** 旧版 localStorage 账本里今天的记录；没有时返回 null。新代码不应再写这个键。 */
export const legacyMemoryUsageToday = (): LegacyMemoryUsageDay | null => {
  try {
    const raw = localStorage.getItem(LEGACY_KEY)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return null
    }
    const value = parsed as Partial<LegacyMemoryUsageDay>
    if (typeof value.date !== 'string') {
      return null
    }
    return {
      date: value.date,
      requests: typeof value.requests === 'number' ? value.requests : 0,
      inputMiss: typeof value.inputMiss === 'number' ? value.inputMiss : 0,
      inputHit: typeof value.inputHit === 'number' ? value.inputHit : 0,
      output: typeof value.output === 'number' ? value.output : 0,
      cost: typeof value.cost === 'number' ? value.cost : null,
    }
  } catch {
    return null
  }
}
