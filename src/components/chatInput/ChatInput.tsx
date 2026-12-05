import clsx from 'clsx'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  IconGlobeLanguageOutline14,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import { setSearch, setThinking, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { useCurrentPage } from '../../app/uiStore.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { pickDocument, pickImage } from '../../services/platform/index.js'
import { AttachmentSheet, type AttachmentKind } from './AttachmentSheet.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 圆形加号：按钮整体逆时针旋转 45°，视觉上直接变成叉号，不再切换图标 */
const PlusIcon = () => (
  <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="7.1" y="1.6" width="1.8" height="12.8" rx="0.9" fill="currentColor" />
    <rect x="1.6" y="7.1" width="12.8" height="1.8" rx="0.9" fill="currentColor" />
  </svg>
)

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 附件面板 + 发送 / 停止 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时重置输入框的 DOM 与附件面板状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const pageName = useCurrentPage().name
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const thinking = useSettings((state) => state.thinking)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const closeAttachments = useCallback(() => setAttachmentsOpen(false), [])
  const toggleAttachments = useCallback(() => setAttachmentsOpen((open) => !open), [])

  // 路由变化（进入设置 / 角色页等）时收起附件面板
  useEffect(() => {
    setAttachmentsOpen(false)
  }, [pageName])

  // 面板展开时点卡片外部收起；输入框、发送等卡片内操作不误触关闭
  useEffect(() => {
    if (!attachmentsOpen) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const root = wrapperRef.current
      const target = event.target
      if (root && target instanceof Node && root.contains(target)) {
        return
      }
      setAttachmentsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [attachmentsOpen])

  const acceptFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
        return
      }
      const error = addDraftFiles(sessionId, files, useSettings.getState().apiKey ?? '')
      if (error) {
        showToast(error)
      }
    },
    [sessionId]
  )
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 附件面板：拍照 / 相册 / 文件 → 平台选择器；取消或失败返回 null，不提示错误 */
  const pickAttachment = useCallback(
    async (kind: AttachmentKind) => {
      closeAttachments()
      if (useChatStore.getState().importingHistory || !ensureApiKey()) {
        return
      }
      const file =
        kind === 'camera'
          ? await pickImage('camera')
          : kind === 'gallery'
            ? await pickImage('gallery')
            : await pickDocument()
      if (file) {
        acceptFiles([file])
      }
    },
    [acceptFiles, closeAttachments]
  )

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送
  const canSend = !importingHistory && !streaming && draftReady

  const send = useCallback(() => {
    closeAttachments()
    if (
      useChatStore.getState().importingHistory ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }, [closeAttachments, isMobile, sessionId])

  return (
    <div
      ref={wrapperRef}
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={styles.textarea}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 深度思考 / 智能搜索开关：始终图标 + 完整文字，不做省略 */}
        <div className={styles.toggles}>
          <Tooltip content={t('deactivatedThinkTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, thinking && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={thinking}
              onClick={() => setThinking(!thinking)}
            >
              <IconThinkOutline14 />
              <span>{t('thinkingSwitch')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('deactivatedSearchTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, search && styles.selected)}
              aria-label={t('search')}
              aria-pressed={search}
              onClick={() => setSearch(!search)}
            >
              <IconGlobeLanguageOutline14 />
              <span>{t('search')}</span>
            </button>
          </Tooltip>
        </div>
        <div className={styles.right}>
          {/* 加号 / 叉号同一按钮：打开面板时整体逆时针旋转 45° */}
          <button
            type="button"
            className={clsx(styles.plusButton, attachmentsOpen && styles.plusButtonOpen)}
            aria-label={attachmentsOpen ? t('chatAttachClose') : t('chatAttachOpen')}
            aria-expanded={attachmentsOpen}
            disabled={importingHistory}
            onClick={toggleAttachments}
          >
            <PlusIcon />
          </button>
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                closeAttachments()
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      <AttachmentSheet open={attachmentsOpen} onPick={pickAttachment} />
      {dragging ? <DragMask /> : null}
    </div>
  )
}
