/**
 * 设置 → 记忆（规格 §11.6 / §16）：
 * 自动提取总开关、按角色单独开关、「本轮不提取」（只对下一轮生效一次）、
 * 当日记忆功能产生的额外消耗、九维度卡片数量与启用状态（只读，点进去到记忆页）。
 *
 * 结构上按「自动提取 / 按角色 / 本轮与消耗 / 维度」四张分组卡片排布。
 */
import { useEffect, useMemo, useState } from 'react'
import { pushPage } from '../../app/uiStore.js'
import { useTranslate } from '../../i18n/index.js'
import { CARD_TYPES, type CardType, type MemoryCard } from '../../services/companion/types.js'
import { formatAmount } from '../../services/cost/pricing.js'
import { loadTodayMemoryUsage } from '../../services/cost/ledger.js'
import { cardsPath } from '../../services/storage/paths.js'
import { readVersioned } from '../../services/storage/records.js'
import { legacyMemoryUsageToday } from '../../services/memory/usage.js'
import { loadRoles, updateRole, useRoles } from '../../services/roles/roles.js'
import {
  setAutoMemoryGlobal,
  setMemorySharedAcrossChats,
  setSkipMemoryThisRound,
  useSettings,
} from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import {
  SettingCell,
  SettingsGroup,
  SettingsSubPage,
  ToggleSwitch,
} from './SettingsShared.js'
import {
  IconClock20,
  IconLayers20,
  IconSparkles20,
  IconUser20,
  IconWallet20,
} from './SettingsIcons.js'
import styles from './Settings.module.css'

type DayCost = { requests: number; cost: number }

