/**
 * 设置 → 数据 → 导入历史并提炼（规格 §15）。
 *
 * 流程：选上游 ZIP v3 + 目标角色 → 进入「待提炼」池（不直接并入当前对话） →
 * 展示预计花费 → 开始 / 暂停 / 继续提炼，每 20 条一批、只从用户文本抽取。
 * 提炼前要求已填写 API Key（服务端会抛 $archiveNoApiKey）。
 */
import { useEffect, useMemo, useState } from 'react'
import { translate, useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { PoolMeta } from '../../services/dataTypes.js'
import { formatAmount } from '../../services/cost/pricing.js'
import { useRoles } from '../../services/roles/roles.js'
import {
  estimateExtractionCost,
  importHistoryToPool,
  listPool,
  pauseExtraction,
  resumeExtraction,
  startExtraction,
} from '../../services/historyExtract/pool.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import styles from './Settings.module.css'

const errorText = (error: unknown): string => {
  if (error && typeof error === 'object' && 'key' in error) {
    return translate((error as { key: TranslationKey }).key)
  }
  return error instanceof Error ? error.message : String(error)
}

const progressPercent = (meta: PoolMeta): number => {
  if (meta.sessions <= 0) {
    return 0
  }
  return Math.min(100, Math.round((meta.progress / meta.sessions) * 100))
}

export const HistoryExtractDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const roles = useRoles((state) => state.roles)
  const activeRoleId = useRoles((state) => state.activeRoleId)
  const [roleId, setRoleId] = useState(() => activeRoleId ?? roles[0]?.id ?? '')
  const [pools, setPools] = useState<PoolMeta[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [progress, setProgress] = useState<{ importId: string; done: number; total: number } | null>(
    null
  )

  const roleOptions = useMemo(
    () => roles.map((role) => ({ value: role.id, label: role.name })),
    [roles]
  )

  const refreshPools = async () => {
    try {
      const list = await listPool()
      setPools(list)
      const next: Record<string, number> = {}
      for (const pool of list) {
        next[pool.importId] = await estimateExtractionCost(pool.importId).catch(() => 0)
      }
      setCosts(next)
    } catch (loadError) {
      setError(errorText(loadError))
    }
  }

  useEffect(() => {
    void refreshPools()
  }, [])

  const importFile = async (file: File) => {
    if (!roleId) {
      setError(t('stHistoryNoRoles'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await importHistoryToPool(file, roleId)
      setNotice(t('stHistoryPoolImported', { sessions: result.sessions }))
      await refreshPools()
    } catch (importError) {
      setError(errorText(importError))
    } finally {
      setBusy(false)
    }
  }

  const runExtraction = async (meta: PoolMeta, resume: boolean) => {
    if (!roleId) {
      setError(t('stHistoryNoRoles'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    setProgress({ importId: meta.importId, done: 0, total: meta.sessions })
    try {
      const onProgress = (done: number, total: number) =>
        setProgress({ importId: meta.importId, done, total })
      const result: unknown = resume
        ? await resumeExtraction(meta.importId, onProgress)
        : await startExtraction(meta.importId, roleId, onProgress)
      setNotice(
        typeof result === 'number'
          ? t('stHistoryDone', { cards: result })
          : t('stHistoryDone', { cards: 0 })
      )
      await refreshPools()
    } catch (extractError) {
      setError(errorText(extractError))
      await refreshPools()
    } finally {
      setProgress(null)
      setBusy(false)
    }
  }

  const pause = async (meta: PoolMeta) => {
    try {
      await pauseExtraction(meta.importId)
      await refreshPools()
    } catch (pauseError) {
      setError(errorText(pauseError))
    }
  }

  const runningPercent = progress
    ? Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100))
    : 0

  return (
    <Modal
      title={t('stDataImportHistory')}
      onClose={busy ? () => undefined : onClose}
      footer={
        <div className={styles.modalActions}>
          <Button variant="outlined" size="m" disabled={busy} onClick={onClose}>
            {t('close')}
          </Button>
        </div>
      }
    >
      <div className={styles.historyBody}>
        <div className={styles.historyRow}>
          <span className={styles.label}>{t('stHistorySelectRole')}</span>
          {roles.length === 0 ? (
            <span className={styles.description}>{t('stHistoryNoRoles')}</span>
          ) : (
            <Select
              ariaLabel={t('stHistorySelectRole')}
              value={roleId}
              options={roleOptions}
              onChange={setRoleId}
            />
          )}
        </div>

        <label className={styles.historyFile}>
          <input
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                void importFile(file)
              }
            }}
          />
          <Button variant="outlined" size="m" disabled={busy || !roleId}>
            {busy ? t('stHistoryPicking') : t('stDataImportHistory')}
          </Button>
        </label>

        {error ? (
          <div className={styles.error} role="alert">
            {t('stHistoryImportFailed', { message: error })}
          </div>
        ) : null}
        {notice ? <div className={styles.notice}>{notice}</div> : null}

        <div className={styles.groupTitle}>{t('stHistoryPools')}</div>
        {pools === null ? (
          <div className={styles.description}>{t('stLoading')}</div>
        ) : pools.length === 0 ? (
          <div className={styles.description}>{t('stHistoryNoPool')}</div>
        ) : (
          pools.map((pool) => (
            <div key={pool.importId} className={styles.poolRow}>
              <div className={styles.poolMeta}>
                {t('stHistoryPoolMeta', {
                  sessions: pool.sessions,
                  messages: pool.messages,
                  progress: progressPercent(pool),
                })}
                <span className={styles.poolCost}>
                  {t('stHistoryEstimate', {
                    cost: formatAmount(costs[pool.importId] ?? 0),
                  })}
                </span>
              </div>
              <div className={styles.poolActions}>
                {pool.status === 'running' ? (
                  <Button variant="outlined" size="s" onClick={() => void pause(pool)}>
                    {t('stHistoryPause')}
                  </Button>
                ) : (
                  <Button
                    size="s"
                    disabled={busy || !roleId || pool.status === 'done'}
                    onClick={() => void runExtraction(pool, pool.progress > 0)}
                  >
                    {pool.progress > 0 ? t('stHistoryResume') : t('stHistoryStart')}
                  </Button>
                )}
              </div>
            </div>
          ))
        )}

        {progress ? (
          <div className={styles.importProgress}>
            <div
              className={styles.importTrack}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <span style={{ width: `${runningPercent}%` }} />
            </div>
            <span>{t('stHistoryRunning', { percent: runningPercent })}</span>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

/** 供其它页面刷新待提炼池（例如导入完成后） */
export const refreshPendingPools = async (): Promise<PoolMeta[]> => listPool()
