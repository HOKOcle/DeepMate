import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import type { Message, Session } from '../../services/chat/types.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { SummaryHintBar } from './SummaryHintBar.js'
import { UserMessage } from './UserMessage.js'
import { formatMessageTime, shouldShowTimestamp } from './messageTime.js'
import { useVirtualMessages, VIRTUAL_THRESHOLD } from './useVirtualMessages.js'
import styles from './MessageList.module.css'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

/**
 * 消息行外壳：时间戳 + 消息本体，同时作为虚拟滚动的测量单元。
 * `data-message-id` / `data-testid` / `data-message-role` 供自动化自测统计 DOM 节点。
 */
const MessageRow = memo(function MessageRow({
  messageId,
  role,
  timestamp,
  observe,
  children,
}: {
  messageId: string
  role: Message['role']
  /** 相邻消息间隔超过 10 分钟时才显示（规格 §11.3） */
  timestamp: string | null
  observe: ((id: string, element: HTMLElement) => () => void) | null
  children: ReactNode
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = rowRef.current
    if (!element || !observe) {
      return
    }
    return observe(messageId, element)
  }, [messageId, observe])

  return (
    <div
      ref={rowRef}
      className={styles.row}
      data-testid="message"
      data-message-id={messageId}
      data-message-role={role}
    >
      {timestamp === null ? null : <div className={styles.timestamp}>{timestamp}</div>}
      {children}
    </div>
  )
})

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const restoreConsumedRef = useRef(false)
  const messages = getVisibleMessages(session)
  const messageIds = useMemo(() => messages.map((message) => message.id), [messages])
  /** 版本切换后强制渲染锚点行，切换完再清空 */
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const {
    enabled: virtualEnabled,
    start: virtualStart,
    end: virtualEnd,
    topPadding: virtualTopPadding,
    bottomPadding: virtualBottomPadding,
    registerRow: registerVirtualRow,
    sync: syncVirtual,
  } = useVirtualMessages({
    ids: messageIds,
    enabled: messages.length > VIRTUAL_THRESHOLD,
    scrollRef,
    layoutKey: isMobile,
    anchorId,
  })
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current
    if (element && stickyRef.current) {
      element.scrollTop = element.scrollHeight
      scrollTopRef.current = element.scrollTop
      syncVirtual()
    }
  }, [syncVirtual])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      restoreConsumedRef.current = true
      setAnchorId(null)
      syncVirtual()
      return
    }
    // 完成一次版本切换的滚动恢复后，不把阅读位置拉回底部。
    if (restoreConsumedRef.current) {
      restoreConsumedRef.current = false
      syncVirtual()
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, anchorId, scrollToBottom, syncVirtual])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      setAnchorId(messageId)
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      element.scrollTop = scrollTopRef.current
    }
    syncVirtual()
    const onScroll = () => {
      const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < STICKY_THRESHOLD
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom) {
        stickyRef.current = true
      } else if (element.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = element.scrollTop
      syncVirtual()
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => element.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom, syncVirtual])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  const start = virtualEnabled ? virtualStart : 0
  const end = virtualEnabled ? virtualEnd : messages.length
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div
        ref={isMobile ? undefined : scrollRef}
        className={styles.container}
        data-testid={isMobile ? undefined : 'message-list-scroll'}
      >
        <div
          ref={isMobile ? scrollRef : undefined}
          className={styles.scroll}
          data-testid={isMobile ? 'message-list-scroll' : undefined}
        >
          <SummaryHintBar session={session} streaming={streaming} lastMessageId={lastMessageId} />
          <div ref={contentRef} className={styles.column} data-testid="message-list-content">
            {virtualEnabled && virtualTopPadding > 0 ? (
              <div
                className={styles.spacer}
                style={{ height: virtualTopPadding }}
                aria-hidden="true"
              />
            ) : null}
            {messages.slice(start, end).map((message, offset) => {
              const index = start + offset
              const previous = messages[index - 1]
              return (
                <MessageRow
                  key={message.id}
                  messageId={message.id}
                  role={message.role}
                  timestamp={
                    shouldShowTimestamp(message.createdAt, previous?.createdAt)
                      ? formatMessageTime(message.createdAt)
                      : null
                  }
                  observe={registerVirtualRow}
                >
                  {message.role === 'user' ? (
                    <UserMessage
                      sessionId={session.id}
                      message={message}
                      retryUploadId={uploadRetryId}
                      isFirst={index === 0}
                      isLast={index === lastIndex || index === lastIndex - 1}
                      busy={streaming}
                      versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                      onSelectVersion={selectVersion}
                    />
                  ) : (
                    <AssistantMessage
                      sessionId={session.id}
                      roleId={session.roleId}
                      message={message}
                      isLast={index === lastIndex}
                      streaming={streaming && index === lastIndex}
                      busy={streaming}
                      versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                      onSelectVersion={selectVersion}
                    />
                  )}
                </MessageRow>
              )
            })}
            {virtualEnabled && virtualBottomPadding > 0 ? (
              <div
                className={styles.spacer}
                style={{ height: virtualBottomPadding }}
                aria-hidden="true"
              />
            ) : null}
          </div>
        </div>
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
