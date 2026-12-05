export const getAbortReason = (signal: AbortSignal): unknown =>
  'reason' in signal ? signal.reason : new DOMException('The operation was aborted.', 'AbortError')

export const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw getAbortReason(signal)
  }
}

/**
 * 给后台请求加硬超时：单个请求卡住时也必须解除，否则串行队列会被一头挂死的请求永远堵住
 * （记忆提取就是串行队列，一次挂起会让之后所有提取都「没反应」）。
 */
export const withTimeout = (
  signal: AbortSignal,
  timeoutMs: number
): { signal: AbortSignal; dispose: () => void } => {
  const controller = new AbortController()
  const forward = () => controller.abort(signal.reason)
  if (signal.aborted) {
    controller.abort(signal.reason)
  } else {
    signal.addEventListener('abort', forward, { once: true })
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, 'TimeoutError'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', forward)
    },
  }
}

