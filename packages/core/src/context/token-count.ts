import { modelToEncodingMap } from 'gpt-tokenizer/mapping'
import type { GlobalConnection } from '../contracts/configuration'

export type CountText = (text: string) => number
export type CountTexts = (texts: string[]) => number[] | Promise<number[]>
export interface TokenInput {
  messages: { text: string; images: number }[]
  toolText: string
}
export interface TokenCounterScope {
  modelId: string
  connection: GlobalConnection
  download: boolean
}
export interface TokenCountSelection {
  countTexts: CountTexts
  serviceTokens?: number
}
export type SelectTokenCounter = (input: TokenInput, scope: TokenCounterScope) => TokenCountSelection

// 每个分词器实例独立缓存实际输入的完整文本。先查完一批再写入，避免大批历史消息逐条挤掉下一条。
export function memoizeTextCounts(count: CountTexts, limit = { entries: 8192, characters: 2 * 1024 * 1024 }): CountTexts {
  const recent = new Map<string, number>()
  const pending = new Map<string, Promise<Map<string, number>>>()
  let characters = 0
  const save = (text: string, tokens: number) => {
    if (text.length > limit.characters) return
    recent.set(text, tokens)
    characters += text.length
    while (recent.size > limit.entries || characters > limit.characters) {
      const first = recent.keys().next().value!
      recent.delete(first)
      characters -= first.length
    }
  }
  return texts => {
    const values: number[] = []
    const misses = new Map<string, number[]>()
    texts.forEach((text, i) => {
      const hit = text ? recent.get(text) : 0
      if (hit !== undefined) {
        if (text) { recent.delete(text); recent.set(text, hit) }
        values[i] = hit
      } else {
        const positions = misses.get(text)
        if (positions) positions.push(i)
        else misses.set(text, [i])
      }
    })
    if (!misses.size) return values
    const batch = [...misses.keys()].filter(text => !pending.has(text))
    if (batch.length) {
      const task = Promise.resolve(count(batch)).then(counts => {
        const result = new Map<string, number>()
        batch.forEach((text, i) => { save(text, counts[i]); result.set(text, counts[i]) })
        return result
      }).finally(() => { for (const text of batch) pending.delete(text) })
      for (const text of batch) pending.set(text, task)
    }
    // 同时打开预览和工作区时共用未完成的批次，不给每条消息分配一个 Promise。
    const tasks = new Set([...misses.keys()].map(text => pending.get(text)!))
    return Promise.all(tasks).then(results => {
      for (const result of results) for (const [text, tokens] of result) {
        for (const i of misses.get(text) ?? []) values[i] = tokens
      }
      return values
    })
  }
}

const encodings: Readonly<Record<string, string | undefined>> = modelToEncodingMap
export type BuiltinEncoding = 'cl100k_base' | 'o200k_harmony' | 'o200k_base'
export function builtinEncoding(modelId: string): BuiltinEncoding {
  const id = modelId.toLowerCase().split('/').at(-1) ?? ''
  const name = id.startsWith('ft:') ? id.split(':')[1] : id.split(':')[0]
  const encoding = Object.hasOwn(encodings, name) ? encodings[name] : undefined
  return encoding === 'cl100k_base' || encoding === 'o200k_harmony' ? encoding : 'o200k_base'
}

export async function loadBuiltinCounter(encoding: BuiltinEncoding): Promise<CountText> {
  const { countTokens } = encoding === 'cl100k_base' ? await import('gpt-tokenizer/encoding/cl100k_base')
    : encoding === 'o200k_harmony' ? await import('gpt-tokenizer/encoding/o200k_harmony') : await import('gpt-tokenizer/encoding/o200k_base')
  const literal = { disallowedSpecial: new Set<string>() }
  return text => countTokens(text, literal)
}

const counters = new Map<BuiltinEncoding, CountTexts>()
export function builtinTextCounter(modelId: string): CountTexts {
  const encoding = builtinEncoding(modelId)
  let count = counters.get(encoding)
  if (!count) {
    count = memoizeTextCounts(async texts => texts.map(await loadBuiltinCounter(encoding)))
    counters.set(encoding, count)
  }
  return count
}
