import { useMemo } from 'react'

/** 挂载后 4 秒内视为「新出现」；虚拟滚动把旧消息重新挂载时不再重复播放入场动效 */
const ENTER_ANIMATION_WINDOW_MS = 4000

export const useEnterAnimation = (createdAt: number): boolean =>
  useMemo(() => Date.now() - createdAt < ENTER_ANIMATION_WINDOW_MS, [createdAt])
