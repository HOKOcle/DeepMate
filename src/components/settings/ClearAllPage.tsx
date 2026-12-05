/**
 * 设置 → 数据 → 清除全部（规格 §11.6 / §17）：
 * 顶部「这一步不可撤销」、逐条列出会删除的数据与真实数量、不会删除的项、
 * 勾选框、滑动到 85% 才执行的确认条、执行中显示进度且不可中断，完成后回设置首页并提示「已清除」。
 *
 * 拖动自己用 pointer 事件实现，不引入第三方库。
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { navigateSettings } from '../../app/uiStore.js'
import { useTranslate } from '../../i18n/index.js'
import { clearCostLedger } from '../../services/cost/ledger.js'
import { clearAllData, countAllData, type DataCounts } from '../../services/reset.js'
import { IconCheckedOutline14 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { SettingsGroup, SettingsSubPage, formatBytes } from './SettingsShared.js'
import styles from './Settings.module.css'

/** 滑到 85% 以上松手才执行（规格 §11.6） */
const CONFIRM_RATIO = 0.85

type ClearPhase = 'idle' | 'running'

export const ClearAllPage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const [counts, setCounts] = useState<DataCounts | null>(null)
  const [countFailed, setCountFailed] = useState(false)
  const [checked, setChecked] = useState(false)
  const [phase, setPhase] = useState<ClearPhase>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)

  // 拖动状态：用 ref 存手指标量，state 只存位移像素，避免每次移动都建新对象
  const trackRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const drag = useRef({ active: false, startX: 0, max: 0, last: 0 })
  const runStarted = useRef(false)

  const loadCounts = async () => {
    setCountFailed(false)
    try {
      setCounts(await countAllData())
    } catch {
      setCountFailed(true)
    }
  }

  useEffect(() => {
    void loadCounts()
  }, [])

  const resetThumb = () => {
    // 松手回弹：交给 CSS transition，拖动中不加过渡
    setDragging(false)
    setOffset(0)
  }

  const runClear = async () => {
    if (runStarted.current || phase === 'running') {
      return
    }
    runStarted.current = true
    setPhase('running')
    setError(null)
    setProgress(0.01)
    try {
      await clearAllData((fraction) => {
        setProgress(Math.min(1, Math.max(0.01, fraction)))
      })
      // 台账属于「数据」的一部分，一起清掉（reset 只负责 chats/roles/history/staging）
      await clearCostLedger().catch(() => undefined)
      showToast({ key: 'stClearDone' })
      navigateSettings('general')
    } catch (clearError) {
      setPhase('idle')
      runStarted.current = false
      setError(
        t('stClearFailed', {
          message: clearError instanceof Error ? clearError.message : String(clearError),
        })
      )
      resetThumb()
    }
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 统计完成前不允许拖动，避免用户在没看到数量时误清除
    if (!checked || phase === 'running' || !counts) {
      return
    }
    const track = trackRef.current
    const thumb = thumbRef.current
    if (!track || !thumb) {
      return
    }
    const max = Math.max(0, track.clientWidth - thumb.clientWidth - 8)
    drag.current = { active: true, startX: event.clientX, max, last: 0 }
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current.active) {
      return
    }
    const next = Math.min(drag.current.max, Math.max(0, event.clientX - drag.current.startX))
    drag.current.last = next
    setOffset(next)
  }

  const finishDrag = () => {
    if (!drag.current.active) {
      return
    }
    const ratio = drag.current.max > 0 ? drag.current.last / drag.current.max : 0
    drag.current.active = false
    if (ratio >= CONFIRM_RATIO) {
      setOffset(drag.current.max)
      setDragging(false)
      void runClear()
      return
    }
    resetThumb()
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    finishDrag()
  }

  const onPointerCancel = () => {
    drag.current.active = false
    if (phase !== 'running') {
      resetThumb()
    }
  }

  const running = phase === 'running'
  const percent = Math.round(progress * 100)

  return (
    <SettingsSubPage title={t('stClearTitle')} onBack={running ? undefined : onBack}>
      <div className={styles.alert} role="alert">
        {t('stClearWarning')}
      </div>

      {countFailed ? (
        <div className={styles.alert} role="alert">
          {t('stClearCountFailed')}
          <button type="button" className={styles.inlineLink} onClick={() => void loadCounts()}>
            {t('stRetry')}
          </button>
        </div>
      ) : null}

      <SettingsGroup label={t('stClearWillDelete')}>
        {counts ? (
          <>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemSessions')}</span>
              </span>
              <span className={styles.rowAction}>
                <span className={styles.rowValue}>
                  {t('stClearItemSessionsValue', {
                    sessions: counts.sessions,
                    messages: counts.messages,
                  })}
                </span>
              </span>
            </div>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemCards')}</span>
              </span>
              <span className={styles.rowAction}>
                <span className={styles.rowValue}>
                  {t('stClearItemCardsValue', { cards: counts.cards })}
                </span>
              </span>
            </div>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemRoles')}</span>
              </span>
              <span className={styles.rowAction}>
                <span className={styles.rowValue}>
                  {t('stClearItemRolesValue', { roles: counts.roles })}
                </span>
              </span>
            </div>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemAttachments')}</span>
              </span>
              <span className={styles.rowAction}>
                <span className={styles.rowValue}>
                  {t('stClearItemAttachmentsValue', { size: formatBytes(counts.attachmentBytes) })}
                </span>
              </span>
            </div>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemMood')}</span>
              </span>
            </div>
            <div className={styles.groupRow}>
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{t('stClearItemSummaries')}</span>
              </span>
              <span className={styles.rowAction}>
                <span className={styles.rowValue}>
                  {t('stClearItemSummariesValue', { summaries: counts.summaries })}
                </span>
              </span>
            </div>
          </>
        ) : countFailed ? null : (
          <div className={styles.groupBlock}>
            <div className={styles.rowDesc}>{t('stClearCounting')}</div>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup label={t('stClearWillKeep')}>
        <div className={styles.groupRow}>
          <span className={styles.rowText}>
            <span className={styles.rowLabel}>{t('stClearKeepApiKey')}</span>
          </span>
        </div>
        <div className={styles.groupRow}>
          <span className={styles.rowText}>
            <span className={styles.rowLabel}>{t('stClearKeepSettings')}</span>
          </span>
        </div>
      </SettingsGroup>

      {error ? (
        <div className={styles.alert} role="alert">
          {error}
        </div>
      ) : null}

      <SettingsGroup label={t('stClearConfirm')}>
        <div className={styles.groupBlock}>
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            className={styles.clearCheck}
            disabled={running}
            onClick={() => setChecked((value) => !value)}
          >
            <span className={checked ? styles.clearCheckBoxOn : styles.clearCheckBox}>
              {checked ? <IconCheckedOutline14 /> : null}
            </span>
            {t('stClearCheckbox')}
          </button>

          <div
            ref={trackRef}
            className={`${styles.slideTrack} ${
              checked && counts ? styles.slideTrackArmed : styles.slideTrackLocked
            } ${dragging ? styles.slideTrackDragging : ''} ${
              running ? styles.slideTrackRunning : ''
            }`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            aria-disabled={!checked || running || !counts}
          >
            {!running ? (
              <span className={styles.slideLabel}>
                {dragging && offset > 0 ? t('stClearRelease') : t('stClearSlide')}
              </span>
            ) : (
              <span className={styles.slideProgressText}>
                {t('stClearRunning', { percent })}
              </span>
            )}
            <div
              ref={thumbRef}
              className={`${styles.slideThumb} ${
                !checked || !counts ? styles.slideThumbLocked : ''
              }`}
              style={{ transform: `translateX(${offset}px)` }}
            >
              {running ? <span className={styles.slidePercent}>{percent}%</span> : null}
            </div>
            {running ? (
              <span
                className={styles.slideProgress}
                style={{ width: `${percent}%` }}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              />
            ) : null}
          </div>
          <div className={styles.slideHint}>
            {checked ? t('stClearRelease') : t('stClearNotAllowed')}
          </div>
        </div>
      </SettingsGroup>
    </SettingsSubPage>
  )
}
