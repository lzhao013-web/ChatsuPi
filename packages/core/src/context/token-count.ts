import { countTokens as countModern } from 'gpt-tokenizer/encoding/o200k_base'
import { countTokens as countClassic } from 'gpt-tokenizer/encoding/cl100k_base'
import { countTokens as countHarmony } from 'gpt-tokenizer/encoding/o200k_harmony'
import { modelToEncodingMap } from 'gpt-tokenizer/mapping'
import type { GlobalConnection } from '../contracts/configuration'

export type CountText = (text: string) => number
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
  countText: CountText
  serviceTokens?: number
}
export type SelectTokenCounter = (input: TokenInput, scope: TokenCounterScope) => TokenCountSelection

// 多次打开同一会话时复用未变的消息。大段资料不在缓存中保留。
export function memoizeTextCount(count: CountText): CountText {
  const recent = new Map<string, number>()
  return (text) => {
    if (!text) return 0
    if (text.length > 16_384) return count(text)
    const hit = recent.get(text)
    if (hit !== undefined) { recent.delete(text); recent.set(text, hit); return hit }
    const tokens = count(text)
    recent.set(text, tokens)
    if (recent.size > 256) recent.delete(recent.keys().next().value!)
    return tokens
  }
}

const literal = { disallowedSpecial: new Set<string>() }
export const countDefault = memoizeTextCount((text) => countModern(text, literal))
const classic = memoizeTextCount((text) => countClassic(text, literal))
const harmony = memoizeTextCount((text) => countHarmony(text, literal))
const encodings: Readonly<Record<string, string | undefined>> = modelToEncodingMap
export function builtinTextCounter(modelId: string): CountText {
  const id = modelId.toLowerCase().split('/').at(-1) ?? ''
  const name = id.startsWith('ft:') ? id.split(':')[1] : id.split(':')[0]
  const encoding = Object.hasOwn(encodings, name) ? encodings[name] : undefined
  return encoding === 'cl100k_base' ? classic : encoding === 'o200k_harmony' ? harmony : countDefault
}
