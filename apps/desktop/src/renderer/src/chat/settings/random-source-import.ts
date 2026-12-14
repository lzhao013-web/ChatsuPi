import { maxRandomWeight, randomSourceSchema, type RandomSource } from '@chatsupi/core/random-sources'

export function randomSourceIssue(path: PropertyKey[], message: string): string {
  if (typeof path[1] !== 'number') return message
  const field = path[2]
  const reason = field === 'weight' ? `权重须为 0 至 ${maxRandomWeight} 的整数` : field === 'text' ? '请填写不超过 4096 个字符的单行文本' : '请使用文本或包含 text、weight 的对象'
  return `第 ${path[1] + 1} 项：${reason}`
}

export function parseRandomSourceFile(filename: string, bytes: ArrayBuffer): RandomSource {
  let content: string
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('请将随机源文件保存为 UTF-8 编码后再导入。') }
  let entries: unknown[]
  if (filename.toLowerCase().endsWith('.json')) {
    let data: unknown
    try { data = JSON.parse(content) }
    catch { throw new Error('随机源文件不是有效的 JSON。') }
    if (!Array.isArray(data)) throw new Error('JSON 须为选项数组，例如 ["晴天", {"text":"小雨","weight":2}]。')
    entries = data.map(item => typeof item === 'string' ? { text: item } : item)
  } else {
    entries = content.split(/\r\n?|\n/u).flatMap((line, i) => {
      if (!line.trim()) return []
      const [text, weight, ...extra] = line.split('\t')
      if (extra.length || (weight !== undefined && !/^\d+$/u.test(weight.trim()))) throw new Error(`第 ${i + 1} 行格式有误，请填写选项，或用制表符隔开选项与整数权重。`)
      return [{ text, weight: weight === undefined ? 1 : Number(weight) }]
    })
  }
  const name = filename.replace(/\.[^.]+$/u, '')
  const result = randomSourceSchema.safeParse({ id: crypto.randomUUID(), name, entries })
  if (!result.success) {
    const { path, message } = result.error.issues[0]
    throw new Error(randomSourceIssue(path, message))
  }
  return result.data
}
