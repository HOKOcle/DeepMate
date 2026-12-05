/**
 * 设置 → 状态（规格 §9.5 显示）：
 * 当前情绪与亲近写成词、心结列表（可手动标记已解开）、最近 20 条变化时间线。
 * 聊天界面不显示数值，只有这里展示；时间统一 YYYY-MM-DD HH:MM。
 *
 * 数据来自 mood 域的 `services/mood/status.ts`（loadStatusView / resolveKnot）。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setActiveRole, useRoles } from '../../services/roles/roles.js'
import { loadStatusView, resolveKnot, type StatusView } from '../../services/mood/status.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { SettingsGroup, SettingsSubPage, SettingCell } from './SettingsShared.js'
import styles from './Settings.module.css'

/** 时间线最多展示最近 20 条（规格 §9.5） */
const TIMELINE_LIMIT = 20

export const StatusPage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const roles = useRoles((state) => state.roles)
  const activeRoleId = useRoles((state) => state.activeRoleId)
  const role = useMemo(
    () => roles.find((item) => item.id === activeRoleId) ?? roles[0],
    [roles, activeRoleId]
  )
  const [view, setView] = useState<StatusView | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [resolving, setResolving] = useState<string | null>(null)

  const reload = async (roleId: string) => {
    setLoading(true)
    setFailed(false)
    try {
      const next = await loadStatusView(roleId)
      setView(next)
    } catch {
      setFailed(true)
      setView(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!role) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setFailed(false)
    void loadStatusView(role.id)
      .then((next) => {
        if (!cancelled) {
          setView(next)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [role])

  const resolve = async (knotId: string) => {
    if (!role || resolving) {
      return
    }
    setResolving(knotId)
    try {
      await resolveKnot(role.id, knotId)
      await reload(role.id)
      showToast({ key: 'stStatusKnotResolvedToast' })
    } catch {
      showToast({ key: 'stSectionLoadFailed', type: 'error' })
    } finally {
      setResolving(null)
    }
  }

  const timeline = view ? [...view.timeline].slice(-TIMELINE_LIMIT).reverse() : []

  return (
    <SettingsSubPage title={t('stStatusTitle')} onBack={onBack}>
      <SettingsGroup>
        {roles.length > 1 ? (
          <SettingCell
            label={t('stStatusRole')}
            action={
              <Select
                ariaLabel={t('stStatusRole')}
                value={role?.id ?? ''}
                options={roles.map((item) => ({ value: item.id, label: item.name }))}
                onChange={(value) => setActiveRole(value)}
              />
            }
          />
        ) : (
          <SettingCell label={t('stStatusRole')} description={role?.name ?? t('stUnknown')} />
        )}
      </SettingsGroup>

      {loading ? (
        <SettingsGroup>
          <div className={styles.groupBlock}>
            <div className={styles.rowDesc}>{t('stLoading')}</div>
          </div>
        </SettingsGroup>
      ) : failed ? (
        <SettingsGroup>
          <div className={styles.groupBlock}>
            <div className={styles.rowDescError}>{t('stStatusLoadFailed')}</div>
          </div>
        </SettingsGroup>
      ) : view ? (
        <>
          <SettingsGroup label={t('stGroupStatusMood')}>
            <div className={styles.statusWords}>
              <div className={styles.statusWordBlock}>
                <div className={styles.blockLabel}>{t('stStatusEmotions')}</div>
                <div className={styles.statusWordValue}>
                  {view.emotions.length > 0
                    ? view.emotions.map((emotion) => emotion.word).join('、')
                    : t('stNoData')}
                </div>
              </div>
              <div className={styles.statusWordBlock}>
                <div className={styles.blockLabel}>{t('stStatusBond')}</div>
                <div className={styles.statusWordValue}>{view.bondWord || t('stUnknown')}</div>
              </div>
            </div>
          </SettingsGroup>

          <SettingsGroup label={t('stGroupStatusKnots')}>
            {view.knots.length === 0 ? (
              <div className={styles.groupBlock}>
                <div className={styles.rowDesc}>{t('stStatusNoKnots')}</div>
              </div>
            ) : (
              view.knots.map((knot) => (
                <div key={knot.id} className={styles.groupRow}>
                  <span className={styles.rowText}>
                    <span className={styles.rowLabel}>{knot.cause}</span>
                    <span className={styles.rowDesc}>
                      {t('stStatusKnotStage', { stage: knot.stageWord })}
                      {' · '}
                      {t('stStatusKnotSince', { time: knot.createdAt || t('stUnknown') })}
                    </span>
                  </span>
                  <span className={styles.rowAction}>
                    <Button
                      variant="outlined"
                      size="s"
                      className={styles.cellButton}
                      disabled={
                        resolving !== null ||
                        knot.stageWord === '已解开' ||
                        knot.stageWord === t('stStatusKnotResolved')
                      }
                      onClick={() => void resolve(knot.id)}
                    >
                      {t('stStatusKnotResolve')}
                    </Button>
                  </span>
                </div>
              ))
            )}
          </SettingsGroup>

          <SettingsGroup label={t('stGroupStatusTimeline')}>
            {timeline.length === 0 ? (
              <div className={styles.groupBlock}>
                <div className={styles.rowDesc}>{t('stStatusNoTimeline')}</div>
              </div>
            ) : (
              timeline.map((entry) => (
                <div key={`${entry.at}-${entry.event}`} className={styles.timelineItem}>
                  <span className={styles.timelineTime}>{entry.at || t('stUnknown')}</span>
                  <span className={styles.timelineEvent}>{entry.event}</span>
                  <span className={styles.timelineMood}>
                    {entry.emotionsWord}
                    {entry.bondWord ? ` · ${entry.bondWord}` : ''}
                  </span>
                </div>
              ))
            )}
          </SettingsGroup>
        </>
      ) : (
        <SettingsGroup>
          <div className={styles.groupBlock}>
            <div className={styles.rowDesc}>{t('stNoData')}</div>
          </div>
        </SettingsGroup>
      )}
    </SettingsSubPage>
  )
}
