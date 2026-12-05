import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { startNewChat } from '../../app/uiStore.js'
import type { Session } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import styles from './SessionView.module.css'

/**
 * 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底。
 * 页面级左右留白与空白页保持一致：移动端 16px、桌面端 24px，桌面内容列最大 672px，
 * 消息列与输入卡共用 SessionView 里的 --chat-gutter / --chat-column-max-width，
 * 避免出现消息后整页变窄。免责文案已移除（空白页没有该文案，保留会额外占高度导致布局跳动）。
 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = session.title || t('untitledChat')
  return (
    <div className={styles.view}>
      {isMobile ? (
        <div className={styles.mobileHeader}>
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconMenuOutline20 />}
            aria-label={t('expandSiderbarButton')}
            onClick={openMobileSider}
          />
          <div className={styles.mobileTitle}>{title}</div>
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={startNewChat}
          />
        </div>
      ) : (
        <div className={styles.header}>
          <div className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}>
            {title}
          </div>
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            <ChatInput sessionId={session.id} />
          </div>
        }
      />
    </div>
  )
}