export const MemorySettingsPage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const autoMemoryGlobal = useSettings((state) => state.autoMemoryGlobal)
  const memoryShared = useSettings((state) => state.memorySharedAcrossChats)
  const activeChatId = useChatStore((state) => state.activeId)
  const skipThisRound = useSettings((state) => state.skipMemoryThisRound)
  const roles = useRoles((state) => state.roles)
  const rolesReady = useRoles((state) => state.ready)
  const activeRoleId = useRoles((state) => state.activeRoleId)
  const [cost, setCost] = useState<DayCost | null>(null)
  const [costFailed, setCostFailed] = useState(false)
  const [counts, setCounts] = useState<Record<CardType, { total: number; enabled: number }> | null>(
    null
  )
  const [countsFailed, setCountsFailed] = useState(false)

  const role = useMemo(
    () => roles.find((item) => item.id === activeRoleId) ?? roles[0],
    [roles, activeRoleId]
  )

  useEffect(() => {
    let cancelled = false
    void loadTodayMemoryUsage()
      .then((usage) => {
        if (cancelled) {
          return
        }
        // 旧版 memory 域曾用 localStorage 单独记过一笔账；作为迁移兜底只读一次，
        // 有新的 cost 台账后以台账为准。
        if (usage.requests === 0) {
          try {
            const legacy = legacyMemoryUsageToday()
            if (legacy && legacy.requests > 0) {
              setCost({ requests: legacy.requests, cost: legacy.cost ?? 0 })
              return
            }
          } catch {
            // localStorage 不可用时忽略
          }
        }
        setCost({ requests: usage.requests, cost: usage.cost })
      })
      .catch(() => {
        if (!cancelled) {
          setCostFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!rolesReady) {
      void loadRoles().catch(() => undefined)
    }
  }, [rolesReady])

  useEffect(() => {
    if (!role) {
      return
    }
    let cancelled = false
    void readVersioned<{ version: number; cards: MemoryCard[] }>(cardsPath(role.id), 'cards')
      .then((file) => {
        if (cancelled) {
          return
        }
        const empty = Object.fromEntries(
          CARD_TYPES.map((type) => [type, { total: 0, enabled: 0 }])
        ) as Record<CardType, { total: number; enabled: number }>
        const saved = (file?.cards ?? []).filter(
          (card) => !role || !card.roleId || card.roleId === role.id
        )
        const visible = memoryShared
          ? saved
          : saved.filter(
              (card) => !card.sourceChatId || card.sourceChatId === activeChatId
            )
        for (const card of visible) {
          const bucket = empty[card.type]
          if (!bucket) {
            continue
          }
          bucket.total += 1
          // 启用状态与卡片自身开关一致（归档 / 已作废属于停用）
          if (card.enabled && !card.archived && card.supersededBy === null) {
            bucket.enabled += 1
          }
        }
        setCounts(empty)
      })
      .catch(() => {
        if (!cancelled) {
          setCountsFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [role, memoryShared, activeChatId])

  const costText = costFailed
    ? t('stMemoryTodayCostUnknown')
    : cost
      ? cost.requests > 0
        ? t('stMemoryTodayCostDesc', {
            requests: cost.requests,
            cost: formatAmount(cost.cost),
          })
        : t('stMemoryTodayCostEmpty')
      : t('stLoading')

  return (
    <SettingsSubPage title={t('stMemoryTitle')} onBack={onBack}>
      <SettingsGroup label={t('stGroupMemoryAuto')}>
        <SettingCell
          icon={<IconSparkles20 />}
          label={t('stMemoryAutoGlobal')}
          description={t('stMemoryAutoGlobalDesc')}
          action={
            <ToggleSwitch
              checked={autoMemoryGlobal}
              label={t('stMemoryAutoGlobal')}
              onChange={setAutoMemoryGlobal}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupMemoryShared')}>
        <SettingCell
          icon={<IconLayers20 />}
          label={t('stMemoryShared')}
          description={t('stMemorySharedDesc')}
          action={
            <ToggleSwitch
              checked={memoryShared}
              label={t('stMemoryShared')}
              onChange={setMemorySharedAcrossChats}
            />
          }
        />
        <div className={styles.groupBlock}>
          <div className={styles.rowDesc}>
            {memoryShared ? t('stMemorySharedOn') : t('stMemorySharedOff')}
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup label={t('stMemoryPerRole')}>
        {roles.length === 0 ? (
          <div className={styles.groupBlock}>
            <div className={styles.rowDesc}>{t('stMemoryNoRoles')}</div>
          </div>
        ) : (
          roles.map((item) => (
            <SettingCell
              key={item.id}
              icon={<IconUser20 />}
              label={item.name}
              description={item.autoMemory ? t('stMemoryEnabled') : t('stMemoryDisabled')}
              action={
                <ToggleSwitch
                  checked={item.autoMemory}
                  label={item.name}
                  onChange={(next) => {
                    void updateRole(item.id, { autoMemory: next }).catch(() => undefined)
                  }}
                />
              }
            />
          ))
        )}
      </SettingsGroup>

      <SettingsGroup label={t('stGroupMemoryRound')}>
        <SettingCell
          icon={<IconClock20 />}
          label={t('stMemorySkipRound')}
          description={skipThisRound ? t('stMemorySkipRoundOn') : t('stMemorySkipRoundDesc')}
          action={
            skipThisRound ? (
              <Button
                variant="outlined"
                size="m"
                className={styles.cellButton}
                onClick={() => setSkipMemoryThisRound(false)}
              >
                {t('stMemorySkipRoundCancel')}
              </Button>
            ) : (
              <Button
                variant="outlined"
                size="m"
                className={styles.cellButton}
                onClick={() => setSkipMemoryThisRound(true)}
              >
                {t('stMemorySkipRound')}
              </Button>
            )
          }
        />
        <SettingCell
          icon={<IconWallet20 />}
          label={t('stMemoryTodayCost')}
          description={costText}
        />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupMemoryDimensions')}>
        <div className={styles.groupBlock}>
          <div className={styles.rowDesc}>{t('stMemoryDimensionsDesc')}</div>
        </div>
        {countsFailed ? (
          <div className={styles.groupBlock}>
            <div className={styles.rowDescError}>{t('stMemoryOpenFailed')}</div>
          </div>
        ) : (
          CARD_TYPES.map((type) => {
            const bucket = counts?.[type]
            const disabled = bucket ? bucket.total - bucket.enabled : 0
            return (
              <SettingCell
                key={type}
                icon={<IconLayers20 />}
                label={type}
                description={
                  bucket && bucket.total > 0
                    ? t('stMemoryDimensionCards', { count: bucket.total })
                    : t('stMemoryDimensionEmpty')
                }
                action={
                  disabled > 0 ? (
                    <span className={styles.rowValue}>
                      {t('stMemoryDimensionDisabled', { count: disabled })}
                    </span>
                  ) : undefined
                }
                onClick={() => pushPage({ name: 'memory' })}
              />
            )
          })
        )}
        <SettingCell label={t('stMemoryOpenMemory')} onClick={() => pushPage({ name: 'memory' })} />
      </SettingsGroup>
    </SettingsSubPage>
  )
}
