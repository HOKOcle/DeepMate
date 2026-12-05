import clsx from 'clsx'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { popPage } from '../../app/uiStore.js'
import { useRoles } from '../../services/roles/roles.js'
import {
  CARD_TYPES,
  type CardType,
  type MemoryCard,
  type Role,
} from '../../services/companion/types.js'
import {
  createCard,
  deleteCard,
  isActiveCard,
  loadCards,
  MIN_WEIGHT,
  updateCard,
  useCards,
} from '../../services/memory/cards.js'
import { bumpMemoryRevision, useSettings } from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconChevronDownOutline14, IconChevronRightOutline14, NewChatIcon } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select, type SelectOption } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import styles from './MemoryPage.module.css'

/** 单条正文最长 200 字（规格 §6.2） */
const MAX_CARD_TEXT = 200
/** 长按快删（规格 §11.5）：500ms 起算，长按后不触发点击 */
const LONG_PRESS_MS = 500
/** 手指/鼠标移动超过 8px 视为滚动，取消长按 */
const MOVE_TOLERANCE_SQ = 64

const EMPTY_CARDS: MemoryCard[] = []
const DEFAULT_TYPE: CardType = '偏好'

const DIMENSION_KEYS: Record<CardType, TranslationKey> = {
  偏好: 'memoryDimPreference',
  日常: 'memoryDimDaily',
  人际: 'memoryDimPeople',
  我们: 'memoryDimUs',
  经历: 'memoryDimExperience',
  目标: 'memoryDimGoal',
  沟通方式: 'memoryDimCommunication',
  特性: 'memoryDimTrait',
  情绪支持: 'memoryDimEmotionalSupport',
}

type InactiveReason = 'disabled' | 'superseded' | 'archived' | 'unverified' | 'lowWeight'

const REASON_KEYS: Record<InactiveReason, TranslationKey> = {
  disabled: 'memoryEditorDisabled',
  superseded: 'memoryEditorSuperseded',
  archived: 'memoryEditorArchived',
  unverified: 'memoryEditorUnverified',
  lowWeight: 'memoryEditorLowWeight',
}

/** 已作废的原因，用于折叠区与编辑弹窗里的说明 */
const inactiveReason = (card: MemoryCard): InactiveReason | null => {
  if (card.supersededBy) {
    return 'superseded'
  }
  if (card.archived) {
    return 'archived'
  }
  if (!card.enabled) {
    return 'disabled'
  }
  if (card.unverified) {
    return 'unverified'
  }
  if (!card.keep && card.weight < MIN_WEIGHT) {
    return 'lowWeight'
  }
  return null
}

/** 句间用句号连接：默认补一个句号，已有结尾标点则保留 */
const TERMINAL = /[。！？!?…]$/
const sentenceText = (text: string): string => {
  const trimmed = text.trim()
  return TERMINAL.test(trimmed) ? trimmed : `${trimmed}。`
}

type MemorySection = { type: CardType; cards: MemoryCard[] }

const groupCards = (cards: MemoryCard[]): { sections: MemorySection[]; inactive: MemoryCard[] } => {
  const byType = new Map<CardType, MemoryCard[]>()
  const inactive: MemoryCard[] = []
  for (const card of cards) {
    if (!isActiveCard(card)) {
      inactive.push(card)
      continue
    }
    const existing = byType.get(card.type)
    if (existing) {
      existing.push(card)
    } else {
      byType.set(card.type, [card])
    }
  }
  const sections: MemorySection[] = []
  for (const type of CARD_TYPES) {
    const grouped = byType.get(type)
    if (grouped && grouped.length > 0) {
      sections.push({ type, cards: grouped })
    }
  }
  inactive.sort((a, b) => b.createdAt - a.createdAt)
  return { sections, inactive }
}

const findCard = (cards: MemoryCard[], id: string | undefined): MemoryCard | undefined =>
  id ? cards.find((card) => card.id === id) : undefined

const cardIdFromEvent = (target: EventTarget | null): string | undefined => {
  if (!(target instanceof Element)) {
    return undefined
  }
  const element = target.closest('[data-card-id]')
  return element instanceof HTMLElement ? element.dataset.cardId : undefined
}

