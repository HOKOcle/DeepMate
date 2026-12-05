/**
 * 设置整页（规格 §11.6）：入口在 `app/uiStore.ts` 的页面栈 `{ name: 'settings', section }`。
 *
 * 首页是分组卡片（API / 外观 / 记忆 / 状态 / 数据 / 关于），点进去是子页；
 * 子页内返回上一级设置分组，首页返回才退出设置。移动端与桌面端同一套结构。
 *
 * 页面内的 section 以 `useCurrentPage()` 的 `page.section` 为准（系统返回键才能逐级返回）：
 * 页面内跳转统一调用 `navigateSettings(section)`，不新增栈层。
 *
 * 实例保留：访问过的 section 首次渲染后一直留在 DOM 里（隐藏 pane 用 visibility，
 * 不用 display:none），切回时复用同一实例——滚动位置、输入框内容、局部 state 都还在；
 * 未访问的 section 不预渲染。本组件只用本地 state 保留「正在退场的上一页 / 方向」，
 * 用于渲染 240ms 的转场，转场结束后旧的可见 pane 变成隐藏 pane（不卸载）：
 * - 前进：新页从右侧滑入，旧页轻微左移 + 变暗；
 * - 返回：当前页向右滑出，上一页不位移（只做 0.98 → 1 的轻微 scale / 淡入）。
 * 系统「减少动画」时直接切换，不播放退场动画。
 */
import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  navigateSettings,
  settingsSectionDepth,
  useCurrentPage,
  type SettingsSection,
  type UiPage,
} from '../../app/uiStore.js'
import { useTranslate } from '../../i18n/index.js'
import {
  IconActivity20,
  IconDatabase20,
  IconInfo20,
  IconKey20,
  IconPalette20,
  IconSparkles20,
} from './SettingsIcons.js'
import { AboutPage } from './AboutPage.js'
import { ApiPage } from './ApiPage.js'
import { AppearancePage } from './AppearancePage.js'
import { ClearAllPage } from './ClearAllPage.js'
import { DataPage } from './DataPage.js'
import { MemorySettingsPage } from './MemorySettingsPage.js'
import { StatusPage } from './StatusPage.js'
import { StoragePage } from './StoragePage.js'
import {
  SettingCategoryRow,
  SettingsGroup,
  SettingsSubPage,
  prefersReducedMotion,
  useReducedMotionFlag,
} from './SettingsShared.js'
import { closeSettings } from './settingsDialogState.js'
import styles from './Settings.module.css'

const ROOT_SECTION: SettingsSection = 'general'

/** 转场时长（与 CSS 动画一致）；多留一点时间等动画结束再把旧页切成隐藏态 */
const TRANSITION_MS = 240
const CLEANUP_MS = TRANSITION_MS + 20

/**
 * 已知父子关系：`data ↔ storage/clear` 同为子页（depth 都是 1），
 * 只靠 depth 判断不出前进/返回，这里用父子关系兜底方向。
 */
const PARENT_SECTION: Record<SettingsSection, SettingsSection> = {
  general: 'general',
  api: 'general',
  appearance: 'general',
  memory: 'general',
  status: 'general',
  data: 'general',
  about: 'general',
  storage: 'data',
  clear: 'data',
}

type Direction = 'forward' | 'backward'

const directionOf = (from: SettingsSection, to: SettingsSection): Direction => {
  const fromDepth = settingsSectionDepth(from)
  const toDepth = settingsSectionDepth(to)
  if (toDepth !== fromDepth) {
    return toDepth > fromDepth ? 'forward' : 'backward'
  }
  return PARENT_SECTION[from] === to ? 'backward' : 'forward'
}

/** 正在退场的上一页；只用于渲染转场动画，结束后为 null（页面实例仍保留在 DOM） */
type OutgoingSection = { section: SettingsSection; direction: Direction }

export const SettingsPage = ({
  page: forcedPage,
}: {
  /**
   * App 会把每个整页层自己的 page 传进来（层被覆盖时栈顶可能已不是它）；
   * 不传时退回当前栈顶，便于单独渲染。
   */
  page?: Extract<UiPage, { name: 'settings' }>
} = {}) => {
  const currentPage = useCurrentPage()
  const page = forcedPage ?? currentPage
  // 跟随系统「减少动画」时关闭过渡（规格 §11.8）
  useReducedMotionFlag()
  if (page.name !== 'settings') {
    return null
  }
  return <SettingsRouter section={page.section} />
}

/**
 * 关闭上一页可能留下的浮层：页面实例保留后，弹窗 / 下拉不会再因为页面卸载而消失，
 * 切页前先检查 body 上的浮层，有就按一次 Esc（Modal 与 useDismiss 都监听它），
 * 避免隐藏页里的浮层继续盖在新页上或吞掉全局 Esc。
 */
const dismissLeavingOverlays = () => {
  const openOverlay = document.querySelector(
    '[role="dialog"][aria-modal="true"], [role="listbox"], [role="menu"]'
  )
  if (openOverlay) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  }
}

