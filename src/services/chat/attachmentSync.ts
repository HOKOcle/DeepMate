/**
 * 附件落盘完成的「版本号」。
 *
 * 发送瞬间消息里引用的是内存里的暂存 Blob（还没写完 OPFS），界面先用它生成 blob URL；
 * 落盘成功后这里 +1，useFileView 会重新从存储读一遍并换用「从存储数据生成的新 URL」，
 * 旧 URL 在新 URL 生效之后才 revoke（避免刚发完图片显示「已损坏/文件卡」、重启后才正常）。
 */
import { create } from 'zustand'

export const useAttachmentEpoch = create<{ epoch: number }>(() => ({ epoch: 0 }))

export const notifyAttachmentsSaved = (): void => {
  useAttachmentEpoch.setState((state) => ({ epoch: state.epoch + 1 }))
}
