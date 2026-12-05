/**
 * 旧入口兼容：设置已从弹窗改为整页（规格 §11.6），实现见 `SettingsPage.tsx`。
 * App 只渲染 `<SettingsPage />`；这个导出仅为尚未更新的引用保留，行为完全一致。
 */
export { SettingsPage as SettingsDialog } from './SettingsPage.js'
