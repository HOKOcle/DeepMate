import { useCallback, type SyntheticEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { startNewChat } from '../../app/uiStore.js'
import { useRoles } from '../../services/roles/roles.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import styles from './Welcome.module.css'

/**
 * 空白页（最简版）：顶部只有「打开侧边栏 + 新建对话」两个按钮，底部只有输入卡片，中间留空。
 * 新对话必须先有角色卡（规格 §5）：没有激活角色时，发送前先转到角色选择页（不再显示说明卡）。
 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()

  const gateSend = useCallback((event: SyntheticEvent) => {
    if (!useRoles.getState().ready || useRoles.getState().activeRoleId) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    startNewChat()
  }, [])

  return (
    <div className={styles.container}>
      <header className={styles.topBar}>
        {isMobile ? (
          <IconButton
            size="xl"
            tone="primary"
            className={styles.headerButton}
            icon={<IconMenuOutline20 />}
            aria-label={t('expandSiderbarButton')}
            onClick={openMobileSider}
          />
        ) : null}
        <div className={styles.topActions}>
          <IconButton
            size="xl"
            tone="primary"
            className={styles.headerButton}
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={startNewChat}
          />
        </div>
      </header>

      <div className={styles.body}>
        <div className={styles.composerArea}>
          <div className={styles.inputCard} onClickCapture={gateSend} onKeyDownCapture={gateSend}>
            <ChatInput sessionId={null} />
          </div>
        </div>
      </div>
    </div>
  )
}
