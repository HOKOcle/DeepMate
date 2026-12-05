/**
 * 余额查询（规格 §11.6 API 页「查余额」）：手动触发，GET /user/balance。
 *
 * 只在用户点按钮时发一次请求，不轮询；失败原因原样上抛，由界面给出明确提示。
 */
import { request } from '../api/client.js'
import { API_ORIGIN } from '../api/client.js'

/** `GET /user/balance` 的响应体（DeepSeek 文档字段名） */
type BalanceResponse = {
  is_available?: boolean
  balance_infos?: {
    currency?: string
    total_balance?: string
    granted_balance?: string
    topped_up_balance?: string
  }[]
}

export type BalanceRow = {
  currency: string
  total: string
  granted: string
  toppedUp: string
}

export type BalanceInfo = {
  /** 账户是否可用（余额不足时为 false） */
  available: boolean
  rows: BalanceRow[]
}

/** 查询余额；网络、鉴权、服务端错误都会抛 ApiError，由调用方分类展示。 */
export const fetchBalance = async (apiKey: string, signal?: AbortSignal): Promise<BalanceInfo> => {
  const response = await request(`${API_ORIGIN}/user/balance`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  const body = (await response.json().catch(() => ({}))) as BalanceResponse
  return {
    available: body.is_available !== false,
    rows: (body.balance_infos ?? []).map((row) => ({
      currency: row.currency ?? '',
      total: row.total_balance ?? '0',
      granted: row.granted_balance ?? '0',
      toppedUp: row.topped_up_balance ?? '0',
    })),
  }
}