const SettingsRouter = ({ section }: { section: SettingsSection }) => {
  /** 访问过的 section：按首次访问顺序累积，首次渲染后不再卸载 */
  const [visited, setVisited] = useState<SettingsSection[]>(() => [section])
  /** 正在退场的上一页；只用于渲染 240ms 动画，结束后变回隐藏 pane（不卸载） */
  const [outgoing, setOutgoing] = useState<OutgoingSection | null>(null)
  const lastSection = useRef(section)
  const timer = useRef<number | null>(null)

  // 转场 class 必须在绘制前生效：用 layout effect，避免新页先以常态闪一帧
  useLayoutEffect(() => {
    // 新 section 立即加入已访问列表（维护在 effect 里，首次渲染后一直保留）
    setVisited((previous) => (previous.includes(section) ? previous : [...previous, section]))
    const from = lastSection.current
    lastSection.current = section
    if (from === section) {
      return
    }
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    // 离开的页面仍挂在 DOM 里：点过的位置 / 打开的浮层都要收拾掉
    dismissLeavingOverlays()
    if (document.activeElement instanceof HTMLElement) {
      const focused = document.activeElement
      if (focused !== document.body && focused.closest('[data-settings-pane]')) {
        focused.blur()
      }
    }
    // 减少动画：直接切换，不保留退场状态
    if (prefersReducedMotion()) {
      setOutgoing(null)
      return
    }
    setOutgoing({ section: from, direction: directionOf(from, section) })
    // 旧页保留到动画结束；之后只切 class，不卸载
    timer.current = window.setTimeout(() => {
      timer.current = null
      setOutgoing(null)
    }, CLEANUP_MS)
  }, [section])

  // 卸载时清理计时器（转场中被关闭设置页）
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
      }
    },
    []
  )

  const renderSection = (target: SettingsSection) => {
    switch (target) {
      case 'api':
        return <ApiPage onBack={() => navigateSettings(ROOT_SECTION)} />
      case 'appearance':
        return <AppearancePage onBack={() => navigateSettings(ROOT_SECTION)} />
      case 'memory':
        return <MemorySettingsPage onBack={() => navigateSettings(ROOT_SECTION)} />
      case 'status':
        return <StatusPage onBack={() => navigateSettings(ROOT_SECTION)} />
      case 'data':
        return <DataPage onBack={() => navigateSettings(ROOT_SECTION)} onNavigate={navigateSettings} />
      case 'storage':
        return <StoragePage onBack={() => navigateSettings('data')} />
      case 'clear':
        return <ClearAllPage onBack={() => navigateSettings('data')} />
      case 'about':
        return <AboutPage onBack={() => navigateSettings(ROOT_SECTION)} />
      default:
        return <SettingsRoot onClose={closeSettings} />
    }
  }

  const animating = outgoing !== null
  const direction = outgoing?.direction
  /**
   * 每个 pane 的 class：
   * - 正在退场 / 入场的两个 pane 播对应方向的动画（层级由 z-index 决定，返回时退场页在上层）；
   * - 当前页静止时是 paneIdle；
   * - 其余访问过的 pane 是 paneHidden（visibility:hidden + pointer-events:none，保留滚动位置）。
   */
  const paneClass = (target: SettingsSection) => {
    if (animating) {
      if (target === outgoing.section) {
        return direction === 'forward' ? styles.paneOutForward : styles.paneOutBackward
      }
      if (target === section) {
        return direction === 'forward' ? styles.paneInForward : styles.paneInBackward
      }
    }
    return target === section ? styles.paneIdle : styles.paneHidden
  }

  return (
    <>
      {visited.map((target) => {
        const active = target === section
        return (
          <div
            key={target}
            data-settings-pane={target}
            className={clsx(styles.pane, paneClass(target))}
            aria-hidden={active ? undefined : true}
          >
            {renderSection(target)}
          </div>
        )
      })}
    </>
  )
}

/** 设置首页：分组卡片入口 */
const SettingsRoot = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  return (
    <SettingsSubPage
      title={t('stCategories')}
      onBack={onClose}
      info={{ label: t('stInfo'), onClick: () => navigateSettings('about') }}
    >
      <SettingsGroup>
        <SettingCategoryRow
          label={t('stCatApi')}
          description={t('stCatApiDesc')}
          icon={<IconKey20 />}
          onClick={() => navigateSettings('api')}
        />
        <SettingCategoryRow
          label={t('stCatAppearance')}
          description={t('stCatAppearanceDesc')}
          icon={<IconPalette20 />}
          onClick={() => navigateSettings('appearance')}
        />
      </SettingsGroup>
      <SettingsGroup>
        <SettingCategoryRow
          label={t('stCatMemory')}
          description={t('stCatMemoryDesc')}
          icon={<IconSparkles20 />}
          onClick={() => navigateSettings('memory')}
        />
        <SettingCategoryRow
          label={t('stCatStatus')}
          description={t('stCatStatusDesc')}
          icon={<IconActivity20 />}
          onClick={() => navigateSettings('status')}
        />
      </SettingsGroup>
      <SettingsGroup>
        <SettingCategoryRow
          label={t('stCatData')}
          description={t('stCatDataDesc')}
          icon={<IconDatabase20 />}
          onClick={() => navigateSettings('data')}
        />
        <SettingCategoryRow
          label={t('stCatAbout')}
          description={t('stCatAboutDesc')}
          icon={<IconInfo20 />}
          onClick={() => navigateSettings('about')}
        />
      </SettingsGroup>
    </SettingsSubPage>
  )
}
