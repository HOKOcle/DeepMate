/**
 * 导出包的分卷校验和（规格 §12.1「每次写入前先算校验」）。
 *
 * 分卷是独立 ZIP：ZIP 自身已有逐条目 CRC32，上游 zipReader 读取时会逐条校验；
 * 这里额外在 manifest 里记录「本卷全部载荷字节（不含 manifest 自身）的 CRC32」，
 * 导入时先按卷序算出同样的值再比对，缺卷、换卷、字节损坏都会在合并前被拒绝。
 *
 * 采用 CRC32 而不是 WebCrypto SHA-256：SHA-256 没有增量 API，1.5GB 的卷无法流式摘要；
 * CRC32 可以边读边算，且与 ZIP 本身的校验口径一致，不需要新增依赖。
 */

const TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

/** 增量 CRC32，可跨多个分块累计（按顺序 update 即可）。 */
export class Crc32 {
  private state = 0xffffffff

  update(bytes: Uint8Array): void {
    let crc = this.state
    for (const byte of bytes) {
      crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
    }
    this.state = crc
  }

  get value(): number {
    return (this.state ^ 0xffffffff) >>> 0
  }

  /** 8 位十六进制，写进 manifest 便于肉眼比对。 */
  get hex(): string {
    return this.value.toString(16).padStart(8, '0')
  }
}

/** 8 位十六进制 CRC32；导入时与 manifest 里的值比较。 */
export const crc32Hex = (value: number): string => (value >>> 0).toString(16).padStart(8, '0')

/** 流式摘要：只保留一块，不把整卷读进内存。 */
export const streamCrc32 = async (
  stream: AsyncIterable<Uint8Array>
): Promise<{ crc32: string; size: number }> => {
  const checksum = new Crc32()
  let size = 0
  for await (const chunk of stream) {
    checksum.update(chunk)
    size += chunk.length
  }
  return { crc32: checksum.hex, size }
}
