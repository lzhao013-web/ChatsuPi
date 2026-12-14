import type { RandomSource } from '../contracts/random-sources'

/** 叶子按原顺序保存权重，父节点保存区间总和。每抽一项只需沿树更新一条路径。 */
export class WeightedPool {
  private readonly first: number
  private readonly sums: Uint32Array
  private readonly available: number

  constructor(private readonly source: RandomSource) {
    const entries = source.entries
    this.first = 2 ** Math.ceil(Math.log2(entries.length))
    this.sums = new Uint32Array(this.first * 2)
    let available = 0
    for (let i = 0; i < entries.length; i++) {
      this.sums[this.first + i] = entries[i].weight
      if (entries[i].weight) available++
    }
    this.available = available
    for (let i = this.first - 1; i > 0; i--) this.sums[i] = this.sums[i * 2] + this.sums[i * 2 + 1]
  }

  draw(count: number, repeat: boolean, random: (limit: number) => number): string {
    if (!repeat && count > this.available) throw new Error(`随机源「${this.source.name}」只有 ${this.available} 个权重大于 0 的选项，无法不重复抽取 ${count} 项。请减少数量或使用 repeat。`)
    const result: string[] = [], removed: number[] = []
    try {
      for (let i = 0; i < count; i++) {
        let ticket = random(this.sums[1]), node = 1
        while (node < this.first) {
          node *= 2
          if (ticket >= this.sums[node]) { ticket -= this.sums[node]; node++ }
        }
        const entry = this.source.entries[node - this.first]
        result.push(entry.text)
        if (!repeat && i + 1 < count) {
          removed.push(node)
          this.adjust(node, -entry.weight)
        }
      }
      return result.join('、')
    } finally {
      for (const node of removed) this.adjust(node, this.source.entries[node - this.first].weight)
    }
  }

  private adjust(node: number, delta: number) {
    for (; node > 0; node = Math.floor(node / 2)) this.sums[node] += delta
  }
}
