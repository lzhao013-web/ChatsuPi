import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadBuiltinCounter, type BuiltinEncoding, type CountText } from '@chatsupi/core/context-token-count'
import { loadFamilyCounter, tokenizerAsset, type Family } from './tokenizer-assets'

export type TokenJob = { encoding: BuiltinEncoding; texts: string[] } | { family: Family; texts: string[]; data?: Uint8Array } | { clear: true }
export type TokenExecutor = (job: TokenJob) => Promise<number[]>
export type TokenRequest = { id: number; job: TokenJob }
export type TokenReply = { id: number; counts: number[] } | { id: number; error: string }

// 只在工作线程内装载词表。文本计数缓存比词表小，命中时不必重新装载已淘汰的词表。
export function createTokenEngine(directory: string): TokenExecutor {
  const builtins = new Map<BuiltinEncoding, CountText>()
  const families = new Map<Family, CountText>()
  return async job => {
    if ('clear' in job) { families.clear(); return [] }
    if ('encoding' in job) {
      const count = builtins.get(job.encoding) ?? await loadBuiltinCounter(job.encoding)
      builtins.set(job.encoding, count)
      return job.texts.map(count)
    }
    const { family, data } = job
    let count = families.get(family)
    if (data || !count) {
      const asset = tokenizerAsset(family)
      const bytes = data ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : await readFile(join(directory, asset.cacheName))
      if (bytes.length !== asset.bytes) throw new Error('分词词表大小不符')
      count = await loadFamilyCounter(family, bytes)
      if (!(count('词元 Token 123 ✨') > 0)) throw new Error('分词词表不可用')
    }
    families.delete(family)
    families.set(family, count)
    if (families.size > 2) families.delete(families.keys().next().value!)
    return job.texts.map(count)
  }
}
