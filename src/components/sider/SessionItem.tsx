import clsx from 'clsx'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import type { Role } from '../../services/companion/types.js'
import {
  IconDataOutline16,
  IconDownloadOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { renameSession, selectSession } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { IconButton } from '../base/IconButton.js'
import type { MenuOption } from '../base/Menu.js'
import { RoleAvatar } from '../roles/RoleAvatar.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

/** 长按 500ms 打开操作菜单（规格 §11.0.1：长按与点击要能区分） */
const LONG_PRESS_MS = 500
const MOVE_TOLERANCE_SQ = 64

const pad = (value: number) => String(value).padStart(2, '0')

/** 最后时间：今天显示时分，今年显示月日，更早显示年月日 */
const formatLastTime = (time: number, now: number): string => {
  const date = new Date(time)
  const today = new Date(now)
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
  if (date.getFullYear() === today.getFullYear()) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 会话列表项（规格 §11.4）：角色小头像 + 标题 + 最后时间。
 * 点击切换会话；长按 / 三点按钮打开操作菜单（重命名 / 归档 / 导出 / 删除）。
 *
 * 菜单定位：base/Menu 固定按「触发元素左对齐」摆放，在侧边栏右侧会被视口挤到屏幕中间，
 * 所以这里直接用 base/anchored 的 useAnchoredPosition，按整行右缘对齐（align: 'end'），
 * 菜单右缘与会话项右缘重合；长按菜单复用同一套定位。
 */
export const SessionItem = memo(function SessionItem({
  session,
  role,
  active,
  now,
  onDelete,
  onArchive,
  onExport,
}: {
  session: SessionSummary
  role: Role | undefined
  active: boolean
  now: number
  onDelete: (session: SessionSummary) => void
  onArchive: (session: SessionSummary) => void
  onExport: (session: SessionSummary) => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const timer = useRef<number | null>(null)
  const startPoint = useRef({ x: 0, y: 0 })
  const suppressClick = useRef(false)
  const actionRef = useRef<HTMLDivElement | null>(null)
  const displayTitle = session.title || t('untitledChat')
  const lastTime = formatLastTime(session.updatedAt, now)

  // 定位锚点用整行：菜单右缘对齐会话项右缘；点外部关闭时不算行本身（点行=切换会话）
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLDivElement, HTMLDivElement>(
    menuOpen,
    { side: 'bottom', align: 'end', offset: 4 }
  )

  /**
   * 关闭菜单时顺手清掉长按的「吞一次点击」标记：从长按菜单里选完项后，
   * 下一次点会话行应该正常生效，而不是被吞掉。
   */
  const closeMenu = useCallback(() => {
    suppressClick.current = false
    setMenuOpen(false)
  }, [])
  useDismiss(menuOpen, [actionRef, floatingRef], closeMenu)

  const clearPress = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  // 卸载时清理长按计时器
  useEffect(() => clearPress, [clearPress])

  const startRename = useCallback(() => {
    closeMenu()
    setEditing(true)
  }, [closeMenu])

  const toggleMenu = useCallback(() => {
    if (menuOpen) {
      closeMenu()
    } else {
      setMenuOpen(true)
    }
  }, [closeMenu, menuOpen])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return
      }
      // 菜单按钮区域不参与长按
      if (event.target instanceof Element && event.target.closest('[data-session-action]')) {
        return
      }
      suppressClick.current = false
      startPoint.current = { x: event.clientX, y: event.clientY }
      clearPress()
      timer.current = window.setTimeout(() => {
        timer.current = null
        suppressClick.current = true
        setMenuOpen(true)
      }, LONG_PRESS_MS)
    },
    [clearPress]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const dx = event.clientX - startPoint.current.x
      const dy = event.clientY - startPoint.current.y
      if (dx * dx + dy * dy > MOVE_TOLERANCE_SQ) {
        clearPress()
      }
    },
    [clearPress]
  )

  const onPointerEnd = useCallback(() => clearPress(), [clearPress])

  const onClick = useCallback(() => {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    selectSession(session.id)
    closeMobileSider()
  }, [session.id])

  const onActionClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation()
  }, [])

  const preventContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
  }, [])

  const menuOptions = useMemo<MenuOption[]>(
    () => [
      {
        key: 'rename',
        label: t('sessionItemMenuRenameOption'),
        icon: <IconEditOutline16 />,
        onSelect: startRename,
      },
      {
        key: 'archive',
        label: t('sessionItemMenuArchiveOption'),
        icon: <IconDataOutline16 />,
        onSelect: () => onArchive(session),
      },
      {
        key: 'export',
        label: t('sessionItemMenuExportOption'),
        icon: <IconDownloadOutline16 />,
        onSelect: () => onExport(session),
      },
      {
        key: 'delete',
        label: t('delete'),
        icon: <IconTrashOutline16 />,
        danger: true,
        onSelect: () => onDelete(session),
      },
    ],
    [onArchive, onDelete, onExport, session, startRename, t]
  )

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <>
      <div
        ref={anchorRef}
        className={clsx(styles.item, active && styles.active)}
        data-ripple
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerLeave={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onContextMenu={preventContextMenu}
      >
        <span className={styles.avatar}>
          {role ? <RoleAvatar role={role} size="s" /> : null}
        </span>
        <div className={styles.text}>
          <div className={styles.title}>{displayTitle}</div>
          <div className={styles.time}>{lastTime}</div>
        </div>
        <div ref={actionRef} className={styles.action} data-session-action onClick={onActionClick}>
          <IconButton
            icon={<IconEllipsisOutline16 />}
            aria-label={t('more')}
            aria-expanded={menuOpen}
            onClick={toggleMenu}
          />
        </div>
      </div>

      {menuOpen
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.menu}
              style={position ?? undefined}
              role="menu"
            >
              {menuOptions.map((option) => (
                <div
                  key={option.key}
                  role="menuitem"
                  className={clsx(styles.menuOption, option.danger && styles.menuDanger)}
                  onClick={() => {
                    closeMenu()
                    option.onSelect()
                  }}
                >
                  <span className={styles.menuIcon}>{option.icon}</span>
                  {option.label}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
})
