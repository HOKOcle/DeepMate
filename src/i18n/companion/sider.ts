/**
 * 侧边栏文案（本轮 v2 细节新增/覆盖键）。
 *
 * 说明：`companion/index.ts` 中本文件的展开顺序在 roles.ts 之后，因此同名键会覆盖
 * roles.ts 里的旧文案（例如搜索框 placeholder 改成「搜索会话」），不需要改 roles.ts。
 */
export const siderZh = {
  siderSearchPlaceholder: '搜索会话',
  siderSearchClear: '清空搜索',
} as const

export const siderEn = {
  siderSearchPlaceholder: 'Search conversations',
  siderSearchClear: 'Clear search',
} as const
