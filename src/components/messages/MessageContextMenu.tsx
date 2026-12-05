import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { useDismiss } from '../base/anchored.js'
import styles from './MessageContextMenu.module.css'

/** 与视口边缘的最小距离 */
const VIEWPORT_PADDING = 8

export type ContextMenuItem = {
  key: string
  label: string
  icon: ReactNode
  danger?: boolean
  onSelect: () => void
}

/** 菜单定位与展开动画参数：位置为视口坐标，origin 为点击点在菜单内的相对坐标 */
type Placement = {
  left: number
  top: number
  originX: number
  originY: number
  /** 下方放不下、上方更宽裕时视为向上展开（决定起始位移方向） */
  above: boolean
}

/**
 * 长按消息弹出的操作菜单（规格 §11.3）：在按下的位置弹出，超出视口时向内收口。
 * 点外部、Esc 或页面滚动时关闭。
 *
 * 展开动画：160ms 内 opacity 0→1 + scale(0.92→1)，transform-origin 取点击点
 * 在菜单内的相对位置（固定定位下的近似做法），看起来就是从手指处「长出来」。
 */
export const MessageContextMenu = ({
  point,
  items,
  onClose,
}: {
  point: { x: number; y: number }
  items: ContextMenuItem[]
  onClose: () => void
}) => {
  const menuRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const { x, y } = point

  useDismiss(true, [menuRef], onClose)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) {
      return
    }
    const { width, height } = menu.getBoundingClientRect()
    const left = Math.max(VIEWPORT_PADDING, Math.min(x, window.innerWidth - width - VIEWPORT_PADDING))
    const top = Math.max(VIEWPORT_PADDING, Math.min(y, window.innerHeight - height - VIEWPORT_PADDING))
    // 动画方向近似：下方空间放不下整块菜单、且上方更宽裕 → 视为向上展开
    const spaceBelow = window.innerHeight - y - VIEWPORT_PADDING
    const spaceAbove = y - VIEWPORT_PADDING
    const above = height > spaceBelow && spaceAbove > spaceBelow
    // 缩放原点取点击点在菜单内的相对坐标，收口后依然落在菜单可见范围内
    const originX = Math.min(Math.max(0, x - left), width)
    const originY = Math.min(Math.max(0, y - top), height)
    setPlacement((previous) =>
      previous &&
      previous.left === left &&
      previous.top === top &&
      previous.originX === originX &&
      previous.originY === originY &&
      previous.above === above
        ? previous
        : { left, top, originX, originY, above }
    )
  }, [x, y, items.length])

  useEffect(() => {
    const onScroll = () => onClose()
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  const style: CSSProperties = placement
    ? {
        left: placement.left,
        top: placement.top,
        transformOrigin: `${placement.originX}px ${placement.originY}px`,
      }
    : { left: x, top: y, visibility: 'hidden' }

  return createPortal(
    <div
      ref={menuRef}
      className={clsx(
        styles.menu,
        placement ? (placement.above ? styles.menuUp : styles.menuDown) : undefined
      )}
      style={style}
      role="menu"
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className={clsx(styles.option, item.danger && styles.danger)}
          onClick={() => {
            onClose()
            item.onSelect()
          }}
        >
          <span className={styles.icon}>{item.icon}</span>
          {item.label}
        </button>
      ))}
    </div>,
    document.body
  )
}
