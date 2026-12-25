import type { Model, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go'
import { z } from 'zod'
import { thinkingLevels } from '../contracts/model'
import { modelPageReader, type ModelListOptions } from './model-list-http'

export const opencodeGo = opencodeGoProvider()
type GoModel = ReturnType<typeof opencodeGo.getModels>[number]
const builtin = new Map(opencodeGo.getModels().map((model) => [model.id, model]))
const origin = 'https://opencode.ai/inference/go'
export const goCatalogUrl = `${origin}/v1/models`
// 目录可以声明协议，但不能指定发送密钥的地址。
const protocols = {
  'chat-completions': { api: 'openai-completions', baseUrl: `${origin}/openai/v1` },
  responses: { api: 'openai-responses', baseUrl: `${origin}/openai/v1` },
  messages: { api: 'anthropic-messages', baseUrl: `${origin}/anthropic` },
  'generate-content': { api: 'google-generative-ai', baseUrl: `${origin}/google/v1beta` },
} as const
type Protocol = keyof typeof protocols
const supported = Object.keys(protocols) as Protocol[]
const price = z.number().nonnegative()
const tokenCount = z.number().int().positive()
const entrySchema = z.object({
  type: z.literal('chat'), id: z.string().min(1).max(200).refine((id) => id === id.trim()), name: z.string().trim().min(1),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }),
  limit: z.object({ context: tokenCount, output: tokenCount }),
  recommended_api: z.string().optional(),
  api: z.record(z.string(), z.object({})),
  capabilities: z.object({ temperature: z.boolean().optional(), reasoning: z.object({ supported: z.boolean(), effort: z.array(z.string()).optional() }).optional() }),
  cost: z.object({ text: z.object({
    input: z.object({ price, cache: z.object({ read: price.optional(), write: z.union([price, z.object({ '5m': price.optional(), '30m': price.optional() })]).optional() }).optional() }),
    output: z.object({ price }),
  }) }),
})
type CatalogEntry = z.infer<typeof entrySchema>
export type SaveOpenCodeGoCatalog = (entries: readonly CatalogEntry[]) => void
type ResolvedEntry = { entry: CatalogEntry; model: GoModel }
let discovered = new Map<string, ResolvedEntry>()

function toModel(entry: CatalogEntry): GoModel | undefined {
  if (!entry.modalities.input.includes('text') || !entry.modalities.output.includes('text')) return
  const known = builtin.get(entry.id)
  const available = supported.filter((key) => Object.hasOwn(entry.api, key))
  const protocol = available.find((key) => protocols[key].api === known?.api)
    ?? available.find((key) => key === entry.recommended_api) ?? available[0]
  if (!protocol) return
  const endpoint = protocols[protocol]
  if (endpoint.api === 'google-generative-ai' && !/^[\w.-]+$/.test(entry.id)) return
  const native = known?.api === endpoint.api ? known : undefined
  const { reasoning, temperature } = entry.capabilities
  const efforts = protocol === 'chat-completions' || protocol === 'responses' ? reasoning?.effort : undefined
  // 未收录的模型只开放官方明确声明且适配器能表达的档位，其余使用服务端默认。
  const thinkingLevelMap: ThinkingLevelMap = Object.fromEntries(thinkingLevels.map((level) => {
    const value = level === 'off' ? 'none' : level
    return [level, efforts?.includes(value) ? value : null]
  }))
  const { input, output } = entry.cost.text
  const write = input.cache?.write
  const model: Model<GoModel['api']> = {
    ...native, ...endpoint, provider: 'opencode-go', id: entry.id, name: entry.name.slice(0, 120),
    reasoning: native?.reasoning ?? reasoning?.supported ?? false,
    input: entry.modalities.input.some((value) => /^image(?:\/.+)?$/i.test(value)) ? ['text', 'image'] : ['text'],
    contextWindow: entry.limit.context, maxTokens: entry.limit.output,
    cost: { ...native?.cost, input: input.price, output: output.price, cacheRead: input.cache?.read ?? 0,
      cacheWrite: typeof write === 'number' ? write : write?.['5m'] ?? write?.['30m'] ?? 0 },
    ...(native ? {} : { thinkingLevelMap }),
  }
  if (model.api === 'openai-completions' && !native) model.compat = { maxTokensField: 'max_tokens' }
  if (model.api === 'anthropic-messages' && temperature === false) model.compat = { ...model.compat, supportsTemperature: false }
  return model
}

function decode(rows: unknown[]): Map<string, ResolvedEntry> {
  const items = new Map<string, ResolvedEntry>()
  for (const row of rows) {
    const parsed = entrySchema.safeParse(row)
    if (!parsed.success) continue
    const model = toModel(parsed.data)
    if (model && !items.has(model.id)) items.set(model.id, { entry: parsed.data, model })
  }
  return items
}

export const opencodeGoModel = (id: string) => discovered.get(id)?.model ?? builtin.get(id)
export const opencodeGoOutputLimits = () => Object.fromEntries([
  ...[...builtin.values()].map(({ id, maxTokens }) => [id, maxTokens]),
  ...[...discovered.values()].map(({ model: { id, maxTokens } }) => [id, maxTokens]),
])

export function restoreOpenCodeGoCatalog(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  const restored = decode(raw)
  if (!restored.size) return false
  discovered = restored
  return true
}

export async function refreshOpenCodeGoCatalog(options: ModelListOptions, persist?: SaveOpenCodeGoCatalog) {
  const page = await modelPageReader(options)(new URL(goCatalogUrl), { Accept: 'application/json' }, z.object({ data: z.array(z.unknown()).max(10_000) }))
  const current = decode(page.data)
  if (!current.size) throw new Error('OpenCode Go 未返回可用的聊天模型或所需的目录信息，请稍后重试')
  // 新增列表使用本次结果。服务移出的条目仍可解析已有配置，不替换模型 ID。
  const next = new Map([...discovered, ...current])
  persist?.([...next.values()].map(({ entry }) => entry))
  discovered = next
  return [...current.values()].map(({ model: { id, name } }) => ({ id, name }))
}
