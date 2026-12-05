/**
 * 聊天数据的持久化入口。
 *
 * 上游这里用 IndexedDB；本工程按规格 §4 改为本地文件（OPFS），
 * 具体实现见 `../storage/chatFs.js`，导出接口保持不变，store 与导入导出逻辑无需感知存储形态。
 */
export {
  addStagingSessions,
  clearStaging,
  commitStaging,
  deleteSession,
  dropStagedFiles,
  loadFile,
  loadSession,
  loadSessionSummaries,
  renameSession,
  reportStorageError,
  resetAttachmentCache,
  saveFiles,
  saveSession,
  saveStagingFiles,
  updateStagingFileTypes,
  type StoredFile,
} from '../storage/chatFs.js'
