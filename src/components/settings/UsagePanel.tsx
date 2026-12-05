/**
 * 消耗面板（规格 §11.7）：消息按钮栏右侧图标打开，从下往上弹出。
 *
 * 严格按规格的格式展示：
 * - 本轮消耗额度 [免费/付费] 金额，标注「按空闲时段价格估算」；
 * - 输入 1 元 / 百万 tokens（缓存未命中、缓存命中分两行）、输出 4 元 / 百万 tokens；
 * - 截止本轮上下文占用百分比，超过 60% 变色；拿不到数据显示「未知」，不显示 0。
 *
 * 价格按峰谷取：峰值 01:00–04:00 与 06:00–10:00 UTC（工作日）翻倍，其余时段半价。
 * 数据来自 assistant 消息的 message.usage（请求带 stream_options.include_usage）。
 */
import { useEffect, useRef, useState } from 'react'
import { popPage, useUiStore } from '../../app/uiStore.js'
import { useTranslate } from '../../i18n/index.js'
import type { MessageUsage } from '../../services/api/types.js'
import * as db from '../../services/chat/db.js'
import { useChatStore } from '../../services/chat/store.js'
import { formatAmount, getPricePeriod, priceTokens } from '../../services/cost/pricing.js'
import { contextRatio, hitTokens, missTokens } from '../../services/cost/usage.js'
import { CONTEXT_TOKEN_LIMIT } from '../../services/summary/manager.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import styles from './Settings.module.css'

/** 上下文占用超过该比例变色提示（规格 §11.7） */
const CONTEXT_WARN_RATIO = 0.6

const usageOf = (state: ReturnType<typeof useChatStore.getState>, chatId: string, messageId: string): MessageUsage | undefined => {
  const session = Object.hasOwn(state.sessionCache, chatId) ? state.sessionCache[chatId] : undefined
  const message = session?.messages.find((item) => item.id === messageId)
  return message?.role === 'assistant' ? message.usage : undefined
}

const closePanel = () => {
  if (useUiStore.getState().stack.at(-1)?.name === 'usage') {
    popPage()
  }
}

