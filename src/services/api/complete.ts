/**
 * 非流式的「一次问完」请求：内部复用同一条 SSE 流，把正文拼起来。
 * 记忆提取、维度判断、摘要、提炼、主动开口文案都走这里——严格独立于正常回复流程（规格 §2.3）。
 */
import { jsonCandidates } from '../companion/clean.js'
import type { MessageUsage } from './types.js'
import { streamMessage } from './client.js'
import type { CreateMessageRequest } from './types.js'

export type CompleteResult = {
  text: string
  usage: MessageUsage | null
}

/** 拼接全部 text 块；思考块不计入正文 */
export async function completeText(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): Promise<CompleteResult> {
  let text = ''
  let usage: MessageUsage | null = null
  const merged: CreateMessageRequest = { ...body, thinking: { type: 'disabled' } }
  for await (const event of streamMessage(apiKey, merged, signal)) {
    if (event.type === 'message_start') {
      usage = event.message.usage ?? usage
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text += event.delta.text
    } else if (event.type === 'message_delta') {
      usage = event.usage ?? usage
    }
  }
  return { text, usage }
}

const devWarn = (...args: unknown[]) => {
  if (process.env.NODE_ENV !== 'production') {
    // eslint-disable-next-line no-console
    console.warn('[completeJson]', ...args)
  }
}

/**
 * 要求模型输出 JSON。返回 null 表示拿不到可解析的结果。
 * 真实模型经常夹带「好的，我整理一下：」前缀、```json 代码块或尾部解释，
 * 因此按「原文 → 去代码块 → 括号配对截取」依次尝试（规格 §19 的预截断 + 清洗）。
 */
export const completeJson = async <T>(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  validate: (value: unknown) => T | null
): Promise<{ value: T | null; usage: MessageUsage | null }> => {
  const { text, usage } = await completeText(apiKey, body, signal)
  if (text.trim() === '') {
    devWarn('响应正文为空', { system: body.system.slice(0, 40) })
    return { value: null, usage }
  }
  for (const candidate of jsonCandidates(text)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    const value = validate(parsed)
    if (value !== null) {
      return { value, usage }
    }
    devWarn('JSON 已解析但校验未通过，原文：', candidate.slice(0, 500))
    return { value: null, usage }
  }
  devWarn('JSON 解析失败，原文：', text.slice(0, 500))
  return { value: null, usage }
}

export const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException ? error.name === 'AbortError' : false
