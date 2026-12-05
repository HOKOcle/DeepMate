import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconChevronRightOutline14, IconCopyOutline16, IconEditOutline16 } from '../base/icons.js'
import { getFileViewType, isImage } from '../../services/attachments.js'
import { editMessage, restoreRound, retryUpload } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageContextMenu, type ContextMenuItem } from './MessageContextMenu.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import { useEnterAnimation } from './useEnterAnimation.js'
import { useLongPress } from './useLongPress.js'
import styles from './UserMessage.module.css'

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  /** 回答因补传附件失败可重试时为该回答 id */
  retryUploadId: string | null
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  /** 「已忘掉」标签点开确认后恢复这一轮，并尝试把该轮被归档的记忆卡翻回来 */
  const confirmRestore = useCallback(() => {
    setRestoring(true)
    const ok = restoreRound(sessionId, message.id, (count) => {
      setRestoring(false)
      setRestoreOpen(false)
      if (count === null) {
        showToast({ key: 'chatRestoreFailed', type: 'error' })
        return
      }
      showToast({
        key: count > 0 ? 'chatRestoredWithCards' : 'chatRestoredNoCards',
        params: { count },
      })
    })
    if (!ok) {
      setRestoring(false)
      showToast({ key: 'chatRestoreFailed', type: 'error' })
    }
  }, [message.id, sessionId])
  const rootRef = useRef<HTMLDivElement>(null)
  const isMobile = useIsMobile()
  const canSend = !busy && (draft.trim() !== '' || message.files.length > 0)
  const entering = useEnterAnimation(message.createdAt)
  // 编辑中不弹出长按菜单，避免菜单盖住输入框
  const openMenu = useCallback(
    (point: { x: number; y: number }) => {
      if (!editing) {
        setMenuPoint(point)
      }
    },
    [editing]
  )
  const longPress = useLongPress(openMenu)

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  const sendEdit = () => {
    if (canSend && ensureApiKey() && editMessage(sessionId, message.id, draft.trim())) {
      stopReadAloud()
      setEditing(false)
    }
  }

  const startEditing = useCallback(() => {
    setDraft(message.content)
    setEditing(true)
  }, [message.content])

  const menuItems = useMemo<ContextMenuItem[]>(() => {
    const items: ContextMenuItem[] = []
    if (message.content) {
      items.push({
        key: 'copy',
        label: t('copy'),
        icon: <IconCopyOutline16 />,
        onSelect: () => {
          void copyText(message.content).then((copied) => {
            if (!copied) {
              showToast({ key: 'copyFailed', type: 'error' })
            }
          })
        },
      })
    }
    if (!busy) {
      items.push({
        key: 'edit',
        label: t('editMessage'),
        icon: <IconEditOutline16 />,
        onSelect: startEditing,
      })
    }
    if (versions.ids.length > 1 && !busy) {
      const nextId = versions.ids[(versions.index + 1) % versions.ids.length]
      items.push({
        key: 'branch',
        label: t('chatSwitchBranch', {
          current: versions.index + 1,
          total: versions.ids.length,
        }),
        icon: <IconChevronRightOutline14 />,
        onSelect: () => onSelectVersion(nextId, rootRef.current?.getBoundingClientRect().top ?? 0),
      })
    }
    return items
  }, [busy, message.content, onSelectVersion, startEditing, t, versions])

  return (
    <div
      ref={rootRef}
      className={clsx(
        styles.container,
        isFirst && styles.isFirst,
        entering && styles.entering,
        message.excluded && styles.excluded
      )}
      {...longPress}
    >
      {message.files.length > 0 ? (
        <div
          className={clsx(
            styles.files,
            message.files.some((file) => !isImage(getFileViewType(file.name))) &&
              styles.filesWithDocuments
          )}
        >
          {message.files.map((file) => (
            <MessageFile
              key={file.id}
              chatId={sessionId}
              file={file}
              onRetry={retryUploadId ? () => retryUpload(sessionId, retryUploadId) : null}
            />
          ))}
        </div>
      ) : null}
      {message.excluded ? (
        <button
          type="button"
          className={styles.excludedTag}
          title={t('chatRestoreTag')}
          onClick={() => setRestoreOpen(true)}
        >
          {t('chatRestoreTag')}
        </button>
      ) : null}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {message.content ? <div className={styles.bubble}>{message.content}</div> : null}
          <div className={styles.bottom}>
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {message.content ? <CopyButton text={message.content} /> : null}
              <IconButton
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={startEditing}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
      {restoreOpen ? (
        <Modal
          title={t('chatRestoreTitle')}
          closable
          onClose={() => setRestoreOpen(false)}
          footer={
            <>
              <Button size="s" variant="outlined" onClick={() => setRestoreOpen(false)}>
                {t('cancel')}
              </Button>
              <Button size="s" disabled={restoring} onClick={confirmRestore}>
                {t('chatRestoreConfirm')}
              </Button>
            </>
          }
        >
          <p className={styles.restoreDescription}>{t('chatRestoreDescription')}</p>
        </Modal>
      ) : null}
      {menuPoint ? (
        <MessageContextMenu
          point={menuPoint}
          items={menuItems}
          onClose={() => setMenuPoint(null)}
        />
      ) : null}
    </div>
  )
})
