// 一个 Latin-1 码元对应一个原始字节，词表键和切片都能表示不完整的 UTF-8 序列。
export function kimiCounter(data: Buffer, pattern: string) {
  const ranks = new Map<string, number>()
  const pairs = new Int32Array(65536).fill(absent)
  for (const row of data.toString('utf8').trim().split(/\r?\n/)) {
    const space = row.indexOf(' ')
    if (space <= 0 || Number(row.slice(space + 1)) !== ranks.size) throw new Error('Kimi 词表格式不合法')
    const key = Buffer.from(row.slice(0, space), 'base64').toString('latin1')
    if (!key || ranks.has(key)) throw new Error('Kimi 词表包含空词元或重复词元')
    if (key.length === 2) pairs[bytePair(key, 0)] = ranks.size
    ranks.set(key, ranks.size)
  }
  for (let i = 0; i < 256; i++) if (!ranks.has(String.fromCharCode(i))) throw new Error('Kimi 词表缺少基础字节')
  const split = new RegExp(pattern, 'gu')
  const scratch = new MergeTable(128)
  return (text: string) => {
    let count = 0
    for (const [part] of text.matchAll(split)) {
      const bytes = Buffer.from(part).toString('latin1')
      if (ranks.has(bytes)) { count++; continue }
      const table = bytes.length <= 128 ? scratch : new MergeTable(bytes.length)
      count += table.count(bytes, ranks, pairs)
    }
    return count
  }
}

const absent = 0x7fffffff
const bytePair = (bytes: string, i: number) => (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1)

// 叶子是相邻两段的合并候选，父节点保留最低排名的位置。同排名总选左边。
// 合并后只有两侧邻接关系改变，不重新扫描整个片段，也不生成词元数组。
class MergeTable {
  private readonly next: Int32Array
  private readonly previous: Int32Array
  private readonly rank: Int32Array
  private readonly winner: Int32Array

  constructor(size: number) {
    this.next = new Int32Array(size + 1)
    this.previous = new Int32Array(size + 1)
    this.rank = new Int32Array(size + 1)
    this.winner = new Int32Array(4 * size)
  }

  count(bytes: string, ranks: Map<string, number>, pairs: Int32Array) {
    const { next, previous, rank, winner } = this
    const size = bytes.length
    let base = 1
    while (base < size) base *= 2
    rank[size] = absent
    winner.fill(size, base + size, 2 * base)
    const choose = (i: number) => {
      const left = winner[i * 2], right = winner[i * 2 + 1]
      winner[i] = rank[left] <= rank[right] ? left : right
    }
    const update = (i: number, value: number) => {
      rank[i] = value
      for (let parent = (base + i) >> 1; parent > 0; parent >>= 1) choose(parent)
    }
    const pair = (i: number) => next[i] === size ? absent : ranks.get(bytes.slice(i, next[next[i]])) ?? absent
    for (let i = size - 1; i >= 0; i--) {
      next[i] = i + 1
      previous[i] = i - 1
      rank[i] = i + 1 === size ? absent : pairs[bytePair(bytes, i)]
      winner[base + i] = i
    }
    for (let i = base - 1; i > 0; i--) choose(i)
    let count = size
    while (rank[winner[1]] !== absent) {
      const i = winner[1], removed = next[i], before = previous[i]
      next[i] = next[removed]
      previous[next[i]] = i
      update(removed, absent)
      update(i, pair(i))
      if (before >= 0) update(before, pair(before))
      count--
    }
    return count
  }
}
