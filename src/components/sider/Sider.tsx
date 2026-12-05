import clsx from 'clsx'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronDownOutline14,
  IconCloseOutline16,
  IconDataOutline16,
  IconEditOutline16,
  IconPanelLeftOutline16,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { exportSession } from '../../services/archive/export.js'
import { useRoles } from '../../services/roles/roles.js'
import { pushPage } from '../../app/uiStore.js'
import { useDrawerMotion } from '../../app/drawerMotion.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { RoleAvatar } from '../roles/RoleAvatar.js'
import { openSettings } from '../settings/settingsDialogState.js'
import {
  archiveSession,
  restoreSession,
  useArchivedSessions,
} from './archivedSessions.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** 抽屉遮罩的 pointer-events：由抽屉位移决定，位移为 0 时不吃主内容点击 */
const MASK_INTERACTIVE = { pointerEvents: 'auto' } as const
const MASK_PASSIVE = { pointerEvents: 'none' } as const

/** 归档入口图标：图标库没有归档图形，就地画，颜色跟随 currentColor */
const ArchiveIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M4 8h16v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M3.5 4.5h17a1 1 0 0 1 1 1V7a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M10 12h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
)

/**
 * 侧边栏（ChatGPT 安卓版布局）：顶部常驻搜索框（桌面端右侧留收起按钮，移动端占满整行），
 * 下面「人设 / 记忆 / 已归档」入口，中间会话分组列表，底部只留设置齿轮（靠右）。
 * 新建对话由主页/聊天页顶部按钮负责，侧边栏不再重复放「新建 / 聊天」按钮。
 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const roles = useRoles((state) => state.roles)
  const archived = useArchivedSessions((state) => state.archived)
  const [now, setNow] = useState(Date.now)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  /** 搜索框常显，不再有「展开/收起」状态；query 只表达过滤关键字 */
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles])
  const visibleSessions = useMemo(
    () => sessions.filter((session) => archived[session.id] === undefined),
    [archived, sessions]
  )
  const archivedSessions = useMemo(
    () =>
      sessions
        .filter((session) => archived[session.id] !== undefined)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [archived, sessions]
  )
  const filteredSessions = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) {
      return visibleSessions
    }
    return visibleSessions.filter((session) =>
      (session.title || t('untitledChat')).toLowerCase().includes(keyword)
    )
  }, [query, t, visibleSessions])
  const groups = useMemo(() => groupSessions(filteredSessions, now, t), [filteredSessions, now, t])

  const openPersona = useCallback(() => {
    closeMobileSider()
    pushPage({ name: 'roleEditor', roleId: useRoles.getState().activeRoleId })
  }, [])

  const openMemory = useCallback(() => {
    closeMobileSider()
    pushPage({ name: 'memory' })
  }, [])

  const openSettingsPage = useCallback(() => {
    closeMobileSider()
    openSettings('general')
  }, [])

  const collapseSider = useCallback(() => setSiderCollapsed(true), [])

  /** 搜索框内的 ×：只清空关键字并保持焦点（搜索框本身常显） */
  const onSearchAction = useCallback(() => {
    setQuery('')
    searchInputRef.current?.focus()
  }, [])

  const onQueryChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value)
  }, [])

  const onSearchKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setQuery('')
    }
  }, [])

  const archive = useCallback((session: SessionSummary) => {
    archiveSession(session.id)
    if (useChatStore.getState().activeId === session.id) {
      newChat()
    }
    showToast({ key: 'sessionArchived' })
  }, [])

  const exportOne = useCallback(async (session: SessionSummary) => {
    try {
      await exportSession(session.id)
      showToast({ key: 'sessionExported' })
    } catch {
      showToast({ key: 'sessionExportFailed', type: 'error' })
    }
  }, [])

  const openDelete = useCallback((session: SessionSummary) => setDeleting(session), [])

  const closeDeleteModal = useCallback(() => {
    if (!deletePending) {
      setDeleting(null)
    }
  }, [deletePending])

  const cancelDelete = useCallback(() => setDeleting(null), [])

  const confirmDelete = useCallback(async () => {
    if (!deleting) {
      return
    }
    setDeletePending(true)
    try {
      if (await removeSession(deleting.id)) {
        setDeleting(null)
      } else {
        showToast({ key: 'sessionDeleteFailed', type: 'error' })
      }
    } finally {
      setDeletePending(false)
    }
  }, [deleting])

  const toggleArchived = useCallback(() => setArchivedOpen((open) => !open), [])

  const restoreOne = useCallback((sessionId: string) => {
    restoreSession(sessionId)
    showToast({ key: 'siderRestored' })
  }, [])

  /** 归档区用事件委托还原，避免每个条目都新建闭包 */
  const onArchivedClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target
      if (!(target instanceof Element)) {
        return
      }
      const item = target.closest('[data-restore-id]')
      const sessionId = item instanceof HTMLElement ? item.dataset.restoreId : undefined
      if (sessionId) {
        restoreOne(sessionId)
      }
    },
    [restoreOne]
  )

  const emptySearch = query.trim().length > 0 && filteredSessions.length === 0

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      {/* 顶部只留常驻搜索框；新建对话与主页重复，已移除 */}
      <div className={styles.top}>
        <div className={styles.searchBar}>
          <span className={styles.searchIcon} aria-hidden="true">
            <IconSearchOutline16 />
          </span>
          <input
            ref={searchInputRef}
            type="search"
            className={styles.searchInput}
            value={query}
            placeholder={t('siderSearchPlaceholder')}
            aria-label={t('siderSearch')}
            onChange={onQueryChange}
            onKeyDown={onSearchKeyDown}
          />
          {query.trim() ? (
            <IconButton
              className={styles.searchAction}
              icon={<IconCloseOutline16 />}
              aria-label={t('siderSearchClear')}
              onClick={onSearchAction}
            />
          ) : null}
        </div>
        {mobile ? null : (
          <IconButton
            size="m"
            tone="primary"
            className={styles.headerButton}
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={collapseSider}
          />
        )}
      </div>

      <div className={styles.scroll}>
        <div className={styles.nav}>
          <button type="button" className={styles.navItem} onClick={openPersona}>
            <span className={styles.navIcon}>
              <IconEditOutline16 />
            </span>
            <span className={styles.navLabel}>{t('siderPersona')}</span>
          </button>
          <button type="button" className={styles.navItem} onClick={openMemory}>
            <span className={styles.navIcon}>
              <IconDataOutline16 />
            </span>
            <span className={styles.navLabel}>{t('siderMemory')}</span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            aria-expanded={archivedOpen}
            onClick={toggleArchived}
          >
            <span className={styles.navIcon}>
              <ArchiveIcon />
            </span>
            <span className={styles.navLabel}>
              {archivedSessions.length > 0
                ? t('siderArchivedCount', { count: archivedSessions.length })
                : t('siderArchived')}
            </span>
            <span className={clsx(styles.navChevron, archivedOpen && styles.navChevronOpen)}>
              <IconChevronDownOutline14 />
            </span>
          </button>
          {archivedOpen ? (
            archivedSessions.length === 0 ? (
              <div className={styles.archivedEmpty}>{t('siderArchivedEmpty')}</div>
            ) : (
              <div className={styles.archivedList} onClick={onArchivedClick}>
                {archivedSessions.map((session) => {
                  const role = roleById.get(session.roleId)
                  return (
                    <button
                      key={session.id}
                      type="button"
                      className={styles.archivedItem}
                      data-restore-id={session.id}
                    >
                      {role ? (
                        <RoleAvatar role={role} size="s" />
                      ) : (
                        <span className={styles.archivedAvatarPlaceholder} />
                      )}
                      <span className={styles.archivedTitle}>
                        {session.title || t('untitledChat')}
                      </span>
                      <span className={styles.restoreIcon}>
                        <IconRefreshOutline16 />
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          ) : null}
        </div>

        <div className={styles.list}>
          {groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  role={roleById.get(session.roleId)}
                  active={session.id === activeId}
                  now={now}
                  onArchive={archive}
                  onExport={exportOne}
                  onDelete={openDelete}
                />
              ))}
            </div>
          ))}
          {emptySearch ? <div className={styles.empty}>{t('siderSearchEmpty')}</div> : null}
        </div>
      </div>

      {/* 底部只留设置齿轮，靠右对齐；safe-bottom 由 .sider/.mobile 的 padding 保证 */}
      <div className={styles.bottom}>
        <IconButton
          size="xl"
          tone="primary"
          className={styles.settingsButton}
          icon={<IconSettingsOutline16 />}
          tooltip={t('settings')}
          tooltipPlacement="top"
          onClick={openSettingsPage}
        />
      </div>

      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={closeDeleteModal}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={cancelDelete}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={deletePending} onClick={confirmDelete}>
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
    </div>
  )
}

/**
 * 移动端抽屉：常驻挂载（拖拽过程中要跟手），位移由 frame 上的 `--drawer-progress` 决定。
 * `useMobileSider().open` 是逻辑开合状态；视觉一律看 `--drawer-progress`。
 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  const inMotion = useDrawerMotion((state) => state.progress > 0)
  const drawerRef = useRef<HTMLDivElement>(null)
  const visible = open || inMotion

  // 完全关闭时把抽屉移出无障碍树与 Tab 顺序；视觉位移仍由 CSS 变量负责
  useEffect(() => {
    const drawer = drawerRef.current
    if (!drawer) {
      return
    }
    if (visible) {
      drawer.removeAttribute('inert')
    } else {
      drawer.setAttribute('inert', '')
    }
  }, [visible])

  return (
    <>
      <div
        className={styles.drawerMask}
        style={inMotion ? MASK_INTERACTIVE : MASK_PASSIVE}
        onClick={closeMobileSider}
      />
      <div ref={drawerRef} className={styles.drawer} aria-hidden={visible ? undefined : true}>
        <Sider mobile />
      </div>
    </>
  )
}
