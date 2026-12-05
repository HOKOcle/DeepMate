import clsx from 'clsx'
import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss, type AnchoredPosition } from './anchored.js'
import styles from './Menu.module.css'

export type MenuOption = {
  key: string
  label: string
  icon: ReactNode
  danger?: boolean
  onSelect: () => void
}

/** 菜单相对锚点的展开方向：向下（从顶边生长）/ 向上（从底边生长） */
export type MenuSide = 'top' | 'bottom'

/**
 * 展开方向：定位完成后比较浮层最终 top 与锚点顶部——
 * 浮层顶边在锚点顶部之上 → 'top'（transform-origin: center bottom，从底边向上展开），
 * 否则 → 'bottom'（transform-origin: center top，从顶边向下展开）。
 * 用定位结果而不是浮层自身矩形判断，避免入场动画的 transform 影响测量；
 * `position` 变化（首次测量 / 滚动后重新定位）时重新判断。
 */
export const useMenuSide = (
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  position: AnchoredPosition | null
): MenuSide => {
  const [side, setSide] = useState<MenuSide>('bottom')
  useLayoutEffect(() => {
    if (!open || position === null) {
      return
    }
    const anchor = anchorRef.current
    if (!anchor) {
      return
    }
    const next: MenuSide = position.top < anchor.getBoundingClientRect().top ? 'top' : 'bottom'
    setSide((previous) => (previous === next ? previous : next))
  }, [anchorRef, open, position])
  return side
}

/** 点击触发，按可用空间向上 / 向下展开；点外部或 Esc 关闭 */
export const Menu = ({
  options,
  children,
}: {
  options: MenuOption[]
  children: (props: { open: boolean; toggle: () => void }) => ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  // 左侧对齐并再左移 5px，让菜单文字与触发元素图标对齐
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    open,
    { align: 'start', alignOffset: -5, offset: 4 }
  )
  // 向上 / 向下展开用不同的 transform-origin 与轻微位移
  const side = useMenuSide(open, anchorRef, position)
  useDismiss(open, [anchorRef, floatingRef], close)

  return (
    <>
      <span ref={anchorRef} className={styles.anchor}>
        {children({ open, toggle: () => setOpen((value) => !value) })}
      </span>
      {open
        ? createPortal(
            <div
              ref={floatingRef}
              className={clsx(styles.menu, side === 'top' ? styles.menuUp : styles.menuDown)}
              style={position ?? undefined}
              role="menu"
            >
              {options.map((option) => (
                <div
                  key={option.key}
                  role="menuitem"
                  className={clsx(styles.option, option.danger && styles.danger)}
                  onClick={() => {
                    setOpen(false)
                    option.onSelect()
                  }}
                >
                  <span className={styles.icon}>{option.icon}</span>
                  {option.label}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