export const UsagePanel = ({ chatId, messageId }: { chatId: string; messageId: string }) => {
  const t = useTranslate()
  const usage = useChatStore((state) => usageOf(state, chatId, messageId))
  const [fallbackUsage, setFallbackUsage] = useState<MessageUsage | undefined>(undefined)
  const [opened, setOpened] = useState(false)
  const fallbackTried = useRef(false)

  // 会话详情可能还没加载：从存储里取一次该消息的 usage
  useEffect(() => {
    if (usage || fallbackTried.current) {
      return
    }
    fallbackTried.current = true
    let cancelled = false
    void db
      .loadSession(chatId)
      .then((session) => {
        if (cancelled || !session) {
          return
        }
        const message = session.messages.find((item) => item.id === messageId)
        if (message?.role === 'assistant' && message.usage) {
          setFallbackUsage(message.usage)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [chatId, messageId, usage])

  // 入场动画：先挂载在关闭位置，下一帧切到打开位置，由 CSS transition 完成上滑
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpened(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  // Esc 关闭（不用 Modal，避免抢输入焦点）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePanel()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const effectiveUsage = usage ?? fallbackUsage
  const now = Date.now()
  const period = getPricePeriod(now)
  const ratio = contextRatio(effectiveUsage, CONTEXT_TOKEN_LIMIT)
  const totalCost = effectiveUsage
    ? priceTokens(missTokens(effectiveUsage), period.inputPrice) +
      priceTokens(hitTokens(effectiveUsage), period.cacheHitPrice) +
      priceTokens(effectiveUsage.output_tokens ?? 0, period.outputPrice)
    : null
  const missAmount = effectiveUsage
    ? priceTokens(missTokens(effectiveUsage), period.inputPrice)
    : null
  const hitAmount = effectiveUsage
    ? priceTokens(hitTokens(effectiveUsage), period.cacheHitPrice)
    : null
  const outputAmount = effectiveUsage
    ? priceTokens(effectiveUsage.output_tokens ?? 0, period.outputPrice)
    : null
  const contextPercent = ratio === null ? null : Math.round(ratio * 100)
  const contextHigh = ratio !== null && ratio > CONTEXT_WARN_RATIO

  const unknown = t('stUnknown')
  const tokenText = (tokens: number | null) =>
    tokens === null ? unknown : t('stUsageTokens', { count: tokens })
  const amountText = (amount: number | null) =>
    amount === null ? unknown : t('stUsageAmount', { amount: formatAmount(amount) })

  return (
    <div
      className={`${styles.usageOverlay} ${opened ? styles.usageOverlayOpen : ''}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          closePanel()
        }
      }}
    >
      <div
        className={`${styles.usageSheet} ${opened ? styles.usageSheetOpen : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('stUsageTitle')}
      >
        <div className={styles.usageHeader}>
          <span className={styles.usageTitle}>{t('stUsageTitle')}</span>
          <IconButton
            aria-label={t('stUsageClose')}
            icon={<IconCloseOutline16 />}
            onClick={closePanel}
          />
        </div>

        <div className={styles.usageTotalRow}>
          <span className={styles.usageTotalLabel}>{t('stUsageTotal')}</span>
          <span
            className={`${styles.usageTag} ${period.peak ? styles.usageTagPaid : styles.usageTagFree}`}
          >
            {period.peak ? t('stUsagePaid') : t('stUsageFree')}
          </span>
          <span className={styles.usageTotalAmount}>{amountText(totalCost)}</span>
        </div>
        <div className={styles.usageEstimateHint}>
          {period.peak ? t('stUsagePeakNotice') : t('stUsageEstimateHint')}
        </div>

        {effectiveUsage ? null : (
          <div className={styles.usageNoData}>{t('stUsageNoUsage')}</div>
        )}
        <div className={styles.usagePrices}>
          <div className={styles.usagePriceGroup}>
            <div className={styles.usagePriceHead}>
              <span>{t('stUsageInput')}</span>
              <span>{t('stUsagePricePerMillion', { price: period.inputPrice })}</span>
            </div>
            <div className={styles.usageTokenRow}>
              <span className={styles.usageTokenLabel}>{t('stUsageCacheMiss')}</span>
              <span className={styles.usageTokenCount}>
                {tokenText(effectiveUsage ? missTokens(effectiveUsage) : null)}
              </span>
              <span className={styles.usageTokenAmount}>{amountText(missAmount)}</span>
            </div>
            <div className={styles.usageTokenRow}>
              <span className={styles.usageTokenLabel}>{t('stUsageCacheHit')}</span>
              <span className={styles.usageTokenCount}>
                {tokenText(effectiveUsage ? hitTokens(effectiveUsage) : null)}
              </span>
              <span className={styles.usageTokenAmount}>{amountText(hitAmount)}</span>
            </div>
          </div>

          <div className={styles.usagePriceGroup}>
            <div className={styles.usagePriceHead}>
              <span>{t('stUsageOutput')}</span>
              <span>{t('stUsagePricePerMillion', { price: period.outputPrice })}</span>
            </div>
            <div className={styles.usageTokenRow}>
              <span className={styles.usageTokenLabel} />
              <span className={styles.usageTokenCount}>
                {tokenText(effectiveUsage ? (effectiveUsage.output_tokens ?? 0) : null)}
              </span>
              <span className={styles.usageTokenAmount}>{amountText(outputAmount)}</span>
            </div>
          </div>
        </div>

        <div className={styles.usageContextRow}>
          <span>{t('stUsageContext')}</span>
          <span
            className={`${styles.usageContextValue} ${contextHigh ? styles.usageContextHigh : ''}`}
          >
            {contextPercent === null ? unknown : `${contextPercent}%`}
          </span>
        </div>
        {contextPercent !== null ? (
          <div className={styles.usageContextTrack} aria-hidden="true">
            <span
              className={`${styles.usageContextFill} ${contextHigh ? styles.usageContextFillHigh : ''}`}
              style={{ width: `${Math.min(100, Math.max(0, contextPercent))}%` }}
            />
          </div>
        ) : null}
        {contextHigh ? <div className={styles.usageContextHint}>{t('stUsageContextHighHint')}</div> : null}
      </div>
    </div>
  )
}
