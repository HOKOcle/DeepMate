import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'

/**
 * 消息超过 200 条时只渲染可视区（规格 §18-19 性能条款）。
 *
 * 做法：按「已测量的真实行高 / 未测量行的估算行高」累计出滚动偏移，
 * 由 scroll 事件（passive）+ overscan 决定窗口；窗口外的行用上下两个占位块撑出高度。
 * 行高由 ResizeObserver 换成真实值；当被测量的行完全位于视口上方时同步补偿 scrollTop，
 * 避免向上滚动时内容跳动。流式跟随底部仍由 MessageList 的 ResizeObserver 负责。
 */

/** 超过该条数才启用窗口化渲染 */
export const VIRTUAL_THRESHOLD = 200
/** 可视区上下各多渲染几条，吸收滚动帧之间的位移 */
const OVERSCAN = 6
/** 未测量消息的估算行高（px） */
const ESTIMATE_HEIGHT = 160
/** 判定行高变化的阈值，避免亚像素抖动反复重渲染 */
const HEIGHT_EPSILON = 0.5

type Range = { start: number; end: number }

const rangeFor = (start: number, end: number): Range => ({ start, end })

const estimateHeight = (heights: ReadonlyMap<string, number>, id: string) =>
  heights.get(id) ?? ESTIMATE_HEIGHT

/** 同一屏幕位置、上下 overscan 内连续的行；anchorId 用于版本切换后强制渲染锚点行 */
const computeRange = (
  ids: readonly string[],
  heights: ReadonlyMap<string, number>,
  scrollTop: number,
  viewportHeight: number,
  anchorId: string | null
): Range => {
  const count = ids.length
  if (count === 0) {
    return rangeFor(0, 0)
  }
  let offset = 0
  let start = count - 1
  for (let index = 0; index < count; index += 1) {
    const height = estimateHeight(heights, ids[index])
    if (offset + height > scrollTop) {
      start = index
      break
    }
    offset += height
  }
  let end = start + 1
  let bottom = offset + estimateHeight(heights, ids[start])
  const viewportBottom = scrollTop + viewportHeight
  while (end < count && bottom < viewportBottom) {
    bottom += estimateHeight(heights, ids[end])
    end += 1
  }
  let visibleStart = Math.max(0, start - OVERSCAN)
  let visibleEnd = Math.min(count, end + OVERSCAN)
  if (anchorId !== null) {
    const anchorIndex = ids.indexOf(anchorId)
    if (anchorIndex !== -1) {
      visibleStart = Math.max(0, Math.min(visibleStart, anchorIndex - OVERSCAN))
      visibleEnd = Math.min(count, Math.max(visibleEnd, anchorIndex + OVERSCAN + 1))
    }
  }
  return rangeFor(visibleStart, visibleEnd)
}

const sumHeights = (
  ids: readonly string[],
  heights: ReadonlyMap<string, number>,
  from: number,
  to: number
) => {
  let total = 0
  for (let index = from; index < to; index += 1) {
    total += estimateHeight(heights, ids[index])
  }
  return total
}

export type VirtualMessages = {
  enabled: boolean
  start: number
  end: number
  topPadding: number
  bottomPadding: number
  /** 行挂载时登记测量；未启用窗口化时为 null */
  registerRow: ((id: string, element: HTMLElement) => () => void) | null
  /** 程序化滚动（跟随底部、跨断点恢复）之后同步一次窗口 */
  sync: () => void
}

