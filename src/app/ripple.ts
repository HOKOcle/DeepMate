/**
 * 全局按下反馈（水波纹 + 长按高亮，本轮要求四）。
 *
 * 用 document 级 pointerdown 委托实现：
 * - 水波纹：从手指按下那一点向四周缓慢扩散（约 420ms 内扩散并逐渐淡出），径向渐变，中心浓边缘透明；
 * - 长按高亮：按下即叠加一层低透明度「按压态」，按住期间一直保持，松手后约 240ms 淡出
 *   （上一版是亮一下立刻缩回去，这版修正为长按常亮）；
 * - 同一圆角卡片里有多行时，水波纹和高亮只落在**按下那一行/控件**上，行自身 `overflow:hidden`
 *   裁掉超出部分，不再整卡一起亮；
 * - 纵向滚动优先：手指以纵向移动为主时立即取消反馈；滑出元素取消；快速连点不堆叠；
 * - 减少动画时只做颜色变化，不缩放。
 */

const RIPPLE_CLASS = 'ds-ripple'
const PRESS_CLASS = 'ds-press'
const CLICKABLE =
  'button, a, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="option"], [data-ripple]'

/** 水波纹完整时长（扩散 + 淡出） */
const WAVE_MS = 480
/** 按压态淡出时长 */
const PRESS_FADE_MS = 240

type ActivePress = {
  host: HTMLElement
  wave: HTMLElement
  layer: HTMLElement
  restoreOverflow: string
  restorePosition: string
  removed: boolean
}

const active = new WeakMap<HTMLElement, ActivePress>()
let teardown: (() => void) | null = null

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

const cleanupHost = (press: ActivePress) => {
  if (press.removed) {
    return
  }
  press.removed = true
  if (active.get(press.host) === press) {
    active.delete(press.host)
  }
  press.wave.remove()
  press.layer.remove()
  press.host.style.overflow = press.restoreOverflow
  press.host.style.position = press.restorePosition
}

const start = (event: PointerEvent) => {
  if (event.pointerType === 'mouse' && event.button !== 0) {
    return
  }
  const target = event.target instanceof Element ? event.target : null
  const host = target?.closest<HTMLElement>(CLICKABLE)
  if (!host || host.hasAttribute('disabled') || host.getAttribute('aria-disabled') === 'true') {
    return
  }
  const previous = active.get(host)
  if (previous) {
    cleanupHost(previous)
  }
  const style = getComputedStyle(host)
  const restoreOverflow = host.style.overflow
  const restorePosition = host.style.position
  if (style.position === 'static') {
    host.style.position = 'relative'
  }
  if (style.overflow === 'visible') {
    host.style.overflow = 'hidden'
  }

  // 按压态：按住一直亮，松手淡出（需求「长按保持高亮」）
  const layer = document.createElement('span')
  layer.className = PRESS_CLASS
  layer.dataset.active = 'true'
  host.prepend(layer)

  // 水波纹：从按下点扩散并逐渐淡出
  const rect = host.getBoundingClientRect()
  const localX = event.clientX - rect.left
  const localY = event.clientY - rect.top
  const radius = Math.max(
    Math.hypot(localX, localY),
    Math.hypot(rect.width - localX, localY),
    Math.hypot(localX, rect.height - localY),
    Math.hypot(rect.width - localX, rect.height - localY)
  )
  const size = radius * 2
  const wave = document.createElement('span')
  wave.className = RIPPLE_CLASS
  wave.style.width = `${size}px`
  wave.style.height = `${size}px`
  wave.style.left = `${localX - radius}px`
  wave.style.top = `${localY - radius}px`
  if (reducedMotion()) {
    wave.dataset.reduced = 'true'
  }
  wave.addEventListener('animationend', () => wave.remove(), { once: true })
  host.prepend(wave)

  const press: ActivePress = {
    host,
    wave,
    layer,
    restoreOverflow,
    restorePosition,
    removed: false,
  }
  active.set(host, press)
  // 水波纹结束后只移除波纹节点；按压态继续保留
  window.setTimeout(() => {
    if (!press.removed) {
      wave.remove()
    }
  }, WAVE_MS + 80)

  const releasePress = () => {
    if (press.removed) {
      return
    }
    layer.dataset.active = 'false'
    layer.dataset.releasing = 'true'
    window.setTimeout(() => cleanupHost(press), PRESS_FADE_MS + 40)
  }

  const startX = event.clientX
  const startY = event.clientY
  const cleanupListeners = () => {
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('pointermove', onMove)
  }
  const onUp = () => {
    cleanupListeners()
    // 松手后水波纹自然放完，按压态淡出
    releasePress()
  }
  const onCancel = () => {
    cleanupListeners()
    cleanupHost(press)
  }
  const onMove = (moveEvent: PointerEvent) => {
    const dx = moveEvent.clientX - startX
    const dy = moveEvent.clientY - startY
    if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
      cleanupListeners()
      cleanupHost(press)
      return
    }
    if (!host.contains(moveEvent.target as Node)) {
      cleanupListeners()
      cleanupHost(press)
    }
  }
  window.addEventListener('pointerup', onUp, { once: true })
  window.addEventListener('pointercancel', onCancel, { once: true })
  window.addEventListener('pointermove', onMove)
}

/** 安装全局按下反馈；返回卸载函数（组件卸载时解除全部监听） */
export const setupRipple = (): (() => void) => {
  if (teardown) {
    return teardown
  }
  document.addEventListener('pointerdown', start, { passive: true })
  teardown = () => {
    document.removeEventListener('pointerdown', start)
    teardown = null
  }
  return teardown
}
