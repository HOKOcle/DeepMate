import { memo, useCallback, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { latestSummaryHint, manualSummarize, type SummaryHint } from '../../services/summary/manager.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from './SummaryHintBar.module.css'

/** 后台摘要在本轮结束后才落盘：只做一次延迟刷新，不轮询 */
const SUMMARY_REFRESH_DELAY = 2500

/**
 * 聊天顶部摘要淡提示（规格 §8）：有摘要时显示一行淡提示，点开弹窗看全文；
 * 轮次结束 / 会话切换后刷新，弹窗内提供「重新整理」手动触发。
 */
export const SummaryHintBar = memo(function SummaryHintBar({
  session,
  streaming,
  lastMessageId,
}: {
  session: Session
  streaming: boolean
  lastMessageId: string | undefined
}) {
  const t = useTranslate()
  const [hint, setHint] = useState<SummaryHint | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    let timer = 0
    const load = () => {
      void latestSummaryHint(session.id)
        .then((next) => {
          if (active) {
            setHint(next)
          }
        })
        .catch(() => undefined)
    }
    load()
    if (!streaming) {
      // 自动摘要在回答结束后的空闲阶段执行，稍后再读一次即能拿到
      timer = window.setTimeout(load, SUMMARY_REFRESH_DELAY)
    }
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [session.id, lastMessageId, streaming])

  const summarize = useCallback(async () => {
    if (busy) {
      return
    }
    setBusy(true)
    try {
      const ok = await manualSummarize(session)
      if (ok) {
        const next = await latestSummaryHint(session.id)
        setHint(next)
        showToast({ key: 'chatSummaryRefreshed' })
      } else {
        showToast({ key: 'chatSummaryRefreshFailed', type: 'error' })
      }
    } catch {
      showToast({ key: 'chatSummaryRefreshFailed', type: 'error' })
    } finally {
      setBusy(false)
    }
  }, [busy, session])

  if (!hint) {
    return null
  }
  return (
    <>
      <button type="button" className={styles.bar} onClick={() => setOpen(true)}>
        {t('memorySummaryHint')}
      </button>
      {open ? (
        <Modal
          title={t('memorySummaryTitle')}
          closable
          onClose={() => {
            if (!busy) {
              setOpen(false)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={busy} onClick={() => setOpen(false)}>
                {t('close')}
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void summarize()}>
                {t('chatSummaryRefresh')}
              </Button>
            </>
          }
        >
          <div className={styles.text}>{hint.text || t('memorySummaryEmpty')}</div>
        </Modal>
      ) : null}
    </>
  )
})
