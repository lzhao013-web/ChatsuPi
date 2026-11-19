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

export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof thinkingLevels)[number]
export const thinkingLevelSchema = z.enum(thinkingLevels)
export const sessionThinkingLevelSchema = z.enum(['auto', ...thinkingLevels])
export type SessionThinkingLevel = z.infer<typeof sessionThinkingLevelSchema>
export const anthropicThinkingControls = ['none', 'anthropic-adaptive', 'anthropic-budget'] as const
export const compatibleThinkingControls = [
  'none', 'openai', 'chat-template', 'qwen', 'qwen-effort', 'deepseek', 'deepseek-effort', 'zai', 'zai-effort', 'openrouter',
] as const
export const thinkingControls = [
  'none', 'openai', 'chat-template', 'qwen', 'qwen-effort', 'deepseek', 'deepseek-effort', 'zai', 'zai-effort', 'openrouter',
  'anthropic-adaptive', 'anthropic-budget',
] as const
export type ThinkingControl = (typeof thinkingControls)[number]
export const thinkingControlSchema = z.enum(thinkingControls)

export const modelCapabilitiesSchema = z.object({
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  temperatureMin: z.number().optional(),
  temperatureMax: z.number().optional(),
  thinkingControl: thinkingControlSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.temperatureMin !== undefined && value.temperatureMax !== undefined && value.temperatureMin > value.temperatureMax) {
    context.addIssue({ code: 'custom', path: ['temperatureMax'], message: 'Temperature 上限不能小于下限' })
  }
})
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>
export type ContextWindowInfo =
  | { contextWindow: number; source: 'manual' | 'pi-endpoint' | 'pi-model-id' }
  | { contextWindow: null; source: 'unknown' | 'ambiguous' }
export interface ThinkingCapabilityInfo {
  supported: boolean
  mode: 'none' | 'toggle' | 'levels'
  levels: ThinkingLevel[]
  protocol: ThinkingControl | 'auto-openai'
  source: 'manual' | 'pi-endpoint' | 'custom'
}
export interface SessionThinkingState {
  capability: ThinkingCapabilityInfo
  modelDefault: ThinkingLevel | null
  sessionOverride: SessionThinkingLevel | null
  effective: ThinkingLevel | null
  issue: string | null
}
export const modelSettingsSchema = z.object({
  provider: providerSchema,
  maxTokens: z.number().int().positive(),
  temperature: z.number().nullable(),
  thinkingLevel: thinkingLevelSchema.optional(),
  capabilities: modelCapabilitiesSchema.optional(),
}).strict()
export interface AvailableModel { id: string; name: string }
export type ModelSettings = z.infer<typeof modelSettingsSchema>
export type ProviderSettings = z.infer<typeof providerSchema>
export const isKeyless = (provider: ProviderSettings): boolean => provider.kind === 'openai-compatible' && provider.authMode === 'none'
export function isThinkingControlForProvider(control: ThinkingControl, kind: ProviderSettings['kind']): boolean {
  return kind === 'anthropic'
    ? (anthropicThinkingControls as readonly string[]).includes(control)
    : (compatibleThinkingControls as readonly string[]).includes(control)
}
export function thinkingCapabilityForControl(control: ThinkingControl): ThinkingCapabilityInfo {
  if (control === 'none') return { supported: false, mode: 'none', levels: [], protocol: 'none', source: 'manual' }
  if (control === 'chat-template' || control === 'qwen' || control === 'deepseek' || control === 'zai') {
    return { supported: true, mode: 'toggle', levels: ['off', 'high'], protocol: control, source: 'manual' }
  }
  if (control === 'anthropic-adaptive') {
    return { supported: true, mode: 'levels', levels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], protocol: control, source: 'manual' }
  }
  if (control === 'anthropic-budget') {
    return { supported: true, mode: 'levels', levels: ['off', 'minimal', 'low', 'medium', 'high'], protocol: control, source: 'manual' }
  }
  return { supported: true, mode: 'levels', levels: [...thinkingLevels], protocol: control, source: 'manual' }
}
