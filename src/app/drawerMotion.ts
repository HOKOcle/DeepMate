/**
 * 侧边栏抽屉的动画状态（ChatGPT 安卓版手感）。
 *
 * - `progress`：0=完全关闭，1=完全打开。App 把它写到 frame 的 `--drawer-progress` 上，
 *   主内容据此右移、轻微缩小、变暗（「被挤开」），抽屉据此从左侧滑出；
 * - `phase`：idle=由 CSS transition 收尾；drag=手指跟手（此期间禁用 transition）。
 *
 * 抽屉是否「逻辑打开」仍由 `components/sider/mobileSiderState.ts` 的 open 维护，
 * 这里只负责连续位移，避免两个 store 同时决定视觉。
 */
import { create } from 'zustand'

export type DrawerPhase = 'idle' | 'drag' | 'settle'

type DrawerMotionState = {
  progress: number
  phase: DrawerPhase
}

export const useDrawerMotion = create<DrawerMotionState>(() => ({ progress: 0, phase: 'idle' }))

/** 手指拖动中：立即改位移，禁用过渡 */
export const dragDrawer = (progress: number) => {
  useDrawerMotion.setState({ progress: Math.min(1, Math.max(0, progress)), phase: 'drag' })
}

/** 松手/外部调用：先启用过渡，再设置目标位移 */
export const settleDrawer = (open: boolean) => {
  useDrawerMotion.setState({ phase: 'settle' })
  requestAnimationFrame(() => {
    useDrawerMotion.setState({ progress: open ? 1 : 0 })
    window.setTimeout(() => {
      // 只有仍是 settle 才回到 idle，避免覆盖新的拖动
      if (useDrawerMotion.getState().phase === 'settle') {
        useDrawerMotion.setState({ phase: 'idle' })
      }
    }, 300)
  })
}

/** 无动画地对齐到某个状态（例如桌面端/卸载时） */
export const snapDrawer = (open: boolean) => {
  useDrawerMotion.setState({ progress: open ? 1 : 0, phase: 'idle' })
}
