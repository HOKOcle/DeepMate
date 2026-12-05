import { useCallback } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from './AttachmentSheet.module.css'

/** 附件面板的三个来源：拍照 / 相册 / 文件 */
export type AttachmentKind = 'camera' | 'gallery' | 'file'

const CameraIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect
      x="2.9"
      y="7.5"
      width="18.2"
      height="13"
      rx="3.4"
      stroke="currentColor"
      strokeWidth="1.7"
    />
    <path
      d="m8.4 7.5 1.3-2.4h4.6l1.3 2.4"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    />
    <circle cx="12" cy="13.9" r="3.4" stroke="currentColor" strokeWidth="1.7" />
  </svg>
)

const GalleryIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect
      x="3.1"
      y="3.6"
      width="17.8"
      height="16.8"
      rx="3.2"
      stroke="currentColor"
      strokeWidth="1.7"
    />
    <circle cx="8.6" cy="9" r="1.7" fill="currentColor" />
    <path
      d="m4.5 17.8 4.4-4.4a1.4 1.4 0 0 1 2 0l2.4 2.4 1.6-1.6a1.4 1.4 0 0 1 2 0l2.6 2.6"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const FileIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M6.6 3.4h6l5 5v10.2a2.2 2.2 0 0 1-2.2 2.2H6.6a2.2 2.2 0 0 1-2.2-2.2V5.6a2.2 2.2 0 0 1 2.2-2.2Z"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    />
    <path d="M12.4 3.7v5h5" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
  </svg>
)

/**
 * 输入卡底部的附件面板：点击加号后整体向上生长，三个等宽方块从下往上滑出。
 * 面板本身只负责展示与选择，选择器调用和文件接收由 ChatInput 处理。
 */
export const AttachmentSheet = ({
  open,
  onPick,
}: {
  open: boolean
  onPick: (kind: AttachmentKind) => void
}) => {
  const t = useTranslate()
  const pickCamera = useCallback(() => onPick('camera'), [onPick])
  const pickGallery = useCallback(() => onPick('gallery'), [onPick])
  const pickFile = useCallback(() => onPick('file'), [onPick])

  return (
    <div className={open ? `${styles.sheet} ${styles.open}` : styles.sheet} aria-hidden={!open}>
      <div className={styles.inner}>
        <div className={styles.grid}>
          <button
            type="button"
            className={styles.tile}
            tabIndex={open ? 0 : -1}
            onClick={pickCamera}
          >
            <CameraIcon />
            <span className={styles.label}>{t('chatAttachCamera')}</span>
          </button>
          <button
            type="button"
            className={styles.tile}
            tabIndex={open ? 0 : -1}
            onClick={pickGallery}
          >
            <GalleryIcon />
            <span className={styles.label}>{t('chatAttachGallery')}</span>
          </button>
          <button
            type="button"
            className={styles.tile}
            tabIndex={open ? 0 : -1}
            onClick={pickFile}
          >
            <FileIcon />
            <span className={styles.label}>{t('chatAttachFile')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