/**
 * 记忆页（规格 §11.5）：标题「记忆」，按九个维度分段，呈现为连续文本。
 * 每句是可点的行内按钮（保留 cardId 映射），长按快删；已作废条目收在底部折叠区。
 */
export const MemoryPage = () => {
  const t = useTranslate()
  const role = useRoles((state) =>
    state.roles.find((item) => item.id === state.activeRoleId)
  )
  const roleId = role?.id ?? null
  const cards = useCards((state) => (state.roleId === roleId ? state.cards : EMPTY_CARDS))
  const ready = useCards((state) => state.roleId === roleId && state.ready)
  const activeChatId = useChatStore((state) => state.activeId)
  const memoryShared = useSettings((state) => state.memorySharedAcrossChats)
  const [editor, setEditor] = useState<{ card: MemoryCard | null } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MemoryCard | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [loadError, setLoadError] = useState(false)

  const cardsRef = useRef<MemoryCard[]>(EMPTY_CARDS)
  const pressTimer = useRef<number | null>(null)
  const pressStart = useRef({ x: 0, y: 0 })
  const suppressClick = useRef(false)

  useEffect(() => {
    cardsRef.current = cards
  }, [cards])

  // 切换角色时关掉弹窗并重新读取该角色的卡片文件
  useEffect(() => {
    setEditor(null)
    setDeleteTarget(null)
    setArchivedOpen(false)
    if (!roleId) {
      return
    }
    let active = true
    setLoadError(false)
    void loadCards(roleId).catch(() => {
      if (active) {
        setLoadError(true)
      }
    })
    return () => {
      active = false
    }
  }, [roleId])

  const visibleCards = useMemo(
    () =>
      memoryShared
        ? cards.filter((card) => card.roleId === roleId)
        : cards.filter(
            (card) =>
              card.roleId === roleId &&
              (card.sourceChatId === null || card.sourceChatId === activeChatId)
          ),
    [cards, memoryShared, activeChatId, roleId]
  )
  const { sections, inactive } = useMemo(() => groupCards(visibleCards), [visibleCards])

  const clearPress = useCallback(() => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current)
      pressTimer.current = null
    }
  }, [])

  // 卸载时清理长按计时器
  useEffect(() => clearPress, [clearPress])

  const closeEditor = useCallback(() => setEditor(null), [])
  const openAdd = useCallback(() => setEditor({ card: null }), [])
  const toggleArchived = useCallback(() => setArchivedOpen((open) => !open), [])
  const cancelDelete = useCallback(() => {
    if (!deleting) {
      setDeleteTarget(null)
    }
  }, [deleting])

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget || !roleId || deleting) {
      return
    }
    setDeleting(true)
    try {
      await deleteCard(roleId, deleteTarget.id)
      bumpMemoryRevision()
      setDeleteTarget(null)
      showToast({ key: 'memoryEditorDeleted' })
    } catch {
      showToast({ key: 'memoryEditorDeleteFailed', type: 'error' })
    } finally {
      setDeleting(false)
    }
  }, [deleteTarget, deleting, roleId])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return
      }
      const card = findCard(cardsRef.current, cardIdFromEvent(event.target))
      if (!card) {
        return
      }
      suppressClick.current = false
      pressStart.current = { x: event.clientX, y: event.clientY }
      clearPress()
      pressTimer.current = window.setTimeout(() => {
        pressTimer.current = null
        suppressClick.current = true
        setDeleteTarget(card)
      }, LONG_PRESS_MS)
    },
    [clearPress]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const dx = event.clientX - pressStart.current.x
      const dy = event.clientY - pressStart.current.y
      if (dx * dx + dy * dy > MOVE_TOLERANCE_SQ) {
        clearPress()
      }
    },
    [clearPress]
  )

  const onPointerEnd = useCallback(() => {
    clearPress()
  }, [clearPress])

  const onClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    const card = findCard(cardsRef.current, cardIdFromEvent(event.target))
    if (card) {
      setEditor({ card })
    }
  }, [])

  const preventContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (cardIdFromEvent(event.target) !== undefined) {
      event.preventDefault()
    }
  }, [])

  const retryLoad = useCallback(() => {
    if (roleId) {
      setLoadError(false)
      void loadCards(roleId).catch(() => setLoadError(true))
    }
  }, [roleId])

  const showEmpty = ready && visibleCards.length === 0

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <IconButton
          size="m"
          tone="primary"
          className={styles.backButton}
          icon={<IconChevronRightOutline14 />}
          tooltip={t('roleEditorBack')}
          onClick={popPage}
        />
        <div className={styles.title}>{t('memoryPageTitle')}</div>
        <IconButton
          size="m"
          tone="primary"
          icon={<NewChatIcon />}
          tooltip={t('memoryPageAdd')}
          disabled={!roleId}
          onClick={openAdd}
        />
      </div>

      <div
        className={styles.scroll}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerLeave={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClick={onClick}
        onContextMenu={preventContextMenu}
      >
        {!roleId ? (
          <div className={styles.state}>
            <div className={styles.stateTitle}>{t('memoryPageNoRole')}</div>
            <div className={styles.stateHint}>{t('memoryPageNoRoleHint')}</div>
          </div>
        ) : loadError ? (
          <div className={styles.state}>
            <div>{t('memoryPageLoadFailed')}</div>
            <Button variant="outlined" size="m" onClick={retryLoad}>
              {t('memoryPageRetry')}
            </Button>
          </div>
        ) : !ready ? (
          <div className={styles.state}>{t('memoryPageLoading')}</div>
        ) : showEmpty ? (
          <div className={styles.state}>
            <div className={styles.stateTitle}>{t('memoryPageEmpty')}</div>
            <div className={styles.stateHint}>{t('memoryPageEmptyHint')}</div>
          </div>
        ) : (
          <>
            {sections.map((section) => (
              <section key={section.type} className={styles.section}>
                <h2 className={styles.sectionTitle}>{t(DIMENSION_KEYS[section.type])}</h2>
                <div className={styles.sentences}>
                  {section.cards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      className={styles.sentence}
                      data-card-id={card.id}
                    >
                      {sentenceText(card.text)}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}

        <div className={styles.archived}>
          <button
            type="button"
            className={styles.archivedToggle}
            aria-expanded={archivedOpen}
            onClick={toggleArchived}
          >
            <span>{t('memoryPageArchivedCount', { count: inactive.length })}</span>
            <span className={clsx(styles.chevron, archivedOpen && styles.chevronOpen)}>
              <IconChevronDownOutline14 />
            </span>
          </button>
          {archivedOpen ? (
            inactive.length === 0 ? (
              <div className={styles.archivedEmpty}>{t('memoryPageArchivedEmpty')}</div>
            ) : (
              <div className={styles.archivedList}>
                {inactive.map((card) => {
                  const reason = inactiveReason(card)
                  return (
                    <button
                      key={card.id}
                      type="button"
                      className={styles.archivedItem}
                      data-card-id={card.id}
                    >
                      <span className={styles.archivedText}>{sentenceText(card.text)}</span>
                      {reason ? (
                        <span className={styles.archivedReason}>{t(REASON_KEYS[reason])}</span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            )
          ) : null}
        </div>
      </div>

      {editor ? (
        <MemoryCardEditor
          key={editor.card?.id ?? 'new'}
          role={role ?? null}
          card={editor.card}
          onClose={closeEditor}
        />
      ) : null}

      {deleteTarget ? (
        <Modal
          title={t('memoryDeleteTitle')}
          onClose={cancelDelete}
          footer={
            <>
              <Button variant="outlined" disabled={deleting} onClick={cancelDelete}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={deleting} onClick={() => void confirmDelete()}>
                {t('memoryDeleteConfirm')}
              </Button>
            </>
          }
        >
          <div className={styles.deleteText}>{sentenceText(deleteTarget.text)}</div>
          <div className={styles.deleteHint}>{t('memoryDeleteDescription')}</div>
        </Modal>
      ) : null}
    </div>
  )
}

/** 记忆卡编辑弹窗（规格 §11.5：内容、维度、来源、启用、删除） */
const MemoryCardEditor = memo(function MemoryCardEditor({
  role,
  card,
  onClose,
}: {
  role: Role | null
  card: MemoryCard | null
  onClose: () => void
}) {
  const t = useTranslate()
  const [text, setText] = useState(card?.text ?? '')
  const [type, setType] = useState<CardType>(card?.type ?? DEFAULT_TYPE)
  const [enabled, setEnabled] = useState(card?.enabled ?? true)
  const [busy, setBusy] = useState(false)

  const typeOptions = useMemo<SelectOption<CardType>[]>(
    () => CARD_TYPES.map((item) => ({ value: item, label: t(DIMENSION_KEYS[item]) })),
    [t]
  )

  const onTextChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.target.value)
  }, [])
  const onTypeChange = useCallback((value: CardType) => setType(value), [])
  const toggleEnabled = useCallback(() => setEnabled((value) => !value), [])
  const close = useCallback(() => {
    if (!busy) {
      onClose()
    }
  }, [busy, onClose])

  const submit = useCallback(async () => {
    if (!role || busy) {
      return
    }
    const trimmed = text.trim()
    if (!trimmed) {
      showToast({ key: 'memoryEditorEmptyText', type: 'error' })
      return
    }
    setBusy(true)
    try {
      if (card) {
        await updateCard(role.id, card.id, { text: trimmed, type, enabled })
      } else {
        await createCard(role, { type, text: trimmed })
      }
      bumpMemoryRevision()
      showToast({ key: 'memoryEditorSaved' })
      onClose()
    } catch {
      showToast({ key: 'memoryEditorSaveFailed', type: 'error' })
    } finally {
      setBusy(false)
    }
  }, [busy, card, enabled, onClose, role, text, type])

  const remove = useCallback(async () => {
    if (!role || !card || busy) {
      return
    }
    setBusy(true)
    try {
      await deleteCard(role.id, card.id)
      bumpMemoryRevision()
      showToast({ key: 'memoryEditorDeleted' })
      onClose()
    } catch {
      showToast({ key: 'memoryEditorDeleteFailed', type: 'error' })
    } finally {
      setBusy(false)
    }
  }, [busy, card, onClose, role])

  const reason = card ? inactiveReason(card) : null

  return (
    <Modal
      title={card ? t('memoryEditorEditTitle') : t('memoryEditorAddTitle')}
      closable
      className={styles.editorDialog}
      mainClassName={styles.editorMain}
      onClose={close}
      footer={
        <div className={styles.editorFooter}>
          {card ? (
            <Button
              variant="dangerOutlined"
              size="m"
              className={styles.deleteButton}
              disabled={busy}
              onClick={() => void remove()}
            >
              {t('memoryEditorDelete')}
            </Button>
          ) : null}
          <Button variant="outlined" size="m" disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            size="m"
            disabled={busy || text.trim().length === 0}
            onClick={() => void submit()}
          >
            {t('memoryEditorSave')}
          </Button>
        </div>
      }
    >
      <div className={styles.editorBody}>
        <label className={styles.field}>
          <span className={styles.label}>{t('memoryEditorText')}</span>
          <textarea
            className={styles.textarea}
            rows={3}
            maxLength={MAX_CARD_TEXT}
            value={text}
            placeholder={t('memoryEditorTextPlaceholder')}
            onChange={onTextChange}
          />
          <span className={styles.counter}>
            {t('memoryEditorTextCount', { count: text.length, max: MAX_CARD_TEXT })}
          </span>
        </label>

        <div className={styles.field}>
          <span className={styles.label}>{t('memoryEditorType')}</span>
          <div className={styles.inlineControl}>
            <Select
              ariaLabel={t('memoryEditorType')}
              value={type}
              options={typeOptions}
              onChange={onTypeChange}
            />
          </div>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>{t('memoryEditorSource')}</span>
          <span className={styles.source}>
            {card?.sourceMsgId ? t('memoryPageSourceMessage') : t('memoryPageSourceManual')}
          </span>
          {card?.evidence ? (
            <>
              <span className={styles.label}>{t('memoryEditorEvidence')}</span>
              <blockquote className={styles.evidence}>{card.evidence}</blockquote>
            </>
          ) : null}
          {reason ? <span className={styles.reason}>{t(REASON_KEYS[reason])}</span> : null}
        </div>

        <div className={styles.switchRow}>
          <div className={styles.switchText}>
            <span className={styles.label}>{t('memoryEditorEnabled')}</span>
            <span className={styles.hint}>{t('memoryEditorEnabledHint')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={t('memoryEditorEnabled')}
            className={clsx(styles.switch, enabled && styles.switchOn)}
            onClick={toggleEnabled}
          >
            <span className={styles.switchThumb} />
          </button>
        </div>
      </div>
    </Modal>
  )
})
