/**
 * 设置 → 数据 → 存储位置（规格 §11.6）：
 * 顶部根路径（长路径中间省略，点击展开全文，右侧复制），
 * 下面逐行列出人设 / 记忆卡 / 聊天 / 摘要 / 状态的目录并「打开」。
 * 这里只做查看，不放任何单击即执行的破坏性操作。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { isNative, openStorageFolder, storageLocation } from '../../services/platform/index.js'
import { dataVersion } from '../../services/storage/records.js'
import {
  describeVfsRoot,
  isFileSystemAvailable,
  measureVfsTree,
} from '../../services/storage/vfs.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import {
  PageHint,
  SettingCell,
  SettingsGroup,
  SettingsSubPage,
  formatBytes,
} from './SettingsShared.js'
import { IconFolder20 } from './SettingsIcons.js'
import styles from './Settings.module.css'

/** 目录打开类型：与 platform.openStorageFolder(kind) 的 kind 对应 */
type StorageRow = { kind: string; label: string; path: string; dir: 'roles' | 'chats' }

const COLLAPSE_LIMIT = 46
const HEAD_KEEP = 24
const TAIL_KEEP = 18

/** 长路径中间省略：保留开头与结尾，便于确认盘符与末级目录 */
const middleEllipsis = (path: string): string => {
  if (path.length <= COLLAPSE_LIMIT) {
    return path
  }
  return `${path.slice(0, HEAD_KEEP)}…${path.slice(-TAIL_KEEP)}`
}

export const StoragePage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const [root, setRoot] = useState(() => describeVfsRoot())
  const [expanded, setExpanded] = useState(false)
  const [sizes, setSizes] = useState<Record<string, string>>({})

  useEffect(() => {
    let cancelled = false
    void storageLocation()
      .then((path) => {
        if (!cancelled && path) {
          setRoot(path)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  // 目录占用只读统计一次；人设/记忆卡/状态同属 roles，聊天/摘要同属 chats
  useEffect(() => {
    let cancelled = false
    const measure = async () => {
      const result: Record<string, string> = {}
      for (const directory of ['roles', 'chats'] as const) {
        try {
          const { bytes } = await measureVfsTree(directory)
          if (!cancelled) {
            const size = formatBytes(bytes)
            result[directory] = size
          }
        } catch {
          // 读取失败不展示占用
        }
      }
      if (!cancelled) {
        setSizes(result)
      }
    }
    void measure()
    return () => {
      cancelled = true
    }
  }, [])

  const rows = useMemo<StorageRow[]>(
    () => [
      {
        kind: 'roles',
        label: t('stStoragePersona'),
        path: 'roles/{roleId}/role.json',
        dir: 'roles',
      },
      {
        kind: 'cards',
        label: t('stStorageCards'),
        path: 'roles/{roleId}/cards.json',
        dir: 'roles',
      },
      { kind: 'chats', label: t('stStorageChats'), path: 'chats/{chatId}/', dir: 'chats' },
      {
        kind: 'summaries',
        label: t('stStorageSummaries'),
        path: 'chats/{chatId}/summaries/',
        dir: 'chats',
      },
      {
        kind: 'state',
        label: t('stStorageState'),
        path: 'roles/{roleId}/state.json',
        dir: 'roles',
      },
    ],
    [t]
  )

  const copyRoot = async () => {
    const copied = await copyText(root)
    showToast(copied ? { key: 'stCopied' } : { key: 'stCopyFailed', type: 'error' })
  }

  const openFolder = async (kind: string) => {
    if (!isNative()) {
      showToast({ key: 'stNotSupported' })
      return
    }
    try {
      const opened = await openStorageFolder(kind)
      if (!opened) {
        showToast({ key: 'stStorageNoFileManager', type: 'error' })
      }
    } catch (error) {
      showToast({
        key: 'stStorageOpenFailed',
        params: { message: error instanceof Error ? error.message : t('stUnknown') },
        type: 'error',
      })
    }
  }

  return (
    <SettingsSubPage title={t('stStorageTitle')} onBack={onBack}>
      <SettingsGroup label={t('stStorageRoot')}>
        <div className={styles.groupBlock}>
          <div className={styles.storagePathRow}>
            <button
              type="button"
              className={styles.storagePath}
              aria-expanded={expanded}
              title={root}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? root : middleEllipsis(root)}
            </button>
            <Button
              variant="outlined"
              size="s"
              className={styles.storageCopy}
              onClick={() => void copyRoot()}
            >
              <IconCopyOutline16 />
              {t('stCopyPath')}
            </Button>
          </div>
          <div className={styles.rowDesc}>
            {expanded ? t('stStorageCollapse') : t('stStorageExpand')} · {t('stStorageRootHint')}
          </div>
        </div>
      </SettingsGroup>

      {!isFileSystemAvailable() ? (
        <div className={styles.alert} role="alert">
          {t('stStorageWebHint')}
        </div>
      ) : null}

      <SettingsGroup label={t('stStorageRowsTitle')}>
        {rows.map((row) => (
          <SettingCell
            key={row.kind}
            icon={<IconFolder20 />}
            label={row.label}
            description={sizes[row.dir] ? `${row.path} · ${sizes[row.dir]}` : row.path}
            action={
              <Button
                variant="outlined"
                size="m"
                className={styles.cellButton}
                onClick={() => void openFolder(row.kind)}
              >
                {t('stOpen')}
              </Button>
            }
          />
        ))}
        <SettingCell label={t('stStorageVersion')} description={String(dataVersion)} />
      </SettingsGroup>

      <PageHint>{t('stStorageWebHint')}</PageHint>
    </SettingsSubPage>
  )
}
