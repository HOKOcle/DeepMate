/**
 * 设置 → 数据 → 存储位置（规格 §11.6）：
 * 顶部根路径（长路径中间省略，点击展开全文，右侧复制），
 * 下面逐行列出人设 / 记忆卡 / 聊天 / 摘要 / 状态的目录与占用大小。
 * Android 11+ 不允许其它应用浏览 App 私有目录，所以不再提供「打开」入口；
 * 这里只做查看，不放任何单击即执行的破坏性操作。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { storageLocation } from '../../services/platform/index.js'
import { dataVersion } from '../../services/storage/records.js'
import {
  describeVfsRoot,
  isFileSystemAvailable,
  listVfs,
  measureVfsTree,
  openVfsFile,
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

type StorageRow = { kind: 'roles' | 'cards' | 'chats' | 'summaries' | 'state'; label: string; path: string }

type StorageSizes = {
  roles: number
  cards: number
  chats: number
  summaries: number
  state: number
  total: number
}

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

const fileBytes = async (path: string): Promise<number> => {
  const file = await openVfsFile(path)
  return file?.size ?? 0
}

/** 人设/记忆卡/状态：逐角色目录取对应文件大小；聊天/摘要：逐会话目录统计 */
const measureSizes = async (): Promise<StorageSizes> => {
  const sizes: StorageSizes = { roles: 0, cards: 0, chats: 0, summaries: 0, state: 0, total: 0 }
  const roleDirs = (await listVfs('roles')).filter((entry) => entry.kind === 'directory')
  for (const role of roleDirs) {
    sizes.roles += await fileBytes(`${role.path}/role.json`)
    sizes.cards += await fileBytes(`${role.path}/cards.json`)
    sizes.state += await fileBytes(`${role.path}/state.json`)
  }
  const chatDirs = (await listVfs('chats')).filter((entry) => entry.kind === 'directory')
  for (const chat of chatDirs) {
    sizes.chats += (await measureVfsTree(chat.path)).bytes
    sizes.summaries += (await measureVfsTree(`${chat.path}/summaries`)).bytes
  }
  sizes.total = (await measureVfsTree('')).bytes
  return sizes
}

export const StoragePage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const [root, setRoot] = useState(() => describeVfsRoot())
  const [expanded, setExpanded] = useState(false)
  const [sizes, setSizes] = useState<StorageSizes | null>(null)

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

  useEffect(() => {
    let cancelled = false
    void measureSizes()
      .then((result) => {
        if (!cancelled) {
          setSizes(result)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const rows = useMemo<StorageRow[]>(
    () => [
      { kind: 'roles', label: t('stStoragePersona'), path: 'roles/{roleId}/role.json' },
      { kind: 'cards', label: t('stStorageCards'), path: 'roles/{roleId}/cards.json' },
      { kind: 'chats', label: t('stStorageChats'), path: 'chats/{chatId}/' },
      { kind: 'summaries', label: t('stStorageSummaries'), path: 'chats/{chatId}/summaries/' },
      { kind: 'state', label: t('stStorageState'), path: 'roles/{roleId}/state.json' },
    ],
    [t]
  )

  const copyRoot = async () => {
    const copied = await copyText(root)
    showToast(copied ? { key: 'stCopied' } : { key: 'stCopyFailed', type: 'error' })
  }

  const sizeOf = (kind: StorageRow['kind']): string => formatBytes(sizes?.[kind] ?? 0)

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
            description={row.path}
            action={<span className={styles.storageSize}>{sizeOf(row.kind)}</span>}
          />
        ))}
        <SettingCell
          label={t('stStorageTotal')}
          action={<span className={styles.storageSize}>{formatBytes(sizes?.total ?? 0)}</span>}
        />
        <SettingCell label={t('stStorageVersion')} description={String(dataVersion)} />
      </SettingsGroup>

      <PageHint>{t('stStorageWebHint')}</PageHint>
    </SettingsSubPage>
  )
}
