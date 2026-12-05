/** 陪伴层文案：按域拆分，避免多人同时改 zh.ts / en.ts（规格 §11.0 风格统一）。 */
import { archiveEn, archiveZh } from './archive.js'
import { chatEn, chatZh } from './chat.js'
import { memoryEn, memoryZh } from './memory.js'
import { memoryUiZh, memoryUiEn } from './memoryui.js'
import { moodEn, moodZh } from './mood.js'
import { platformEn, platformZh } from './platform.js'
import { rolesEn, rolesZh } from './roles.js'
import { settingsEn, settingsZh } from './settings.js'
import { siderEn, siderZh } from './sider.js'

export const companionZh = {
  ...memoryZh,
  ...memoryUiZh,
  ...moodZh,
  ...rolesZh,
  ...siderZh,
  ...settingsZh,
  ...chatZh,
  ...archiveZh,
  ...platformZh,
} as const

export const companionEn = {
  ...memoryEn,
  ...memoryUiEn,
  ...moodEn,
  ...rolesEn,
  ...siderEn,
  ...settingsEn,
  ...chatEn,
  ...archiveEn,
  ...platformEn,
} as const
