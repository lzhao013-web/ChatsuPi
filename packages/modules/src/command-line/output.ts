import { OUTPUT_BYTES } from '../text-window'

// 两个输出流平分预算，每个流独立保留开头和结尾。即使单行很长也持续排空管道。
const half = OUTPUT_BYTES / 4
export class CommandOutput {
  private head = Buffer.allocUnsafe(half)
  private tail = Buffer.allocUnsafe(half)
  private total = 0
  private cursor = 0

  append = (chunk: Buffer) => {
    const headBytes = Math.min(chunk.length, Math.max(0, half - this.total))
    if (headBytes) chunk.copy(this.head, this.total, 0, headBytes)
    this.total += chunk.length
    const rest = chunk.subarray(headBytes)
    if (rest.length >= half) {
      rest.copy(this.tail, 0, rest.length - half)
      this.cursor = 0
    } else if (rest.length) {
      const first = Math.min(rest.length, half - this.cursor)
      rest.copy(this.tail, this.cursor, 0, first)
      rest.copy(this.tail, 0, first)
      this.cursor = (this.cursor + rest.length) % half
    }
  }

  text(): string {
    const head = this.head.subarray(0, Math.min(this.total, half))
    if (this.total <= half * 2) return Buffer.concat([head, this.tail.subarray(0, Math.max(0, this.total - half))]).toString('utf8')
    const tail = Buffer.concat([this.tail.subarray(this.cursor), this.tail.subarray(0, this.cursor)])
    // 流式解码不输出开头片段末尾不完整的字符。结尾片段跳过被截断的 UTF-8 续字节。
    const start = new TextDecoder('utf-8', { ignoreBOM: true }).decode(head, { stream: true })
    const first = tail.findIndex(byte => (byte & 0xc0) !== 0x80)
    const end = tail.subarray(first < 0 ? tail.length : first)
    return `${start}\n… 中间输出已省略（共 ${this.total} 字节）…\n${end.toString('utf8')}`
  }
}
