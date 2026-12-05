/**
 * 设置 → 数据（规格 §11.6 / §12 / §15）：
 * 存储位置子页、导出全部、导入数据包（§12）、导入历史并提炼（§15）、清除全部子页。
 * 分组：存储 / 备份与恢复 / 危险操作。
 */
import { useRef, useState } from 'react'
import { translate, useTranslate } from '../../i18n/index.js'
import { BackupError } from '../../services/chat/history/errors.js'
import { exportAll } from '../../services/archive/export.js'
import { packageVolumeCount } from '../../services/archive/import.js'
import { isNative, openStorageFolder } from '../../services/platform/index.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconLoadingOutline16 } from '../base/icons.js'
import { HistoryExtractDialog } from './HistoryExtractDialog.js'
import { ImportPackageDialog } from './ImportPackageDialog.js'
import {
  SettingCell,
  SettingsGroup,
  SettingsSubPage,
  type SettingStatus,
} from './SettingsShared.js'
import {
  IconDownload20,
  IconFolder20,
  IconHistory20,
  IconTrash20,
  IconUpload20,
} from './SettingsIcons.js'
import type { SettingsSection } from '../../app/uiStore.js'
import styles from './Settings.module.css'

/** 导出结果的展示信息 */
type ExportInfo = { path: string; volumes: number }

/** 预期的导入导出错误都带文案键，按当前语言翻译；其余错误直接展示原文 */
const errorText = (error: unknown): string =>
  error instanceof BackupError
    ? translate(error.key)
    : error instanceof Error
      ? error.message
      : String(error)

/** 从多卷文件名（base-1of3.zip）里取总卷数 */
const volumeCountOf = (name: string): number => {
  const match = /-1of(\d+)\.zip$/i.exec(name)
  return match ? Number(match[1]) : 1
}

export const DataPage = ({
  onBack,
  onNavigate,
}: {
  onBack: () => void
  onNavigate: (section: SettingsSection) => void
}) => {
  const t = useTranslate()
  const [exporting, setExporting] = useState(false)
  const [exportInfo, setExportInfo] = useState<ExportInfo | null>(null)
  const [exportStatus, setExportStatus] = useState<SettingStatus>(null)
  const [importFiles, setImportFiles] = useState<File[] | null>(null)
  const [importError, setImportError] = useState<SettingStatus>(null)
  const [historyOpened, setHistoryOpened] = useState(false)
  const packageInput = useRef<HTMLInputElement | null>(null)

  const runExport = async () => {
    if (exporting) {
      return
    }
    setExporting(true)
    setExportStatus(null)
    setExportInfo(null)
    try {
      const result = await exportAll()
      const volumes = volumeCountOf(result.name)
      const exportPath = result.path ?? result.name
      setExportInfo({ path: exportPath, volumes })
      showToast({
        key: 'stDataExportDone',
        params: { path: exportPath },
        action: {
          key: 'stCopyPath',
          onClick: () => {
            void copyText(exportPath).then((copied) => {
              showToast(copied ? { key: 'stCopied' } : { key: 'stCopyFailed', type: 'error' })
            })
          },
        },
      })
    } catch (error) {
      setExportStatus({
        key: 'stDataExportFailed',
        params: { message: errorText(error) },
        error: true,
      })
    } finally {
      setExporting(false)
    }
  }

  const pickPackage = async (files: File[]) => {
    setImportError(null)
    if (files.length === 0) {
      return
    }
    try {
      const count = await packageVolumeCount(files[0])
      if (count > files.length) {
        setImportError({
          key: 'stImportMissingVolumes',
          params: { count },
          error: true,
        })
        return
      }
      setImportFiles(files)
    } catch (error) {
      setImportError({
        key: 'stImportPackageFailed',
        params: { message: errorText(error) },
        error: true,
      })
    }
  }

  const openFolder = async () => {
    try {
      const opened = await openStorageFolder('export')
      if (!opened) {
        showToast({ key: 'stStorageNoFileManager', type: 'error' })
      }
    } catch {
      showToast({ key: 'stStorageOpenFailed', params: { message: t('stUnknown') }, type: 'error' })
    }
  }

  return (
    <SettingsSubPage title={t('stDataTitle')} onBack={onBack}>
      <SettingsGroup label={t('stGroupDataStorage')}>
        <SettingCell
          icon={<IconFolder20 />}
          label={t('stDataStorage')}
          description={t('stDataStorageDesc')}
          onClick={() => onNavigate('storage')}
        />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupDataBackup')}>
        <SettingCell
          icon={<IconDownload20 />}
          label={t('stDataExport')}
          description={t('stDataExportDesc')}
          status={exportStatus}
          action={
            <Button
              variant="outlined"
              size="m"
              className={styles.cellButton}
              disabled={exporting}
              onClick={() => void runExport()}
            >
              {exporting ? <IconLoadingOutline16 /> : null}
              {exporting ? t('stDataExporting') : t('stDataExport')}
            </Button>
          }
        />
        {exportInfo ? (
          <div className={styles.groupBlock}>
            <div className={styles.exportResult}>
              <div className={styles.rowDesc}>
                {t('stDataExportPath', { path: exportInfo.path })}
              </div>
              {exportInfo.volumes > 1 ? (
                <div className={styles.exportVolumeHint}>
                  {t('stDataExportVolumes', { count: exportInfo.volumes })}
                </div>
              ) : null}
              {isNative() ? (
                <Button variant="outlined" size="s" onClick={() => void openFolder()}>
                  {t('stDataExportOpenFolder')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        <SettingCell
          icon={<IconUpload20 />}
          label={t('stDataImportPackage')}
          description={t('stDataImportPackageDesc')}
          status={importError}
          action={
            <Button
              variant="outlined"
              size="m"
              className={styles.cellButton}
              onClick={() => packageInput.current?.click()}
            >
              {t('stImportPickFiles')}
            </Button>
          }
        />
        <input
          ref={packageInput}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          multiple
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void pickPackage(files)
          }}
        />

        <SettingCell
          icon={<IconHistory20 />}
          label={t('stDataImportHistory')}
          description={t('stDataImportHistoryDesc')}
          action={
            <Button
              variant="outlined"
              size="m"
              className={styles.cellButton}
              onClick={() => setHistoryOpened(true)}
            >
              {t('stHistoryPickFile')}
            </Button>
          }
        />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupDanger')}>
        <SettingCell
          icon={<IconTrash20 />}
          label={t('stDataClear')}
          description={t('stDataClearDesc')}
          danger
          onClick={() => onNavigate('clear')}
        />
      </SettingsGroup>

      {importFiles ? (
        <ImportPackageDialog files={importFiles} onClose={() => setImportFiles(null)} />
      ) : null}
      {historyOpened ? <HistoryExtractDialog onClose={() => setHistoryOpened(false)} /> : null}
    </SettingsSubPage>
  )
}
