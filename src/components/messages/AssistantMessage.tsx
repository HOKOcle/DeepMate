import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useMemo, useRef, useState } from 'react'
import {
  IconChevronRightOutline14,
  IconCopyOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import {
  continueReply,
  deleteMessage,
  excludeRound,
  regenerateReply,
  restoreRound,
} from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { copyText } from '../../utils/clipboard.js'
import { pushPage } from '../../app/uiStore.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { CompanionAvatar } from './CompanionAvatar.js'
import { IconForgetOutline16, IconRememberFill16, IconUsageOutline16 } from './CompanionIcons.js'
import { CopyButton } from './CopyButton.js'
import { MessageContextMenu, type ContextMenuItem } from './MessageContextMenu.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { RememberDialog } from './RememberDialog.js'
import { ReplyArea } from './ReplyArea.js'
import { useEnterAnimation } from './useEnterAnimation.js'
import { useLongPress } from './useLongPress.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

/** 长按菜单里的复制：失败时用 toast 说明（与 CopyButton 一致） */
const copyMessageText = async (text: string) => {
  if (!(await copyText(text))) {
    showToast({ key: 'copyFailed', type: 'error' })
  }
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  roleId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  roleId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  const entering = useEnterAnimation(message.createdAt)
  const rootRef = useRef<HTMLDivElement>(null)
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [rememberOpen, setRememberOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const longPress = useLongPress(setMenuPoint)
  const regenCount = message.regenCount ?? 0

  /** 恢复这一轮：先清掉 excluded，再等归档的卡片恢复后按张数提示 */
  const confirmRestore = () => {
    setRestoreOpen(false)
    const restored = restoreRound(sessionId, message.id, (count) => {
      if (count === null) {
        showToast({ key: 'chatRestoreFailed', type: 'error' })
      } else if (count > 0) {
        showToast({ key: 'chatRestoredWithCards', params: { count } })
      } else {
        showToast({ key: 'chatRestoredNoCards' })
      }
    })
    if (!restored) {
      showToast({ key: 'chatRestoreFailed', type: 'error' })
    }
  }

  const menuItems = useMemo<ContextMenuItem[]>(() => {
    const items: ContextMenuItem[] = []
    if (copyText) {
      items.push({
        key: 'copy',
        label: t('copy'),
        icon: <IconCopyOutline16 />,
        onSelect: () => void copyMessageText(copyText),
      })
    }
    if (!busy && !refused) {
      items.push({
        key: 'regenerate',
        label: t('regenerate'),
        icon: <IconRefreshOutline16 />,
        onSelect: () => {
          stopReadAloud()
          regenerateReply(sessionId, message.id)
        },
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
    if (message.excluded) {
      items.push({
        key: 'restore',
        label: t('chatRestoreMenu'),
        icon: <IconRefreshOutline16 />,
        onSelect: () => setRestoreOpen(true),
      })
    }
    return items
  }, [
    busy,
    copyText,
    message.excluded,
    message.id,
    onSelectVersion,
    refused,
    sessionId,
    t,
    versions,
  ])

  return (
    <div
      ref={rootRef}
      className={clsx(
        styles.message,
        entering && styles.entering,
        message.excluded && styles.excluded
      )}
      {...longPress}
    >
      <CompanionAvatar roleId={roleId} />
      <div className={styles.body}>
        {message.excluded ? (
          <button
            type="button"
            className={styles.excludedTag}
            onClick={() => setRestoreOpen(true)}
          >
            {t('chatRestoreTag')}
          </button>
        ) : null}
        {refused ? null : (
          <ReplyArea
            message={message}
            view={view}
            streaming={streaming}
            hasResponse={!!responseText}
          />
        )}
        {answer ? (
          <div className={clsx(styles.answer, streaming && styles.answerStreaming)}>
            <Markdown
              className="ds-assistant-message-main-content"
              content={answer.markdown}
              loading={streaming}
              cacheKey={message.id}
              disableLink={false}
              sources={view.sources}
            />
          </div>
        ) : null}
        {waiting ? (
          <div className={styles.waiting}>
            {[0, 1, 2].map((index) => (
              <span key={index} className={styles.waitingDot} />
            ))}
          </div>
        ) : null}
        {notice?.presentation === 'response' ? (
          <Markdown
            className="ds-assistant-message-main-content"
            content={notice.text}
            loading={false}
            cacheKey={`${message.id}-template`}
            disableLink={false}
          />
        ) : notice ? (
          <div className={styles.notice}>
            <IconWarningOutline16 />
            <span>
              {notice.text}
              {notice.action === 'apiKey' ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={styles.noticeAction}
                    onClick={() => openSettings('api')}
                  >
                    {t('changeApiKey')}
                  </button>
                </>
              ) : null}
              {notice.action === 'topUp' ? (
                <>
                  {' '}
                  <a
                    className={styles.noticeAction}
                    href={TOP_UP_URL}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('topUp')}
                  </a>
                </>
              ) : null}
            </span>
          </div>
        ) : null}
        {!streaming && !refused && view.searchResults.length > 0 ? (
          <div
            className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
            onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
          >
            <SiteThumbnails sources={view.searchResults} />
            <span>
              {t(
                view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
                { count: view.searchResults.length }
              )}
            </span>
          </div>
        ) : null}
        {streaming ? null : (
          <div className={styles.bottom}>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              <div className={styles.actionsLeft}>
                {copyText ? <CopyButton text={copyText} /> : null}
                {responseText && !refused ? (
                  <IconButton
                    icon={<IconRememberFill16 />}
                    tooltip={t('chatRemember')}
                    tooltipPlacement="bottom"
                    disabled={busy || message.excluded}
                    onClick={() => setRememberOpen(true)}
                  />
                ) : null}
                <IconButton
                  icon={<IconForgetOutline16 />}
                  tooltip={t('chatForget')}
                  tooltipPlacement="bottom"
                  disabled={busy || message.excluded}
                  onClick={() => {
                    const ok = excludeRound(sessionId, message.id)
                    showToast(ok ? { key: 'chatForgot' } : { key: 'chatForgetFailed', type: 'error' })
                  }}
                />
                {responseText && !refused ? (
                  <ReadAloudButton messageId={message.id} text={responseText} />
                ) : null}
                <IconButton
                  icon={<IconUsageOutline16 />}
                  tooltip={t('chatUsage')}
                  tooltipPlacement="bottom"
                  onClick={() => pushPage({ name: 'usage', chatId: sessionId, messageId: message.id })}
                />
              </div>
              <div className={styles.actionsRight}>
                <IconButton
                  icon={<IconRefreshOutline16 />}
                  tooltip={t('regenerate')}
                  tooltipPlacement="bottom"
                  disabled={busy || refused}
                  onClick={() => {
                    stopReadAloud()
                    regenerateReply(sessionId, message.id)
                  }}
                />
                <IconButton
                  icon={<IconTrashOutline16 />}
                  tooltip={t('delete')}
                  tooltipPlacement="bottom"
                  disabled={busy}
                  onClick={() => setDeleteOpen(true)}
                />
              </div>
            </div>
            <div className={styles.bottomRight}>
              {regenCount > 0 && !streaming ? (
                <span className={styles.regenCount}>
                  {t('chatRegeneratedCount', { count: regenCount })}
                </span>
              ) : null}
              {isLast && canContinueReply(message) ? (
                <Button
                  variant="outlined"
                  size="s"
                  className={styles.continueButton}
                  disabled={busy}
                  onClick={() => {
                    stopReadAloud()
                    continueReply(sessionId, message.id)
                  }}
                >
                  {t('continueGenerating')}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>
      {menuPoint ? (
        <MessageContextMenu
          point={menuPoint}
          items={menuItems}
          onClose={() => setMenuPoint(null)}
        />
      ) : null}
      {rememberOpen ? (
        <RememberDialog
          sessionId={sessionId}
          messageId={message.id}
          defaultText={responseText}
          onClose={() => setRememberOpen(false)}
          onSaved={(saved) => {
            setRememberOpen(false)
            showToast(saved ? { key: 'chatRememberSaved' } : { key: 'chatRememberFailed', type: 'error' })
          }}
        />
      ) : null}
      {deleteOpen ? (
        <Modal
          title={t('chatDeleteTitle')}
          onClose={() => setDeleteOpen(false)}
          footer={
            <>
              <Button variant="outlined" onClick={() => setDeleteOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const ok = deleteMessage(sessionId, message.id)
                  setDeleteOpen(false)
                  showToast(ok ? { key: 'chatDeleted' } : { key: 'chatDeleteFailed', type: 'error' })
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('chatDeleteDescription')}
        </Modal>
      ) : null}
      {restoreOpen ? (
        <Modal
          title={t('chatRestoreTitle')}
          onClose={() => setRestoreOpen(false)}
          footer={
            <>
              <Button variant="outlined" onClick={() => setRestoreOpen(false)}>
                {t('cancel')}
              </Button>
              <Button onClick={confirmRestore}>{t('chatRestoreConfirm')}</Button>
            </>
          }
        >
          {t('chatRestoreDescription')}
        </Modal>
      ) : null}
    </div>
  )
})
