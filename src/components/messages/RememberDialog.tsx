import { memo, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { CARD_TYPES, type CardType } from '../../services/companion/types.js'
import { rememberMessage } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import styles from './RememberDialog.module.css'

/** 九维度（规格 §6.1）的显示文案；存进卡片的是 CARD_TYPES 里的中文原值。 */
const CARD_TYPE_LABEL_KEYS = {
  偏好: 'chatCardTypePreference',
  日常: 'chatCardTypeDaily',
  人际: 'chatCardTypePeople',
  我们: 'chatCardTypeUs',
  经历: 'chatCardTypePast',
  目标: 'chatCardTypeGoal',
  沟通方式: 'chatCardTypeCommunication',
  特性: 'chatCardTypeTrait',
  情绪支持: 'chatCardTypeSupport',
} as const satisfies Record<CardType, string>

/** 默认维度：从消息里手记的多是「关于用户」的稳定信息，偏好最常用 */
const DEFAULT_TYPE: CardType = '偏好'

/**
 * 「记住这句」弹窗（规格 §11.3）：让用户选九维度、可编辑正文，默认取消息正文，
 * 确认后写一张记忆卡（evidence 用该句原文，由 store 处理）。
 */
export const RememberDialog = memo(function RememberDialog({
  sessionId,
  messageId,
  defaultText,
  onClose,
  onSaved,
}: {
  sessionId: string
  messageId: string
  defaultText: string
  onClose: () => void
  onSaved: (saved: boolean) => void
}) {
  const t = useTranslate()
  const [type, setType] = useState<CardType>(DEFAULT_TYPE)
  const [text, setText] = useState(defaultText)
  const [saving, setSaving] = useState(false)
  const options = useMemo(
    () => CARD_TYPES.map((value) => ({ value, label: t(CARD_TYPE_LABEL_KEYS[value]) })),
    [t]
  )
  const canSave = !saving && text.trim() !== ''

  return (
    <Modal
      title={t('chatRememberTitle')}
      closable
      onClose={() => {
        if (!saving) {
          onClose()
        }
      }}
      footer={
        <>
          <Button variant="outlined" disabled={saving} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canSave}
            onClick={async () => {
              if (!canSave) {
                return
              }
              setSaving(true)
              try {
                const saved = await rememberMessage(sessionId, messageId, {
                  type,
                  text: text.trim(),
                })
                onSaved(saved)
              } catch {
                onSaved(false)
              } finally {
                setSaving(false)
              }
            }}
          >
            {t('confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.field}>
        <span className={styles.label}>{t('chatRememberType')}</span>
        <Select
          value={type}
          options={options}
          onChange={setType}
          ariaLabel={t('chatRememberType')}
          disabled={saving}
        />
      </div>
      <div className={styles.field}>
        <span className={styles.label}>{t('chatRememberContent')}</span>
        <textarea
          className={styles.textarea}
          value={text}
          rows={4}
          maxLength={200}
          disabled={saving}
          aria-label={t('chatRememberContent')}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <p className={styles.hint}>{t('chatRememberHint')}</p>
    </Modal>
  )
})
