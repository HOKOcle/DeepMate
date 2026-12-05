import { getRegionName, provinces, type UserLocation } from '../location.js'
import type { Locale } from '../settings.js'
import { formatDate } from '../../utils/format.js'
import { translate } from '../../i18n/index.js'

const locationName = (location: UserLocation | null, locale: Locale): string => {
  if (!location) {
    return ''
  }
  if (location.region === 'CN' && locale === 'zh-CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    return city?.name ?? province?.name ?? getRegionName('CN', locale)
  }
  return getRegionName(location.region, locale)
}

/**
 * 模型约定的五项信息：<date>,<weekday>,<location>,<platform>,<language>。
 *
 * 这一行是逐轮变化的字段，只能放在 `latest_reminder`（最后一条用户消息之前），
 * 不能进 system 的稳定前缀，否则 context cache 全灭（规格 §7）。
 *
 * 实测约束（线上验证）：
 * - date 必须是纯 YYYY-MM-DD，带时分会被拒；
 * - weekday 必须与日期、与 language 对应（中文语言用「星期六」）；
 * - location 可为空；
 * - language 用本语言自称（中文界面就是「中文」）；
 * - **只能五项，追加第六项会被拒**。心情/情绪等内容改放 system 末尾（见 context/build.ts）。
 */
export const createLatestReminder = (
  { locale, location }: { locale: Locale; location: UserLocation | null },
  now = new Date()
): string => {
  return [
    formatDate(now),
    new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now),
    locationName(location, locale),
    'Web',
    translate('latestReminderLanguage'),
  ].join(',')
}
