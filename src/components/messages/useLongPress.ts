import { useCallback, useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react'

/** 长按判定时长（规格 §11.0.1） */
const LONG_PRESS_MS = 500
/** 按住期间移动超过该距离视为滚动 / 拖拽，取消长按 */
const MOVE_TOLERANCE = 8
/** 可交互元素上的长按交给该元素自己处理（按钮、链接、输入框等） */
const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="option"], [contenteditable="true"]'

export type LongPressPoint = { x: number; y: number }

/**
 * 长按（500ms）统一处理触摸与鼠标：
 * - 移动超过容差即取消；
 * - 长按触发后吞掉随后的 click，长按不触发点击；
 * - 触摸长按屏蔽系统原生长按菜单（contextmenu），鼠标右键保留原生菜单；
 * - allowInteractive 用于本身是按钮的触发元素（如图片预览），默认跳过按钮/链接上的长按。
 * 返回的 props 对象与回调在组件生命周期内保持稳定。
 */
export const useLongPress = (
  onLongPress: (point: LongPressPoint) => void,
  { allowInteractive = false }: { allowInteractive?: boolean } = {}
) => {
  const callbackRef = useRef(onLongPress)
  callbackRef.current = onLongPress
  const timerRef = useRef(0)
  const originRef = useRef<LongPressPoint | null>(null)
  const pointerTypeRef = useRef('')
  const suppressClickRef = useRef(false)

  const clear = useCallback(() => {
    window.clearTimeout(timerRef.current)
    timerRef.current = 0
    originRef.current = null
  }, [])

  useEffect(() => clear, [clear])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return
      }
      pointerTypeRef.current = event.pointerType
      suppressClickRef.current = false
      clear()
      const target = event.target
      if (
        !allowInteractive &&
        target instanceof Element &&
        target.closest(INTERACTIVE_SELECTOR)
      ) {
        return
      }
      originRef.current = { x: event.clientX, y: event.clientY }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = 0
        const origin = originRef.current
        originRef.current = null
        if (!origin) {
          return
        }
        suppressClickRef.current = true
        // 长按菜单弹出时清掉浏览器的文字选择，避免菜单与选区叠在一起
        window.getSelection()?.removeAllRanges()
        callbackRef.current(origin)
      }, LONG_PRESS_MS)
    },
    [allowInteractive, clear]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const origin = originRef.current
      if (!origin) {
        return
      }
      if (
        Math.abs(event.clientX - origin.x) > MOVE_TOLERANCE ||
        Math.abs(event.clientY - origin.y) > MOVE_TOLERANCE
      ) {
        clear()
      }
    },
    [clear]
  )

  const onPointerUp = useCallback(() => clear(), [clear])

  const onPointerCancel = useCallback(() => clear(), [clear])

  const onPointerLeave = useCallback(() => clear(), [clear])

  const onContextMenu = useCallback((event: MouseEvent<HTMLElement>) => {
    if (pointerTypeRef.current === 'touch') {
      event.preventDefault()
    }
  }, [])

  const onClickCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      event.preventDefault()
      event.stopPropagation()
    }
  }, [])

  return useMemo(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      onContextMenu,
      onClickCapture,
    }),
    [onClickCapture, onContextMenu, onPointerCancel, onPointerDown, onPointerLeave, onPointerMove, onPointerUp]
  )
}
