/**
 * 设置 → 外观（规格 §11.6）：主题（浅 / 深 / 跟随系统）改成同组内的分段选择，
 * 字号 14–24px 带滑杆与预览；语言、朗读音色、位置沿用上游选块，一起分成三张卡片。
 */
import { useTranslate } from '../../i18n/index.js'
import { setLowMotion, useSettings } from '../../services/settings.js'
import {
  FontSizeSetting,
  LocaleSetting,
  LocationSetting,
  SettingCell,
  SettingsGroup,
  SettingsSubPage,
  ThemeSetting,
  ToggleSwitch,
  TtsVoiceSetting,
} from './SettingsShared.js'
import { IconMotion20 } from './SettingsIcons.js'

export const AppearancePage = ({ onBack }: { onBack: () => void }) => {
  const t = useTranslate()
  const lowMotion = useSettings((state) => state.lowMotion)

  return (
    <SettingsSubPage title={t('stAppearanceTitle')} onBack={onBack}>
      <SettingsGroup label={t('stGroupDisplay')}>
        <ThemeSetting />
        <FontSizeSetting />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupLanguage')}>
        <LocaleSetting />
        <TtsVoiceSetting />
        <LocationSetting />
      </SettingsGroup>

      <SettingsGroup label={t('stGroupMotion')}>
        <SettingCell
          icon={<IconMotion20 />}
          label={t('stAppearanceLowMotion')}
          description={t('stAppearanceLowMotionDesc')}
          action={
            <ToggleSwitch
              checked={lowMotion}
              label={t('stAppearanceLowMotion')}
              onChange={setLowMotion}
            />
          }
        />
      </SettingsGroup>
    </SettingsSubPage>
  )
}
