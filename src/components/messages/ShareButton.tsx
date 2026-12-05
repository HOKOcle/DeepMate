import { useTranslate } from '../../i18n/index.js'
import { copyText } from '../../utils/clipboard.js'
import { IconUploadOutline14 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'

/**
 * 分享：优先调用系统分享（移动端原生分享面板），不可用或失败时退化为复制。
 * 用户主动操作，失败时用 toast 说明。
 */
const shareText = async (text: string) => {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text })
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
    }
  }
  if (await copyText(text)) {
    showToast({ key: 'chatShareCopied' })
  } else {
    showToast({ key: 'chatShareFailed', type: 'error' })
  }
}

export const ShareButton = ({ text }: { text: string }) => {
  const t = useTranslate()
  return (
    <IconButton
      icon={<IconUploadOutline14 />}
      tooltip={t('chatShare')}
      tooltipPlacement="bottom"
      onClick={() => void shareText(text)}
    />
  )
}
