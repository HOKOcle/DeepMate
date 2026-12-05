import clsx from 'clsx'
import { memo, useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Role } from '../../services/companion/types.js'
import {
  deleteRole,
  loadRoles,
  setActiveRole,
  useRoles,
} from '../../services/roles/roles.js'
import { finishRoleSelection, pushPage } from '../../app/uiStore.js'
import { Button } from '../base/Button.js'
import { IconEditOutline16, IconTrashOutline16, NewChatIcon } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { RoleAvatar } from './RoleAvatar.js'
import styles from './RoleSelectPage.module.css'

const LONG_PRESS_MS = 500
/** 手指/鼠标移动超过 8px 视为滚动或拖拽，取消长按 */
const MOVE_TOLERANCE_SQ = 64

/** 单个圆形头像格子：点击选中，长按打开操作菜单（长按不触发选中） */
const RoleCell = memo(function RoleCell({
  role,
  selected,
  onSelect,
  onLongPress,
}: {
  role: Role
  selected: boolean
  onSelect: (id: string) => void
  onLongPress: (role: Role) => void
}) {
  const timer = useRef<number | null>(null)
  const longPressed = useRef(false)
  const startPoint = useRef({ x: 0, y: 0 })

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  // 长按计时器在卸载时清掉，避免在已卸载的列表上打开弹窗
  useEffect(() => clearTimer, [clearTimer])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) {
        return
      }
      longPressed.current = false
      startPoint.current = { x: event.clientX, y: event.clientY }
      clearTimer()
      timer.current = window.setTimeout(() => {
        timer.current = null
        longPressed.current = true
        onLongPress(role)
      }, LONG_PRESS_MS)
    },
    [clearTimer, onLongPress, role]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      const dx = event.clientX - startPoint.current.x
      const dy = event.clientY - startPoint.current.y
      if (dx * dx + dy * dy > MOVE_TOLERANCE_SQ) {
        clearTimer()
      }
    },
    [clearTimer]
  )

  const onClick = useCallback(() => {
    if (longPressed.current) {
      longPressed.current = false
      return
    }
    onSelect(role.id)
  }, [onSelect, role.id])

  const preventContextMenu = useCallback((event: { preventDefault: () => void }) => {
    event.preventDefault()
  }, [])

  return (
    <button
      type="button"
      className={clsx(styles.cell, selected && styles.cellSelected)}
      aria-pressed={selected}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={clearTimer}
      onPointerLeave={clearTimer}
      onPointerCancel={clearTimer}
      onContextMenu={preventContextMenu}
      onClick={onClick}
    >
      <span className={styles.avatarRing}>
        <RoleAvatar role={role} size="l" />
      </span>
      <span className={styles.name}>{role.name}</span>
    </button>
  )
})

/**
 * 角色选择页（规格 §5 / §11.2）：圆形头像网格，点选后底部「开始」。
 * 页面本身没有返回入口；新建对话必须先选角色的约束由 App 的 requireRole 控制。
 */
