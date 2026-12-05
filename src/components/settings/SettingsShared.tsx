/**
 * 设置页的公共零件（规格 §11.6 / §11.0）：
 * - 整页壳（返回箭头 + 居中标题 + 可选信息圆钮 + 可滚动内容），顶部栏吸顶、半透明；
 * - 分组卡片 `SettingsGroup`：只是视觉容器，不再参与水波纹（按下反馈按行/按控件触发）；
 * - 设置行 `SettingCell`：可选 20px 线性图标 + 标题 + 副标题 + 右侧控件 + 箭头；
 * - 开关、字节格式化、主题分段选择、语言 / 音色 / 位置选择块。
 */
import clsx from 'clsx'
import { useEffect, type ReactNode } from 'react'
import { IconButton } from '../base/IconButton.js'
import { Select } from '../base/Select.js'
import { useTranslate } from '../../i18n/index.js'
import {
  isChineseBrowser,
  setFontSize,
  setLocale,
  setLocation,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { getRegionName, provinces, regionCodes } from '../../services/location.js'
import {
  IconArrowLeft20,
  IconChevronRight16,
  IconGlobe20,
  IconInfo20,
  IconMapPin20,
  IconMic20,
  IconMonitor20,
  IconMoon20,
  IconSun20,
  IconTextSize20,
} from './SettingsIcons.js'
import styles from './Settings.module.css'

/** 设置行的状态提示；`key` 是文案键，`reason` 是失败原因的文案键 */
export type SettingStatus = {
  key: string
  params?: Record<string, string | number>
  error?: boolean
} | null

export const errorSettingStatus = (key: string, error: unknown): SettingStatus => ({
  key,
  params: { message: error instanceof Error ? error.message : String(error) },
  error: true,
})

/* ---------------- 整页壳 ---------------- */

/**
 * 设置子页：顶部返回 + 居中标题（右侧可选信息圆钮），内容区滚动（移动端留 safe-area）。
 * 返回按钮只回上一级设置分组，由调用方决定。
 */
export const SettingsSubPage = ({
  title,
  onBack,
  children,
  footer,
  info,
}: {
  title: string
  onBack?: () => void
  children: ReactNode
  footer?: ReactNode
  /** 右侧信息圆钮；不传时用等宽占位保证标题真正居中 */
  info?: { label: string; onClick: () => void }
}) => {
  const t = useTranslate()
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        {onBack ? (
          <IconButton
            className={styles.pageBack}
            size="m"
            tone="primary"
            aria-label={t('stBack')}
            icon={<IconArrowLeft20 />}
            onClick={onBack}
          />
        ) : (
          <span className={styles.pageBackSpacer} />
        )}
        <div className={styles.pageTitle}>{title}</div>
        {info ? (
          <IconButton
            className={styles.headerInfo}
            size="m"
            tone="primary"
            aria-label={info.label}
            icon={<IconInfo20 />}
            onClick={info.onClick}
          />
        ) : (
          <span className={styles.pageBackSpacer} />
        )}
      </header>
      <div className={styles.pageScroll}>
        <div className={styles.pageColumn}>{children}</div>
      </div>
      {footer ? <div className={styles.pageFooter}>{footer}</div> : null}
    </div>
  )
}

/* ---------------- 分组卡片 ---------------- */

/**
 * 分组卡片：圆角大卡片 + 可选分组标题。卡片本身只是容器，
 * 按下反馈由全局 ripple 落在真正命中的行 / 控件上（各自裁切圆角，互不带亮）。
 */
export const SettingsGroup = ({
  label,
  children,
  className,
}: {
  label?: string
  children: ReactNode
  className?: string
}) => (
  <section className={styles.groupSection}>
    {label ? <div className={styles.groupLabel}>{label}</div> : null}
    <div className={clsx(styles.group, className)}>{children}</div>
  </section>
)

/* ---------------- 设置行 ---------------- */

/**
 * 设置行：可选线性图标 + 标题 / 状态说明 + 右侧操作 + 可点击时的箭头。
 * 整行可点时渲染成 `<button>`，点击反馈由全局水波纹落在行自身（CSS 裁切圆角）；
 * 纯展示行不渲染 pointer / hover 反馈。
 */
