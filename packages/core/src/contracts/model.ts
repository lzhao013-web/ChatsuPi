import { z } from 'zod'

const endpoint = z.url().max(2048).pipe(z.string().refine((value) => {
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}, '接口须为 HTTP(S) 地址，不能包含凭据、查询参数或片段'))

export const providerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('anthropic'), modelId: z.string().trim().min(1).max(200) }).strict(),
  z.object({
    kind: z.literal('openai-compatible'), baseUrl: endpoint,
    modelId: z.string().trim().min(1).max(200),
    // 缺省保留阶段 0 已保存配置的安全语义，只有显式 true 才允许远程 HTTP。
    allowInsecureHttp: z.boolean().optional(),
    authMode: z.enum(['api-key', 'none']).optional(),
  }).strict(),
]).superRefine((provider, context) => {
  if (provider.kind !== 'openai-compatible') return
  const parsed = endpoint.safeParse(provider.baseUrl)
  if (!parsed.success) return
  const url = new URL(parsed.data)
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !provider.allowInsecureHttp) {
    context.addIssue({ code: 'custom', path: ['baseUrl'], message: '远程 HTTP 未加密，须明确允许后才能保存' })
  }
})

export const modelCapabilitiesSchema = z.object({
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  temperatureMin: z.number().optional(),
  temperatureMax: z.number().optional(),
}).strict().superRefine((value, context) => {
  if (value.temperatureMin !== undefined && value.temperatureMax !== undefined && value.temperatureMin > value.temperatureMax) {
    context.addIssue({ code: 'custom', path: ['temperatureMax'], message: 'Temperature 上限不能小于下限' })
  }
})
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>
export type ContextWindowInfo =
  | { contextWindow: number; source: 'manual' | 'pi-endpoint' | 'pi-model-id' }
  | { contextWindow: null; source: 'unknown' | 'ambiguous' }
export const modelSettingsSchema = z.object({
  provider: providerSchema,
  maxTokens: z.number().int().positive(),
  temperature: z.number().nullable(),
  capabilities: modelCapabilitiesSchema.optional(),
}).strict()
export interface AvailableModel { id: string; name: string }
export type ModelSettings = z.infer<typeof modelSettingsSchema>
export type ProviderSettings = z.infer<typeof providerSchema>
export const isKeyless = (provider: ProviderSettings): boolean => provider.kind === 'openai-compatible' && provider.authMode === 'none'
