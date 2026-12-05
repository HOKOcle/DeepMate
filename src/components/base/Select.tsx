import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss, type AnchoredPosition } from './anchored.js'
import { useMenuSide } from './Menu.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from './icons.js'
import styles from './Select.module.css'

/** 关闭时的快速淡出时长（与 CSS 的 select-menu-out 一致） */
const CLOSING_MS = 100

export type SelectOption<T extends string> = { value: T; label: string; lang?: string }

/**
 * 胶囊形选择器：触发器高 36px、圆角 18px、浅灰底，下拉菜单选中项右侧打勾；
 * 点外部或 Esc 关闭。value 不匹配任何选项时触发器显示 placeholder。
 *
 * 菜单根据可用空间向上 / 向下展开（定位见 base/anchored），展开动画 180ms：
 * 缩放 0.92 → 1 + 淡入 + 轻微位移，transform-origin 贴住控件对应边；
 * 关闭时 100ms 快速淡出，淡出期间沿用最后一次定位，不跳位。
 */
export const Select = <T extends string>({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  className,
  disabled = false,
}: {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
  disabled?: boolean
}) => {
  const [open, setOpen] = useState(false)
  /** 关闭淡出期间菜单仍挂载：计时器到点后再真正卸载 */
  const [closing, setClosing] = useState(false)
  /** 淡出期间沿用的最后位置（useAnchoredPosition 在关闭后会清空 position） */
  const [closingPosition, setClosingPosition] = useState<AnchoredPosition | null>(null)
  const closingTimer = useRef<number | null>(null)
  const current = options.find((option) => option.value === value)
  // 菜单贴右侧展开，最多 320px 高，超出在菜单内滚动
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'end', maxHeight: 320, minSpace: 160 })
  // 按最终位置判断向上 / 向下展开，决定 transform-origin 与位移方向
  const side = useMenuSide(open, anchorRef, position)

  // 卸载时清理淡出计时器
  useEffect(
    () => () => {
      if (closingTimer.current !== null) {
        window.clearTimeout(closingTimer.current)
        closingTimer.current = null
      }
    },
    []
  )

  const close = () => {
    if (closingTimer.current !== null) {
      window.clearTimeout(closingTimer.current)
      closingTimer.current = null
    }
    // 还没测量到定位（刚打开就关闭）：直接卸载，避免淡出时闪到屏幕左上角
    if (position === null) {
      setOpen(false)
      setClosing(false)
      setClosingPosition(null)
      return
    }
    setClosingPosition(position)
    setClosing(true)
    setOpen(false)
    closingTimer.current = window.setTimeout(() => {
      closingTimer.current = null
      setClosing(false)
      setClosingPosition(null)
    }, CLOSING_MS)
  }

  const toggle = () => {
    if (open) {
      close()
      return
    }
    // 淡出中重新打开：停掉计时器，直接进入展开动画
    if (closingTimer.current !== null) {
      window.clearTimeout(closingTimer.current)
      closingTimer.current = null
    }
    setClosing(false)
    setClosingPosition(null)
    setOpen(true)
  }

  // Esc 只关菜单，不让外层弹窗一起关闭
  useDismiss(open, [anchorRef, floatingRef], close, { captureEscape: true })

  const menuVisible = open || closing
  const menuPosition = position ?? closingPosition

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={clsx(styles.trigger, open && styles.open, className)}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
      >
        {current ? (
          <span lang={current.lang}>{current.label}</span>
        ) : (
          <span className={styles.placeholder}>{placeholder}</span>
        )}
        <span className={styles.arrow}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {menuVisible && !disabled
        ? createPortal(
            <div
              ref={floatingRef}
              className={clsx(
                styles.menu,
                closing ? styles.menuClosing : side === 'top' ? styles.menuUp : styles.menuDown
              )}
              style={menuPosition ?? undefined}
              role="listbox"
              aria-label={ariaLabel}
              aria-hidden={closing || undefined}
            >
              {options.map((option) => (
                <div
                  key={option.value}
                  role="option"
                  lang={option.lang}
                  aria-selected={option.value === value}
                  className={styles.option}
                  onClick={() => {
                    close()
                    onChange(option.value)
                  }}
                >
                  <span>{option.label}</span>
                  {option.value === value ? <IconCheckOutline16 /> : null}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
