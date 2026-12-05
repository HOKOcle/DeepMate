/** 导入导出与附件 文案（键名以 $n 开头）。中英各一份，缺英文时自动回落中文。 */

export const archiveZh = {
  $archiveOriginalCompressed: '这张原图已清理，留下的是压缩版',
  $archiveMissingVolumes: '导出包分卷不完整，请把全部卷文件一起选中再导入',
  $archiveVolumeInvalid: '分卷内容校验不通过，导入已终止，未写入任何数据',
  $archiveNoData: '本地没有可导出的会话数据',
  $archiveTooLarge: '单个附件超过 1.5GB，无法打包导出',
  $archiveNoApiKey: '请先在设置的 API 页面填写 API Key',
  $archivePoolEmpty: '这个导入包里没有可提炼的用户消息',
  $archiveExtractFailed: '提炼失败：{message}',
  $archiveKeepOriginal: '已保留原图',
  $archiveUnrecognizedPackage: '无法识别该导出包，请选择 Remember2 导出的 ZIP 文件',
  $archiveExportDone: '已导出到 {path}',
} as const

export const archiveEn = {
  $archiveOriginalCompressed:
    'The original image has been cleaned up; only the compressed version remains',
  $archiveMissingVolumes:
    'This package is split into volumes. Please select all volume files together',
  $archiveVolumeInvalid:
    'Volume verification failed. The import was stopped before any data was written',
  $archiveNoData: 'There are no chats to export',
  $archiveTooLarge: 'An attachment is larger than 1.5GB and cannot be packed',
  $archiveNoApiKey: 'Enter an API Key on the API settings page first',
  $archivePoolEmpty: 'This package contains no user messages to extract',
  $archiveExtractFailed: 'Extraction failed: {message}',
  $archiveKeepOriginal: 'Original image kept',
  $archiveUnrecognizedPackage: 'Unrecognized package. Please choose a Remember2 ZIP export',
  $archiveExportDone: 'Exported to {path}',
} as const