export const useVirtualMessages = ({
  ids,
  enabled,
  scrollRef,
  layoutKey,
  anchorId,
}: {
  ids: readonly string[]
  enabled: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  /** 滚动层切换（移动端 / 桌面端）时重建监听 */
  layoutKey: unknown
  anchorId: string | null
}): VirtualMessages => {
  const heightsRef = useRef(new Map<string, number>())
  const elementsRef = useRef(new Map<Element, string>())
  const scrollTopRef = useRef(0)
  const viewportHeightRef = useRef(0)
  const idsRef = useRef(ids)
  idsRef.current = ids
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const anchorRef = useRef(anchorId)
  anchorRef.current = anchorId
  /** 上一次渲染实际使用的窗口，滚动时只在窗口变化时触发重渲染 */
  const renderedRangeRef = useRef<Range>(rangeFor(0, 0))
  const [, setRevision] = useState(0)
  const bump = useCallback(() => setRevision((value) => value + 1), [])

  const readViewport = useCallback(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    viewportHeightRef.current = element.clientHeight
    scrollTopRef.current = element.scrollTop
  }, [scrollRef])

  const currentRange = useCallback(
    () =>
      enabledRef.current
        ? computeRange(
            idsRef.current,
            heightsRef.current,
            scrollTopRef.current,
            viewportHeightRef.current,
            anchorRef.current
          )
        : rangeFor(0, idsRef.current.length),
    []
  )

  /** 位置或窗口变了就重渲染；视口尺寸变化同样需要重算 */
  const sync = useCallback(() => {
    readViewport()
    if (!enabledRef.current) {
      return
    }
    const next = currentRange()
    if (next.start !== renderedRangeRef.current.start || next.end !== renderedRangeRef.current.end) {
      bump()
    }
  }, [bump, currentRange, readViewport])

  /** 记录真实行高；行完全位于视口上方时补偿滚动位置，保持阅读位置不动 */
  const applyHeight = useCallback(
    (id: string, element: HTMLElement, height: number) => {
      const previous = heightsRef.current.get(id) ?? ESTIMATE_HEIGHT
      if (Math.abs(previous - height) < HEIGHT_EPSILON) {
        return false
      }
      heightsRef.current.set(id, height)
      const scroll = scrollRef.current
      if (scroll) {
        const viewportTop = scroll.getBoundingClientRect().top
        if (element.getBoundingClientRect().bottom <= viewportTop) {
          scroll.scrollTop += height - previous
          scrollTopRef.current = scroll.scrollTop
        }
      }
      return true
    },
    [scrollRef]
  )

  /** 行高观察者：用 ref 转发最新回调，Observer 本身只创建一次，卸载时 disconnect */
  const entriesRef = useRef<(entries: ResizeObserverEntry[]) => void>(() => undefined)
  const heightObserver = useMemo(
    () => new ResizeObserver((entries) => entriesRef.current(entries)),
    []
  )
  entriesRef.current = (entries) => {
    let changed = false
    for (const entry of entries) {
      const element = entry.target
      const id = elementsRef.current.get(element)
      if (!id || !(element instanceof HTMLElement)) {
        continue
      }
      if (applyHeight(id, element, element.getBoundingClientRect().height)) {
        changed = true
      }
    }
    if (changed) {
      sync()
      bump()
    }
  }

  const registerRow = useCallback(
    (id: string, element: HTMLElement) => {
      elementsRef.current.set(element, id)
      heightObserver.observe(element)
      // 挂载时先同步量一次，首帧就按真实高度摆位置，不等 Observer 回调
      if (applyHeight(id, element, element.getBoundingClientRect().height)) {
        bump()
      }
      return () => {
        heightObserver.unobserve(element)
        elementsRef.current.delete(element)
      }
    },
    [applyHeight, bump, heightObserver]
  )

  // 卸载时解除行高观察
  useLayoutEffect(() => () => heightObserver.disconnect(), [heightObserver])

  // 滚动、视口尺寸、窗口 resize 合并到一次 passive 监听里；断点切换时重建
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    readViewport()
    sync()
    const element = scrollRef.current
    if (!element) {
      return
    }
    const onScroll = () => sync()
    const onResize = () => {
      readViewport()
      bump()
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    const viewportObserver = new ResizeObserver(onResize)
    viewportObserver.observe(element)
    return () => {
      element.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
      viewportObserver.disconnect()
    }
  }, [bump, enabled, layoutKey, readViewport, scrollRef, sync])

  const range = enabled
    ? computeRange(ids, heightsRef.current, scrollTopRef.current, viewportHeightRef.current, anchorId)
    : rangeFor(0, ids.length)
  renderedRangeRef.current = range

  return {
    enabled,
    start: range.start,
    end: range.end,
    topPadding: enabled ? sumHeights(ids, heightsRef.current, 0, range.start) : 0,
    bottomPadding: enabled ? sumHeights(ids, heightsRef.current, range.end, ids.length) : 0,
    registerRow: enabled ? registerRow : null,
    sync,
  }
}
