import { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../i18n/index.js'
import { initSettingsFile, setApiKey, useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { onAppLaunch, warmRole } from '../services/companion/hooks.js'
import { activeRole, loadRoles, useRoles } from '../services/roles/roles.js'
import { initVfs, isFileSystemAvailable } from '../services/storage/vfs.js'
import { isNative } from '../services/platform/index.js'
import { loadApiKeyUnencrypted } from '../services/security/deviceAuth.js'
import { hasVault, initVault, needsKeyReentry, unlockVault } from '../services/security/keyVault.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { SettingsPage } from '../components/settings/SettingsPage.js'
import { PinGate } from '../components/settings/PinGate.js'
import { PinSetup } from '../components/settings/PinSetup.js'
import { RoleSelectPage } from '../components/roles/RoleSelectPage.js'
import { RoleEditorPage } from '../components/roles/RoleEditorPage.js'
import { MemoryPage } from '../components/memory/MemoryPage.js'
import { UsagePanel } from '../components/settings/UsagePanel.js'
import { Toast } from '../components/base/Toast.js'
import { onUploadNotice } from '../services/attachments.js'
import { showToast } from '../components/base/toastState.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider, openMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import {
  canGoBack,
  goBack,
  resetToChat,
  settingsBack,
  startNewChat,
  useCurrentPage,
  useUiStore,
  type UiPage,
} from './uiStore.js'
import { setupRipple } from './ripple.js'
import { dragDrawer, settleDrawer, snapDrawer, useDrawerMotion } from './drawerMotion.js'
import styles from './App.module.css'

type LockState = 'loading' | 'setup' | 'locked' | 'open'

/** 整页层：key 稳定 → 组件实例在转场期间不重建 */
type PageLayer = { key: string; page: UiPage; entering: boolean; exiting: boolean }

/** 同一逻辑页面：settings 的 section 变化不重建页面实例（由设置页内部自己转场） */
const sameLogicalPage = (a: UiPage, b: UiPage): boolean => {
  if (a.name !== b.name) {
    return false
  }
  if (a.name === 'roleEditor' && b.name === 'roleEditor') {
    return a.roleId === b.roleId
  }
  if (a.name === 'usage' && b.name === 'usage') {
    return a.chatId === b.chatId && a.messageId === b.messageId
  }
  return true
}

/** 页面栈里除聊天页之外的整页内容；转场时同一份渲染用于「进入」和「退出」两层 */
const PageBody = ({ page }: { page: UiPage }) => {
  switch (page.name) {
    case 'roles':
      return <RoleSelectPage />
    case 'roleEditor':
      return <RoleEditorPage roleId={page.roleId} />
    case 'memory':
      return <MemoryPage />
    case 'settings':
      return <SettingsPage page={page} />
    default:
      return null
  }
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const fontSize = useSettings((state) => state.fontSize)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const rolesReady = useRoles((state) => state.ready)
  const roleCount = useRoles((state) => state.roles.length)
  const activeRoleObj = useRoles((state) =>
    state.activeRoleId === null
      ? undefined
      : state.roles.find((role) => role.id === state.activeRoleId)
  )
  const [lock, setLock] = useState<LockState>('loading')
  const [bootError, setBootError] = useState(false)
  const page = useCurrentPage()
  const mobileSiderOpen = useMobileSider((state) => state.open)
  const stack = useUiStore((state) => state.stack)
  const drawerPhase = useDrawerMotion((state) => state.phase)
  const drawerProgress = useDrawerMotion((state) => state.progress)
  /**
   * 整页层缓存：页面实例一直挂载，只有真正退出（pop 完成退出动画）才销毁。
   * 前进时旧页保留在下面（隐藏），返回时复用同一实例（滚动位置、页面内状态都在）；
   * 离开的页先播 240ms 滑出动画，再卸载。
   */
  const [pageLayers, setPageLayers] = useState<PageLayer[]>([])
  const layerSeq = useRef(0)
  const [chatMotion, setChatMotion] = useState<'expand' | 'welcome' | null>(null)
  const previousActiveRef = useRef(activeId)
  const motionTimerRef = useRef(0)

  // 抽屉位移写到 frame 的 CSS 变量（主内容与抽屉都读它）
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) {
      return
    }
    frame.style.setProperty('--drawer-progress', String(drawerProgress))
    frame.style.setProperty('--drawer-transition', drawerPhase === 'drag' ? '0ms' : '260ms')
    frame.dataset.drawerDragging = drawerPhase === 'drag' ? 'true' : 'false'
  }, [drawerProgress, drawerPhase, frameRef])

  // 逻辑开关变化（汉堡按钮 / 点遮罩）→ 驱动动画；拖动进行中不打断
  useEffect(() => {
    if (!isMobile) {
      snapDrawer(false)
      return
    }
    if (useDrawerMotion.getState().phase === 'drag') {
      return
    }
    settleDrawer(mobileSiderOpen)
  }, [mobileSiderOpen, isMobile])

  // 页面栈 → 整页层：同步增删，离开的页保留到退出动画结束
  useEffect(() => {
    const desired = stack.slice(1).filter((item) => item.name !== 'usage')
    setPageLayers((previous) => {
      let changed = false
      const next = previous.map((layer) => ({ ...layer }))
      const matched = new Set<string>()
      for (const layer of next) {
        if (layer.exiting) {
          continue
        }
        const target = desired.find((item) => sameLogicalPage(item, layer.page))
        if (target) {
          if (layer.page !== target) {
            layer.page = target
            changed = true
          }
          matched.add(layer.key)
        }
      }
      for (const layer of next) {
        if (layer.exiting || matched.has(layer.key)) {
          continue
        }
        layer.exiting = true
        layer.entering = false
        changed = true
      }
      for (const item of desired) {
        if (next.some((layer) => !layer.exiting && sameLogicalPage(layer.page, item))) {
          continue
        }
        layerSeq.current += 1
        next.push({ key: `layer-${layerSeq.current}`, page: item, entering: true, exiting: false })
        changed = true
      }
      if (!changed) {
        return previous
      }
      const rank = (layer: PageLayer) => {
        if (layer.exiting) {
          return 1000
        }
        const index = desired.findIndex((item) => sameLogicalPage(item, layer.page))
        return index < 0 ? 999 : index
      }
      next.sort((a, b) => rank(a) - rank(b))
      return next
    })
  }, [stack])

  // 入场动画播完后清标记；退场动画播完后真正卸载页面
  useEffect(() => {
    const timers: number[] = []
    for (const layer of pageLayers) {
      if (layer.entering) {
        const key = layer.key
        timers.push(
          window.setTimeout(
            () =>
              setPageLayers((previous) =>
                previous.map((item) => (item.key === key ? { ...item, entering: false } : item))
              ),
            300
          )
        )
      }
      if (layer.exiting) {
        const key = layer.key
        timers.push(
          window.setTimeout(
            () => setPageLayers((previous) => previous.filter((item) => item.key !== key)),
            280
          )
        )
      }
    }
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer)
      }
    }
  }, [pageLayers])

  // 主页 ↔ 聊天：输入框从底部展开成全屏 / 回到主页淡入
  useEffect(() => {
    const previous = previousActiveRef.current
    previousActiveRef.current = activeId
    if (previous === activeId) {
      return
    }
    setChatMotion(previous === null ? 'expand' : activeId === null ? 'welcome' : null)
    window.clearTimeout(motionTimerRef.current)
    motionTimerRef.current = window.setTimeout(() => setChatMotion(null), 340)
  }, [activeId])

  useEffect(
    () => () => {
      window.clearTimeout(motionTimerRef.current)
    },
    []
  )

  /**
   * 抽屉手势（ChatGPT 安卓版手感）：
   * - 抽屉关闭：聊天页（含已有对话）任意位置左滑、或任意页左边缘右滑 → 抽屉跟手拉出；
   * - 抽屉打开：右滑关闭（任意非输入区域）；
   * - 松手按位移 + 速度决定开/合；主内容同时右移、缩小、变暗（CSS 变量驱动）；
   * - 纵向滚动优先，手势只在横向占优时接管。
   *
   * 同时监听 touch 与 pointer：Android WebView 上 pointer 事件在触摸序列中可能被吞，
   * touch 事件是兜底；两者用「最近 1s 内是否见过 touchstart」去重，避免同一次触摸被处理两遍。
   */
  useEffect(() => {
    if (!isMobile) {
      return
    }
    let tracking = false
    let horizontal = false
    let startX = 0
    let startY = 0
    let lastEndX = 0
    let mode: 'open' | 'close' = 'open'
    let lastTouchAt = 0

    const drawerWidth = () => Math.min(window.innerWidth * 0.86, 340)
    /** 与 Android 系统边缘返回手势保持距离：左边缘起手不接管 */
    const EDGE_GUARD = 24
    /** 松手切换阈值：超过屏幕宽度 20% 才算，防误触 */
    const SWITCH_RATIO = 0.2
    const openedNow = () => useMobileSider.getState().open
    const swallowNextClick = () => {
      const swallow = (event: Event) => {
        event.preventDefault()
        event.stopPropagation()
      }
      window.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 80)
    }
    const point = (x: number, y: number) => {
      const opened = openedNow()
      const onChat = page.name === 'chat'
      // 左侧边缘留给 Android 系统返回手势，避免两者抢手势
      if (x <= EDGE_GUARD) {
        return false
      }
      if (opened) {
        mode = 'close'
      } else if (onChat) {
        mode = 'open'
      } else {
        // 其它页面不响应滑动，保留顶部按钮入口
        return false
      }
      startX = x
      startY = y
      lastEndX = x
      tracking = true
      horizontal = false
      return true
    }
    const moveTo = (x: number, y: number, prevent: () => void) => {
      if (!tracking) {
        return
      }
      const dx = x - startX
      const dy = y - startY
      if (!horizontal) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) {
          return
        }
        // 纵向为主 → 让页面正常滚动
        if (Math.abs(dy) > Math.abs(dx) * 1.1) {
          tracking = false
          return
        }
        horizontal = true
      }
      lastEndX = x
      const width = drawerWidth()
      let raw: number
      if (mode === 'open') {
        // 会话页只认向右滑；向左滑直接放弃，交给页面/系统处理
        if (dx <= 0) {
          tracking = false
          return
        }
        raw = dx / width
      } else {
        // 侧边栏只认向左滑关闭；向右滑放弃
        if (dx >= 0) {
          tracking = false
          return
        }
        raw = 1 + dx / width
      }
      dragDrawer(Math.min(1, Math.max(0, raw)))
      prevent()
    }
    const finish = () => {
      if (!tracking) {
        return
      }
      const moved = horizontal
      tracking = false
      if (!moved) {
        return
      }
      swallowNextClick()
      const dx = lastEndX - startX
      const threshold = window.innerWidth * SWITCH_RATIO
      const opening = mode === 'open'
      // 只按滑动距离判断，不再依赖速度；不到阈值就弹回原位
      const targetOpen = opening ? dx >= threshold : -dx < threshold
      if (targetOpen !== openedNow()) {
        if (targetOpen) {
          openMobileSider()
        } else {
          closeMobileSider()
        }
      }
      settleDrawer(targetOpen)
    }
    const cancel = () => {
      if (!tracking) {
        return
      }
      tracking = false
      settleDrawer(openedNow())
    }

    const isInteractive = (target: EventTarget | null) =>
      target instanceof Element &&
      Boolean(
        target.closest(
          'input, textarea, select, button, a, [role="button"], [role="switch"], [contenteditable="true"], [data-no-drawer-gesture]'
        )
      )

    // ---- touch ----
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) {
        return
      }
      lastTouchAt = performance.now()
      // 侧边栏打开时允许从任意位置左滑关闭（侧边栏里大多是按钮）
      if (!openedNow() && isInteractive(event.target)) {
        return
      }
      point(touch.clientX, touch.clientY)
    }
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) {
        return
      }
      moveTo(touch.clientX, touch.clientY, () => event.preventDefault())
    }
    const onTouchEnd = () => finish()

    // ---- pointer 兜底（touch 没触发时）----
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        return
      }
      if (performance.now() - lastTouchAt < 1000) {
        return
      }
      if (!openedNow() && isInteractive(event.target)) {
        return
      }
      point(event.clientX, event.clientY)
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        return
      }
      if (performance.now() - lastTouchAt < 1000) {
        return
      }
      moveTo(event.clientX, event.clientY, () => event.preventDefault())
    }
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        finish()
      }
    }

    document.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    window.addEventListener('touchcancel', cancel)
    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      document.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', cancel)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [isMobile, page.name, activeId, lock, ready, frameRef])

  usePreventPageScroll(isMobile)

  // 全局按下反馈（规格 §11.0.1）：卸载时解除监听
  useEffect(() => setupRipple(), [])

  // 字号 14–24px：写 body 上的字号变量（theme.css 在 body 里定义同名变量，root 会被覆盖）
  useEffect(() => {
    document.body.style.setProperty('--ds-font-size-m', `${fontSize}px`)
  }, [fontSize])

  // 「减少动效」设置与系统偏好（规格 §11.8）：给根节点挂类，CSS 统一降级
  const lowMotion = useSettings((state) => state.lowMotion)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => {
      document.documentElement.classList.toggle('ds-reduced-motion', lowMotion || query.matches)
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [lowMotion])

  // 通知点击进入对应会话（规格 §10.5）
  useEffect(() => {
    const onOpenChat = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail
      if (typeof detail === 'string' && detail) {
        resetToChat()
        selectSession(detail)
      }
    }
    window.addEventListener('remember2:open-chat', onOpenChat)
    return () => window.removeEventListener('remember2:open-chat', onOpenChat)
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])
  // 进入非聊天页面时收起抽屉
  useEffect(closeMobileSider, [page.name])

  // Android 返回键（规格 §18.2）：可回退则回退，否则交给原生退到桌面。
  // 原生按事件是否 preventDefault 判断 Web 是否已处理。
  useEffect(() => {
    const onBack = (event: Event) => {
      // 抽屉打开时先收抽屉
      if (isMobile && mobileSiderOpen) {
        closeMobileSider()
        event.preventDefault()
        return
      }
      // 设置子页 → 设置首页（逐级返回）
      if (settingsBack()) {
        event.preventDefault()
        return
      }
      if (canGoBack()) {
        goBack()
        event.preventDefault()
      }
    }
    window.addEventListener('remember2:back', onBack)
    return () => window.removeEventListener('remember2:back', onBack)
  }, [isMobile, mobileSiderOpen])

  // 原生能力事件：通知点进会话、闹钟到点补一次主动开口判断、切后台停录音（规格 §18.2/§10.4）
  useEffect(() => {
    let cleanup: (() => void) | undefined
    void import('../services/platform/index.js').then((platform) => {
      const offChat = platform.openChatFromNotification((chatId) => {
        resetToChat()
        selectSession(chatId)
      })
      const offAlarm = platform.onProactiveAlarm(() => {
        void import('../services/proactive/scheduler.js')
          .then((scheduler) => scheduler.checkProactiveOnLaunch())
          .catch(() => undefined)
      })
      const offState = platform.onAppStateChange({
        onPause: () => {
          void import('../services/speech/recorder.js')
            .then((recorder) => recorder.stopActiveRecording())
            .catch(() => undefined)
        },
      })
      cleanup = () => {
        offChat()
        offAlarm()
        offState()
      }
    })
    return () => cleanup?.()
  }, [])

  /** 解锁/首次填写 Key 之后的陪伴层初始化 */
  const openCompanion = useCallback(() => {
    const role = activeRole()
    if (!role) {
      // 没有角色卡：进入必选角色的新建对话流程
      startNewChat()
      return
    }
    const state = useChatStore.getState()
    const lastActive = state.sessions.reduce((latest, item) => Math.max(latest, item.updatedAt), 0)
    try {
      onAppLaunch(role, lastActive)
    } catch {
      // 后台任务失败不影响主界面
    }
    // 附件保留策略（规格 §13）：空闲时按时间段压缩/清理，不阻塞首屏
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(() => {
        void import('../services/retention/attachments.js')
          .then((retention) => retention.runAttachmentRetention())
          .catch(() => undefined)
      })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const bootstrap = async () => {
      try {
        // 1) 本地文件系统（规格 §4：数据落文件，不用 IndexedDB）
        await initVfs()
        // 2) 密钥保险箱与设置、角色、会话
        await initVault()
        await initSettingsFile()
        await loadRoles()
        await initChat()
        if (cancelled) {
          return
        }
        // 回到上次退出的会话；没有就停在空白页（规格 §11.1）
        const lastChatId = useSettings.getState().lastChatId
        if (lastChatId && useChatStore.getState().sessions.some((item) => item.id === lastChatId)) {
          selectSession(lastChatId)
        }
        // 手机端不设 App 内 PIN（设计决策）：Keystore 静默解密；没有密文时读「无锁屏兜底」的明文 Key。
        // 身份验证只在进入 API 设置页时做（见 ApiPage / deviceAuth.ts）。
        if (isNative()) {
          let nativeKey: string | null = null
          if (hasVault()) {
            nativeKey = await unlockVault('')
          }
          if (!nativeKey) {
            nativeKey = await loadApiKeyUnencrypted()
          }
          if (nativeKey) {
            setApiKey(nativeKey)
            setLock('open')
          } else {
            setLock('setup')
          }
        } else if (hasVault() || needsKeyReentry()) {
          setLock('locked')
        } else if (useSettings.getState().apiKey) {
          setLock('open')
        } else {
          setLock('setup')
        }
        if (!isFileSystemAvailable()) {
          // 老 WebView / 非安全上下文：明确告知本次数据不落盘，不静默降级
          showToast({ key: 'storageUnavailableWarning', type: 'error' })
        }
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('[app] bootstrap failed', error)
        if (!cancelled) {
          setBootError(true)
          setLock('open')
        }
      }
    }
    void bootstrap()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (lock === 'open') {
      openCompanion()
    }
  }, [lock, openCompanion])

  // 角色切换：刷新心情/卡片缓存（规格 §9/§6）
  useEffect(() => {
    if (activeRoleObj) {
      warmRole(activeRoleObj)
    }
  }, [activeRoleObj])

  // 清除全部数据后角色卡被删光：强制进入必选角色的新建对话流程
  useEffect(() => {
    if (lock === 'open' && rolesReady && roleCount === 0 && page.name === 'chat') {
      startNewChat()
    }
  }, [lock, rolesReady, roleCount, page.name])

  const onUnlocked = useCallback((apiKey: string) => {
    setApiKey(apiKey)
    setLock('open')
  }, [])

  const onSetupDone = useCallback((apiKey: string) => {
    setApiKey(apiKey)
    setLock('open')
  }, [])

  if (lock === 'loading' || (lock === 'open' && (!ready || !rolesReady))) {
    return (
      <div className={styles.frame}>
        <div className={styles.loadingView}>
          <div className={styles.loadingState} role="status" aria-live="polite">
            <span>{bootError ? t('sessionListLoadFailed') : t('sessionLoading')}</span>
          </div>
        </div>
      </div>
    )
  }

  if (lock === 'setup') {
    return (
      <>
        <PinSetup onDone={onSetupDone} mode={isNative() ? 'native' : 'pin'} />
        <Toast />
      </>
    )
  }

  if (lock === 'locked') {
    return (
      <>
        <PinGate onUnlocked={onUnlocked} />
        <Toast />
      </>
    )
  }

  // usage 是底部弹出的面板：聊天页仍然可见，不参与整页转场
  const activeLayer = pageLayers.filter((layer) => !layer.exiting).slice(-1)[0] ?? null
  const chatBehind = pageLayers.length > 0
  const chatMotionClass =
    chatMotion === 'expand' ? styles.chatExpand : chatMotion === 'welcome' ? styles.chatWelcome : undefined
  const chatBody =
    !ready || (activeId !== null && !session) ? (
      <div className={styles.loadingView}>
        {isMobile ? <MobileHeader /> : null}
        <div className={styles.loadingState} role="status" aria-live="polite">
          <span>
            {(!ready ? initError : sessionLoadError)
              ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
              : t('sessionLoading')}
          </span>
          {(!ready ? initError : sessionLoadError) ? (
            <Button
              variant="outlined"
              size="m"
              onClick={() => {
                if (!ready) {
                  void initChat()
                } else if (activeId !== null) {
                  selectSession(activeId)
                }
              }}
            >
              {t('retry')}
            </Button>
          ) : null}
        </div>
      </div>
    ) : session ? (
      <SessionView session={session} streaming={streaming} siderCollapsed={siderCollapsed} />
    ) : (
      <Welcome />
    )

  return (
    <>
      <div
        ref={frameRef}
        className={styles.frame}
        data-overlay={chatBehind ? 'true' : 'false'}
      >
        {isMobile ? <MobileSider /> : siderCollapsed ? null : <Sider />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            <div
              key={activeId ?? 'welcome'}
              className={clsx(styles.chatStage, chatMotionClass)}
              aria-hidden={chatBehind ? 'true' : undefined}
            >
              {chatBody}
            </div>
            {pageLayers.map((layer, index) => {
              const active = layer === activeLayer && !layer.exiting
              return (
                <div
                  key={layer.key}
                  className={clsx(
                    styles.pageLayer,
                    layer.entering && styles.pageEnter,
                    layer.exiting && styles.pageExitRight,
                    !active && !layer.exiting && styles.pageHidden
                  )}
                  style={{ zIndex: 2 + index }}
                  aria-hidden={active ? undefined : 'true'}
                >
                  <PageBody page={layer.page} />
                </div>
              )
            })}
          </div>
        </main>
        <SearchPanel />
      </div>
      {page.name === 'usage' ? (
        <UsagePanel chatId={page.chatId} messageId={page.messageId} />
      ) : null}
      <Toast />
    </>
  )
}

/** 供「清除全部」完成后回到聊天页 */
export const finishDataReset = () => resetToChat()