export const SettingCell = ({
  label,
  description,
  status,
  action,
  icon,
  onClick,
  chevron,
  danger,
  disabled,
  className,
}: {
  label: string
  description?: string
  status?: SettingStatus
  action?: ReactNode
  icon?: ReactNode
  onClick?: () => void
  chevron?: boolean
  danger?: boolean
  disabled?: boolean
  className?: string
}) => {
  const t = useTranslate()
  const clickable = Boolean(onClick) && !disabled
  const content = (
    <>
      {icon ? <span className={styles.rowIcon}>{icon}</span> : null}
      <span className={styles.rowText}>
        <span className={styles.rowLabel}>{label}</span>
        {status || description ? (
          <span className={clsx(styles.rowDesc, status?.error && styles.rowDescError)}>
            {status ? t(status.key, status.params ?? { message: t('stUnknown') }) : description}
          </span>
        ) : null}
      </span>
      {action ? <span className={styles.rowAction}>{action}</span> : null}
      {clickable && chevron !== false ? (
        <span className={styles.rowChevron}>
          <IconChevronRight16 />
        </span>
      ) : null}
    </>
  )

  if (clickable) {
    return (
      <button
        type="button"
        className={clsx(
          styles.groupRow,
          styles.groupRowButton,
          danger && styles.groupRowDanger,
          className
        )}
        onClick={onClick}
      >
        {content}
      </button>
    )
  }
  return (
    <div
      className={clsx(
        styles.groupRow,
        disabled && styles.groupRowDisabled,
        danger && styles.groupRowDanger,
        className
      )}
      aria-disabled={disabled || undefined}
    >
      {content}
    </div>
  )
}

/** 分类入口行：整行可点，纯线性图标 + 标题 + 说明 + 右侧箭头 */
export const SettingCategoryRow = ({
  label,
  description,
  icon,
  onClick,
}: {
  label: string
  description: string
  icon?: ReactNode
  onClick: () => void
}) => (
  <SettingCell label={label} description={description} icon={icon} onClick={onClick} />
)

/* ---------------- 开关 ---------------- */

/**
 * 开关：不用 hover 承担反馈（移动端没有悬停态），点击反馈交给全局水波纹；
 * 用 role="switch" 提供无障碍状态。
 */
export const ToggleSwitch = ({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className={clsx(styles.toggle, checked && styles.toggleOn)}
    onClick={() => onChange(!checked)}
  >
    <span className={styles.toggleKnob} />
  </button>
)

/* ---------------- 字节 ---------------- */

/** 附件占用：约 X MB / KB；0 显示 0 MB */
export const formatBytes = (bytes: number): string => {
  if (bytes <= 0) {
    return '0 MB'
  }
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) {
    return `${mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/* ---------------- 主题 / 语言 / 音色 / 位置 ---------------- */

const themeOptions: {
  value: ThemePreference
  label: string
  icon: ReactNode
}[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconSun20 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconMoon20 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconMonitor20 />,
  },
]

/** 浅色 / 深色 / 跟随系统：同组内的分段选择 */
export const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.groupBlock}>
      <div className={styles.blockLabel}>{label}</div>
      <div role="radiogroup" aria-label={label} className={styles.segmented}>
        {themeOptions.map((option) => {
          const selected = themePreference === option.value
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              className={clsx(styles.segment, selected && styles.segmentSelected)}
              onClick={() => setThemePreference(option.value)}
            >
              <span className={styles.segmentIcon}>{option.icon}</span>
              <span className={styles.segmentLabel}>{t(option.label)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      icon={<IconGlobe20 />}
      label={t('settingsLocalePreference')}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

export const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      icon={<IconMic20 />}
      label={t('settingsTtsVoice')}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

export const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      icon={<IconMapPin20 />}
      label={t('settingsLocation')}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

/* ---------------- 字号预览块 ---------------- */

/** 字号行：标题 + 当前值 + 滑杆 + 预览（放在外观分组卡片里） */
export const FontSizeSetting = () => {
  const t = useTranslate()
  const fontSize = useSettings((state) => state.fontSize)
  return (
    <div className={styles.groupBlock}>
      <div className={styles.fontHeader}>
        <span className={styles.blockLabel}>
          <span className={styles.rowIcon}>
            <IconTextSize20 />
          </span>
          {t('stAppearanceFontSize')}
        </span>
        <span className={styles.fontValue}>
          {t('stAppearanceFontSizeValue', { size: fontSize })}
        </span>
      </div>
      <input
        className={styles.fontSlider}
        type="range"
        min={14}
        max={24}
        step={1}
        value={fontSize}
        aria-label={t('stAppearanceFontSize')}
        onChange={(event) => setFontSize(Number(event.currentTarget.value))}
      />
      <div
        className={styles.fontPreview}
        style={{ fontSize: `${fontSize}px`, lineHeight: 1.6 }}
        aria-live="polite"
      >
        {t('stAppearanceFontPreview')}
      </div>
    </div>
  )
}

/* ---------------- 动效偏好：跟随系统「减少动画」 ---------------- */

/**
 * 尊重 prefers-reduced-motion：系统开了减少动画时给根节点加标记，
 * 由 CSS 关闭过渡（水波纹反馈仍由 app/ripple.ts 处理）。
 */
export const useReducedMotionFlag = () => {
  const lowMotion = useSettings((state) => state.lowMotion)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => {
      document.documentElement.classList.toggle('ds-reduced-motion', lowMotion || query.matches)
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [lowMotion])
}

/** 设置页内部转场前判断是否应该直接切换 */
export const prefersReducedMotion = (): boolean =>
  document.documentElement.classList.contains('ds-reduced-motion') ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 分组卡片下方的说明文字 */
export const PageHint = ({ children }: { children: ReactNode }) => (
  <p className={styles.pageHint}>{children}</p>
)
