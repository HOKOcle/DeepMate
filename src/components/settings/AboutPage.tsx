/**
 * 设置 → 关于（规格 §11.6）：版本记录与开源许可。
 * 产品名统一 DeepMate；保留上游 chat-demo 的 MIT 归属声明。
 */
import { useMemo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { platformSummary } from '../../services/platform/index.js'
import { dataVersion } from '../../services/storage/records.js'
import { PageHint, SettingCell, SettingsGroup, SettingsSubPage } from './SettingsShared.js'
import {
  IconBook20,
  IconDatabase20,
  IconMonitor20,
  IconSparkles20,
  IconTag20,
} from './SettingsIcons.js'
import styles from './Settings.module.css'

/** 构建期写入 meta[name="application-version"]；读不到时用 package.json 的版本 */
const FALLBACK_VERSION = '0.1.4'

const readAppVersion = (): string => {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="application-version"]')
  const content = meta?.content.trim()
  return content ? content : FALLBACK_VERSION
}

/** 当前使用的模型（与 store 的 MODEL 常量一致） */
const MODEL = 'deepseek-flash'

export const AboutPage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const version = useMemo(readAppVersion, [])
  const platform = useMemo(platformSummary, [])

  return (
    <SettingsSubPage title={t('stAboutTitle')} onBack={onBack}>
      <div className={styles.aboutBrand}>
        <div className={styles.aboutName}>{t('stProductName')}</div>
        <div className={styles.aboutVersion}>{t('stAboutVersionValue', { version })}</div>
      </div>

      <SettingsGroup label={t('stGroupAboutApp')}>
        <SettingCell icon={<IconTag20 />} label={t('stAboutVersion')} description={version} />
        <SettingCell
          icon={<IconBook20 />}
          label={t('stAboutUpstream')}
          description={t('stAboutUpstreamValue')}
        />
        <SettingCell icon={<IconMonitor20 />} label={t('stAboutPlatform')} description={platform} />
        <SettingCell icon={<IconSparkles20 />} label={t('stAboutModel')} description={MODEL} />
        <SettingCell
          icon={<IconDatabase20 />}
          label={t('stAboutDataVersion')}
          description={String(dataVersion)}
        />
      </SettingsGroup>

      <SettingsGroup label={t('stAboutVersionHistory')}>
        <div className={styles.groupBlock}>
          <ul className={styles.aboutList}>
            <li className={styles.aboutListItem}>{t('stAboutVersionHistoryRows')}</li>
            <li className={styles.aboutListItem}>{t('stAboutVersionHistoryUpstream')}</li>
          </ul>
        </div>
      </SettingsGroup>

      <SettingsGroup label={t('stAboutLicense')}>
        <div className={styles.groupBlock}>
          <ul className={styles.aboutList}>
            <li className={styles.aboutListItem}>{t('stAboutLicenseUpstream')}</li>
            <li className={styles.aboutListItem}>{t('stAboutLicenseDeps')}</li>
          </ul>
          <p className={styles.aboutAttribution}>{t('stAboutAttribution')}</p>
        </div>
      </SettingsGroup>

      <PageHint>{t('stAboutLicenseNote')}</PageHint>
    </SettingsSubPage>
  )
}
