/**
 * 设置 → 数据 → 导入数据包（规格 §12.2）。
 *
 * 选文件（分卷包一次选全部）后确认，导入过程中遇到人设卡冲突 / 会话重复时弹选择框；
 * 默认「保留本机」，所有冲突按顺序询问，不会静默覆盖。
 */
import { useRef, useState } from 'react'
import { translate, useTranslate } from '../../i18n/index.js'
import { BackupError } from '../../services/chat/history/errors.js'
import {
  importPackageVolumes,
  type PackageImportResult,
} from '../../services/archive/import.js'
import type {
  RoleConflict,
  RoleConflictChoice,
  SessionConflict,
  SessionConflictChoice,
} from '../../services/archive/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from './Settings.module.css'

type Phase = 'confirm' | 'running' | 'error'

const errorMessage = (error: unknown): string => {
  if (error instanceof BackupError) {
    // 预期的导入错误都带文案键，按当前语言翻译；其余错误直接展示原文
    return translate(error.key)
  }
  return error instanceof Error ? error.message : String(error)
}

export const ImportPackageDialog = ({
  files,
  onClose,
}: {
  files: readonly File[]
  onClose: () => void
}) => {
  const t = useTranslate()
  const [phase, setPhase] = useState<Phase>('confirm')
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [roleConflict, setRoleConflict] = useState<RoleConflict | null>(null)
  const [sessionConflict, setSessionConflict] = useState<SessionConflict | null>(null)
  const roleResolver = useRef<((choice: RoleConflictChoice) => void) | null>(null)
  const sessionResolver = useRef<((choice: SessionConflictChoice) => void) | null>(null)
  const [result, setResult] = useState<PackageImportResult | null>(null)

  const onRoleConflict = (conflict: RoleConflict): Promise<RoleConflictChoice> =>
    new Promise((resolve) => {
      roleResolver.current = resolve
      setRoleConflict(conflict)
    })

  const onSessionConflict = (conflict: SessionConflict): Promise<SessionConflictChoice> =>
    new Promise((resolve) => {
      sessionResolver.current = resolve
      setSessionConflict(conflict)
    })

  const chooseRole = (choice: RoleConflictChoice) => {
    setRoleConflict(null)
    roleResolver.current?.(choice)
    roleResolver.current = null
  }

  const chooseSession = (choice: SessionConflictChoice) => {
    setSessionConflict(null)
    sessionResolver.current?.(choice)
    sessionResolver.current = null
  }

  const run = async () => {
    setPhase('running')
    setError(null)
    setProgress({ processed: 0, total: 1 })
    try {
      const imported = await importPackageVolumes(files, { onRoleConflict, onSessionConflict }, (processed, total) =>
        setProgress({ processed, total })
      )
      setResult(imported)
      showToast({
        key: 'stImportPackageDone',
        params: { sessions: imported.sessions, roles: imported.roles },
      })
      onClose()
    } catch (importError) {
      setError(errorMessage(importError))
      setPhase('error')
    }
  }

  const busy = phase === 'running'
  const total = progress?.total ?? 1
  const percent = progress ? Math.min(100, Math.round((progress.processed / total) * 100)) : 0

  return (
    <Modal
      title={t('stDataImportPackage')}
      onClose={busy ? () => undefined : onClose}
      footer={
        <div className={styles.modalActions}>
          <Button variant="outlined" size="m" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button size="m" disabled={busy} onClick={() => void run()}>
            {busy ? t('stImportPackageBusy') : t('stImportStart')}
          </Button>
        </div>
      }
    >
      <div className={styles.modalText}>
        {files.length === 1 ? files[0]?.name : t('stImportPickFiles')}
        {files.length > 1 ? ` · ${files.length}` : ''}
      </div>
      {phase === 'error' ? (
        <div className={styles.error} role="alert">
          {t('stImportPackageFailed', { message: error ?? t('stUnknown') })}
        </div>
      ) : null}
      {progress && phase === 'running' ? (
        <div className={styles.importProgress}>
          <div className={styles.importTrack} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={progress.processed}>
            <span style={{ width: `${percent}%` }} />
          </div>
          <span>
            {t('stImportPackageProgress', {
              processed: progress.processed,
              total,
            })}
          </span>
        </div>
      ) : null}
      {result ? (
        <div className={styles.description}>
          {t('stImportPackageDone', { sessions: result.sessions, roles: result.roles })}
        </div>
      ) : null}

      {roleConflict ? (
        <Modal
          title={t('stImportConflictTitle')}
          onClose={() => chooseRole('keepLocal')}
          footer={
            <div className={styles.modalActions}>
              <Button variant="outlined" size="m" autoFocus onClick={() => chooseRole('keepLocal')}>
                {t('stImportConflictKeepLocal')}
              </Button>
              <Button variant="outlined" size="m" onClick={() => chooseRole('usePackage')}>
                {t('stImportConflictUsePackage')}
              </Button>
              <Button size="m" onClick={() => chooseRole('keepBoth')}>
                {t('stImportConflictKeepBoth')}
              </Button>
            </div>
          }
        >
          <div className={styles.modalText}>
            {t('stImportConflictBody', { name: roleConflict.incomingName })}
          </div>
        </Modal>
      ) : null}
      {sessionConflict ? (
        <Modal
          title={t('stImportSessionConflictTitle')}
          onClose={() => chooseSession('saveCopy')}
          footer={
            <div className={styles.modalActions}>
              <Button variant="outlined" size="m" autoFocus onClick={() => chooseSession('saveCopy')}>
                {t('stImportSessionKeepBoth')}
              </Button>
              <Button variant="dangerOutlined" size="m" onClick={() => chooseSession('overwrite')}>
                {t('stImportSessionOverwrite')}
              </Button>
            </div>
          }
        >
          <div className={styles.modalText}>
            {t('stImportSessionConflictBody')}
            <br />
            {sessionConflict.title}
          </div>
        </Modal>
      ) : null}
    </Modal>
  )
}
