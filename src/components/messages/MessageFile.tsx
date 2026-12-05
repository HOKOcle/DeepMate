import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useUploads } from '../../services/attachments.js'
import { attachmentNotice, keepOriginal } from '../../services/retention/attachments.js'
import type { FileAttachment } from '../../services/chat/types.js'
import {
  IconDownloadOutline16,
  IconPhotoErrorFill20,
  IconRefreshOutline16,
} from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { FileCard } from '../files/FileCard.js'
import { useFileView } from '../files/useFileView.js'
import { MessageContextMenu, type ContextMenuItem } from './MessageContextMenu.js'
import { useLongPress } from './useLongPress.js'
import styles from './MessageFile.module.css'

/** 历史或失效附件的补传状态：只在还没有 serverId 时显示 */
const useUploadState = (file: FileAttachment) =>
  useUploads((state) => {
    if (file.serverId) {
      return null
    }
    const task = state.tasks[file.id]
    return task?.status === 'uploading' || task?.status === 'error' ? task : null
  })

/**
 * 消息里的附件：
 * - 图片：纯图片显示 120×120 缩略图，与文件混排时为 64×64；上传中显示 loading 蒙层，
 *   上传失败显示品牌色描边 + 中心重试图标（可重试）或 photo-error 图标（不可重试）。
 * - 点开图片：弹窗预览；原图已被清理/压缩时显示提示（规格 §13）。
 * - 长按图片：菜单「保留原图」，标记 keep 后压缩任务跳过该文件。
 * - 文件：显示文件卡片。
 */
export const MessageFile = ({
  chatId,
  file,
  onRetry,
}: {
  chatId: string
  file: FileAttachment
  /** 本条消息补传失败且可重试时提供 */
  onRetry: (() => void) | null
}) => {
  const t = useTranslate()
  const { image, url, link } = useFileView(file.id, file.name)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  // 附件落盘完成后 URL 会被替换（暂存 Blob → OPFS 读出的 Blob），换 URL 时清掉旧错误态
  useEffect(() => {
    setFailedUrl(null)
  }, [url])
  const [previewOpen, setPreviewOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const upload = useUploadState(file)
  const uploading = upload?.status === 'uploading'
  const failed = upload?.status === 'error'
  const retryable = failed && upload.retryable
  const errorText = failed ? t(upload.error.key, upload.error.params) : undefined
  const longPress = useLongPress(setMenuPoint, { allowInteractive: true })

  const retry = retryable ? onRetry : null

  const openPreview = () => {
    setNotice(null)
    setPreviewOpen(true)
    void attachmentNotice(chatId, file.id)
      .then((next) => setNotice(next?.note ?? null))
      .catch(() => setNotice(null))
  }

  const menuItems: ContextMenuItem[] = [
    {
      key: 'keep-original',
      label: t('chatKeepOriginal'),
      icon: <IconDownloadOutline16 />,
      onSelect: () => {
        void keepOriginal(chatId, file.id)
          .then(() => showToast({ key: 'chatKeptOriginal' }))
          .catch(() => showToast({ key: 'chatKeepOriginalFailed', type: 'error' }))
      },
    },
  ]

  const previewModal =
    previewOpen && url ? (
      <Modal
        title={file.name}
        closable
        onClose={() => setPreviewOpen(false)}
        footer={
          <Button variant="outlined" onClick={() => setPreviewOpen(false)}>
            {t('close')}
          </Button>
        }
      >
        <div className={styles.preview}>
          <img className={styles.previewImage} src={url} alt={file.name} />
          {notice ? <p className={styles.previewNote}>{notice}</p> : null}
        </div>
      </Modal>
    ) : null

  const menu =
    menuPoint === null ? null : (
      <MessageContextMenu point={menuPoint} items={menuItems} onClose={() => setMenuPoint(null)} />
    )

  if (image && url !== null) {
    const preview = url ? (
      failedUrl === url ? (
        <span className={styles.failedIcon} role="img" aria-label={file.name}>
          <IconPhotoErrorFill20 />
        </span>
      ) : (
        <img src={url} alt={file.name} onError={() => setFailedUrl(url)} />
      )
    ) : null

    // 上传中：本地原件已在 IndexedDB，先垫在蒙层下显示，避免只有一块灰色占位
    if (uploading) {
      return (
        <div className={clsx(styles.image, styles.imageThumb)} title={file.name}>
          {preview}
          <div className={styles.overlay}>
            <span className={styles.spinner} />
          </div>
        </div>
      )
    }

    // 「上传失败」只显示状态，其余原因写在图片底部的渐变上
    const reason =
      errorText && errorText !== t('uploadFileStatusFailed') ? (
        <span className={styles.reason}>{errorText}</span>
      ) : null

    // 上传失败不可重试：保留缩略图，底部渐变显示原因
    if (failed && !retry) {
      return (
        <div
          className={clsx(styles.image, styles.imageThumb)}
          title={errorText}
          aria-label={errorText}
        >
          {preview ?? (
            <span className={styles.failedIcon}>
              <IconPhotoErrorFill20 />
            </span>
          )}
          {reason}
        </div>
      )
    }

    // 上传失败可重试：缩略图 + 红色描边 + 蒙层重试图标，原因在底部
    if (failed && retry) {
      const retryLabel = t('uploadRetry', { message: errorText ?? t('uploadFileStatusFailed') })
      return (
        <Tooltip content={retryLabel}>
          <button
            type="button"
            className={clsx(styles.image, styles.imageThumb, styles.retryImage)}
            aria-label={retryLabel}
            onClick={retry}
          >
            {preview}
            <div className={clsx(styles.overlay, styles.retryOverlay)}>
              <IconRefreshOutline16 />
            </div>
            {reason}
          </button>
        </Tooltip>
      )
    }

    // 正常态：点开预览；原图被压缩/清理时显示提示，长按保留原图
    return (
      <>
        <button
          type="button"
          className={clsx(styles.image, styles.imageThumb)}
          title={file.name}
          aria-label={file.name}
          onClick={openPreview}
          {...longPress}
        >
          {preview}
        </button>
        {menu}
        {previewModal}
      </>
    )
  }

  return (
    <FileCard
      name={file.name}
      size={file.size}
      status={uploading ? 'uploading' : failed ? 'error' : 'done'}
      error={errorText}
      onRetry={retry ?? undefined}
      link={link}
    />
  )
}