export const RoleSelectPage = () => {
  const t = useTranslate()
  const roles = useRoles((state) => state.roles)
  const ready = useRoles((state) => state.ready)
  const error = useRoles((state) => state.error)
  const activeRoleId = useRoles((state) => state.activeRoleId)
  const [selectedId, setSelectedId] = useState<string | null>(activeRoleId)
  const [menuRole, setMenuRole] = useState<Role | null>(null)
  const [deletingRole, setDeletingRole] = useState<Role | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const loading = useRef(false)

  // 直接进入本页（例如首次启动）时自己兜底加载角色；App 已加载时不会重复请求
  useEffect(() => {
    if (ready || loading.current) {
      return
    }
    loading.current = true
    void loadRoles().finally(() => {
      loading.current = false
    })
  }, [ready])

  // 选中的角色被删除或列表更新时，回到当前角色 / 第一个角色
  useEffect(() => {
    if (selectedId && roles.some((role) => role.id === selectedId)) {
      return
    }
    setSelectedId(activeRoleId ?? roles[0]?.id ?? null)
  }, [activeRoleId, roles, selectedId])

  const select = useCallback((id: string) => setSelectedId(id), [])
  const openMenu = useCallback((role: Role) => setMenuRole(role), [])
  const closeMenu = useCallback(() => setMenuRole(null), [])
  const openNewRole = useCallback(() => pushPage({ name: 'roleEditor', roleId: null }), [])
  const openEditRole = useCallback(() => {
    if (menuRole) {
      pushPage({ name: 'roleEditor', roleId: menuRole.id })
    }
    setMenuRole(null)
  }, [menuRole])
  const openDeleteRole = useCallback(() => {
    setDeletingRole(menuRole)
    setMenuRole(null)
  }, [menuRole])
  const cancelDelete = useCallback(() => {
    if (!deletePending) {
      setDeletingRole(null)
    }
  }, [deletePending])
  const confirmDelete = useCallback(async () => {
    if (!deletingRole || deletePending) {
      return
    }
    setDeletePending(true)
    try {
      await deleteRole(deletingRole.id)
      setDeletingRole(null)
      showToast({ key: 'roleSelectDeleted' })
    } catch {
      showToast({ key: 'roleSelectDeleteFailed', type: 'error' })
    } finally {
      setDeletePending(false)
    }
  }, [deletePending, deletingRole])
  const start = useCallback(() => {
    if (!selectedId) {
      return
    }
    setActiveRole(selectedId)
    finishRoleSelection()
  }, [selectedId])
  const retryLoad = useCallback(() => {
    void loadRoles()
  }, [])

  const showLoading = !ready && !error
  const showError = !ready && error

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.title}>{t('roleSelectTitle')}</div>
        <Button variant="outlined" size="m" className={styles.newButton} onClick={openNewRole}>
          <NewChatIcon />
          {t('roleSelectNew')}
        </Button>
      </div>
      <div className={styles.scroll}>
        {showLoading ? <div className={styles.state}>{t('roleSelectLoading')}</div> : null}
        {showError ? (
          <div className={styles.state}>
            <div>{t('roleSelectLoadFailed')}</div>
            <Button variant="outlined" size="m" onClick={retryLoad}>
              {t('roleSelectRetry')}
            </Button>
          </div>
        ) : null}
        {ready && roles.length === 0 ? (
          <div className={styles.state}>
            <div className={styles.stateTitle}>{t('roleSelectEmpty')}</div>
            <div className={styles.stateHint}>{t('roleSelectEmptyHint')}</div>
            <Button variant="primary" size="m" onClick={openNewRole}>
              <NewChatIcon />
              {t('roleSelectNew')}
            </Button>
          </div>
        ) : null}
        {roles.length > 0 ? (
          <>
            <div className={styles.hint}>{t('roleSelectHint')}</div>
            <div className={styles.grid}>
              {roles.map((role) => (
                <RoleCell
                  key={role.id}
                  role={role}
                  selected={role.id === selectedId}
                  onSelect={select}
                  onLongPress={openMenu}
                />
              ))}
            </div>
          </>
        ) : null}
      </div>
      <div className={styles.footer}>
        <Button variant="primary" size="l" block disabled={!selectedId} onClick={start}>
          {t('roleSelectStart')}
        </Button>
      </div>

      {menuRole ? (
        <Modal
          title={t('roleSelectMenuTitle')}
          closable
          onClose={closeMenu}
          footer={
            <Button variant="outlined" onClick={closeMenu}>
              {t('roleEditorCancel')}
            </Button>
          }
        >
          <div className={styles.menuRoleName}>{menuRole.name}</div>
          <div className={styles.actionList}>
            <button type="button" className={styles.actionRow} onClick={openEditRole}>
              <IconEditOutline16 />
              {t('roleSelectMenuEdit')}
            </button>
            <button
              type="button"
              className={clsx(styles.actionRow, styles.danger)}
              onClick={openDeleteRole}
            >
              <IconTrashOutline16 />
              {t('roleSelectMenuDelete')}
            </button>
          </div>
        </Modal>
      ) : null}

      {deletingRole ? (
        <Modal
          title={t('roleSelectDeleteTitle')}
          onClose={cancelDelete}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={cancelDelete}>
                {t('roleEditorCancel')}
              </Button>
              <Button variant="danger" disabled={deletePending} onClick={() => void confirmDelete()}>
                {t('roleSelectMenuDelete')}
              </Button>
            </>
          }
        >
          {t('roleSelectDeleteDescription', { name: deletingRole.name })}
        </Modal>
      ) : null}
    </div>
  )
}
