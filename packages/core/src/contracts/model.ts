import { z } from 'zod'

export const compatibleEndpointSchema = z.url().max(2048).pipe(z.string().refine((value) => {
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}, '接口须为 HTTP(S) 地址，不能包含凭据、查询参数或片段'))

export const googleGeminiEndpoint = 'https://generativelanguage.googleapis.com/v1beta'
export const googleVertexEndpoint = 'https://aiplatform.googleapis.com'
export const vertexConnectionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('express') }).strict(),
  z.object({ mode: z.literal('adc'),
    project: z.string().trim().regex(/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{1,20})$/, '请填写 Google Cloud 项目 ID 或数字项目编号'),
    location: z.string().trim().regex(/^(?:global|us|eu|[a-z]+-[a-z]+[0-9]{1,2})$/, '请填写 global、us、eu 或 Google Cloud 区域，例如 us-central1'),
  }).strict(),
])

export function vertexEndpoint(vertex: z.infer<typeof vertexConnectionSchema>): string {
  if (vertex.mode === 'express') return googleVertexEndpoint
  const { location } = vertex
  const origin = location === 'global' ? googleVertexEndpoint
    : location === 'us' || location === 'eu' ? `https://aiplatform.${location}.rep.googleapis.com`
      : `https://${location}-aiplatform.googleapis.com`
  return `${origin}/v1/projects/${vertex.project}/locations/${vertex.location}`
}
export const googleGeminiModelId = z.string().trim().max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Gemini 模型 ID 请填写不含 models/ 前缀的短名称')

export function requiresHttpConsent(baseUrl: string): boolean {
  const url = URL.parse(baseUrl)
  return url?.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

export const providerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('anthropic'), modelId: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('opencode-go'), modelId: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('chatgpt-subscription'), modelId: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('google-gemini'), modelId: googleGeminiModelId }).strict(),
  z.object({ kind: z.literal('google-vertex'), modelId: googleGeminiModelId, vertex: vertexConnectionSchema }).strict(),
  z.object({
    kind: z.literal('openai-compatible'), baseUrl: compatibleEndpointSchema,
    modelId: z.string().trim().min(1).max(200),
    // 只有显式允许才接受远程 HTTP，旧配置缺省等同关闭。
    allowInsecureHttp: z.boolean().optional(),
    authMode: z.enum(['api-key', 'none']).optional(),
  }).strict(),
]).superRefine((provider, context) => {
  if (provider.kind !== 'openai-compatible') return
  const parsed = compatibleEndpointSchema.safeParse(provider.baseUrl)
  if (!parsed.success) return
  if (requiresHttpConsent(parsed.data) && !provider.allowInsecureHttp) {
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

const templateField = z.string().trim().min(1, '请填写模板字段名').max(80)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '模板字段名只能使用英文字母、数字和下划线，且不能以数字开头')
  .refine((name) => !['__proto__', 'constructor', 'prototype'].includes(name), '此字段名不能用作模板参数')
const templateValue = z.union([z.boolean(), z.string().max(256), z.number(), z.null()])
export type TemplateValue = z.infer<typeof templateValue>
export const chatTemplateThinkingSchema = z.object({
  field: templateField,
  on: templateValue.optional(),
  off: templateValue.optional(),
  fixed: z.array(z.object({ field: templateField, value: templateValue }).strict()).max(12),
}).strict().superRefine((value, ctx) => {
  if (value.on === undefined && value.off === undefined) ctx.addIssue({ code: 'custom', path: ['on'], message: '开启或关闭至少需要发送一个值' })
  const names = new Set([value.field])
  value.fixed.forEach(({ field }, index) => {
    if (names.has(field)) ctx.addIssue({ code: 'custom', path: ['fixed', index, 'field'], message: '模板字段名不能重复' })
    names.add(field)
  })
})
export type ChatTemplateThinking = z.infer<typeof chatTemplateThinkingSchema>
export const presetChatTemplateThinking: ChatTemplateThinking = {
  field: 'enable_thinking', on: true, off: false, fixed: [{ field: 'preserve_thinking', value: true }],
}
export function chatTemplateThinkingParams(template: ChatTemplateThinking, enabled: boolean): Record<string, TemplateValue> {
  const value = enabled ? template.on : template.off
  return Object.fromEntries([
    ...(value === undefined ? [] : [[template.field, value] as const]),
    ...template.fixed.map(({ field, value }) => [field, value] as const),
  ])
}

export const modelCapabilitiesSchema = z.object({
  imageInput: z.boolean().optional().describe('是否支持图片输入。省略时使用已识别的模型能力。仅在确认接口支持图片时设为 true。'),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  temperatureMin: z.number().optional(),
  temperatureMax: z.number().optional(),
  thinkingControl: thinkingControlSchema.optional(),
  chatTemplateThinking: chatTemplateThinkingSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.temperatureMin !== undefined && value.temperatureMax !== undefined && value.temperatureMin > value.temperatureMax) {
    context.addIssue({ code: 'custom', path: ['temperatureMax'], message: 'Temperature 上限不能小于下限' })
  }
})
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>
export type ContextWindowInfo =
  | { contextWindow: number; source: 'manual' | 'pi-endpoint' | 'pi-model-id' | 'opencode-go' }
  | { contextWindow: null; source: 'unknown' | 'ambiguous' }
export interface ThinkingCapabilityInfo {
  supported: boolean
  mode: 'none' | 'toggle' | 'levels'
  levels: ThinkingLevel[]
  protocol: ThinkingControl | 'auto-openai' | 'google-gemini'
  source: 'manual' | 'pi-endpoint' | 'opencode-go' | 'custom'
}
export interface SessionThinkingState {
  capability: ThinkingCapabilityInfo
  modelDefault: ThinkingLevel | null
  sessionOverride: SessionThinkingLevel | null
  effective: ThinkingLevel | null
  issue: string | null
}
export const outputTokenLimitSchema = z.number().int().positive()
export const modelSettingsSchema = z.object({
  provider: providerSchema,
  maxTokens: outputTokenLimitSchema.nullable(),
  temperature: z.number().nullable(),
  requestMode: z.enum(['streaming', 'non-streaming']).optional(),
  thinkingLevel: thinkingLevelSchema.optional(),
  capabilities: modelCapabilitiesSchema.optional(),
}).strict()
export type ImageInputInfo =
  | { supported: boolean; source: 'remote' | 'pi-endpoint' | 'pi-model-id' | 'opencode-go' }
  | { supported: null; source: 'unknown' | 'ambiguous' }
export interface AutomaticModelCapabilities { thinking: ThinkingCapabilityInfo; imageInput: ImageInputInfo }
/** imageInput 缺省表示未声明，null 表示同一模型的声明相互冲突。 */
export interface AvailableModel { id: string; name: string; imageInput?: boolean | null }
export type ModelSettings = z.infer<typeof modelSettingsSchema>
export type ProviderSettings = z.infer<typeof providerSchema>

export const unknownModelOutputTokens = 32_768
export interface ModelOutputLimits {
  anthropic: Readonly<Partial<Record<string, number>>>
  googleGemini: Readonly<Partial<Record<string, number>>>
  opencodeGo: Readonly<Partial<Record<string, number>>>
  googleVertex: Readonly<Partial<Record<string, number>>>
  compatible: Readonly<Partial<Record<string, Readonly<Partial<Record<string, number>>>>>>
}
export function modelOutputEndpoint(baseUrl: string): string | undefined {
  const url = URL.parse(baseUrl)
  if (!url || url.username || url.password || url.search || url.hash) return undefined
  return url.href.replace(/\/+$/, '')
}
export function modelOutputLimit(limits: ModelOutputLimits, provider: ProviderSettings): number | undefined {
  let entries: Readonly<Partial<Record<string, number>>> | undefined
  if (provider.kind === 'anthropic') entries = limits.anthropic
  else if (provider.kind === 'google-gemini') entries = limits.googleGemini
  else if (provider.kind === 'opencode-go') entries = limits.opencodeGo
  else if (provider.kind === 'google-vertex') entries = limits.googleVertex
  else if (provider.kind === 'openai-compatible') {
    const endpoint = modelOutputEndpoint(provider.baseUrl)
    if (endpoint !== undefined) entries = limits.compatible[endpoint]
  }
  const id = provider.modelId.trim()
  return entries && Object.hasOwn(entries, id) ? entries[id] : undefined
}
export const isKeyless = (provider: ProviderSettings): boolean => provider.kind === 'openai-compatible' && provider.authMode === 'none'
export const usesVertexAdc = (provider: ProviderSettings): boolean => provider.kind === 'google-vertex' && provider.vertex.mode === 'adc'
export function thinkingControlsForProvider(kind: ProviderSettings['kind']): readonly ThinkingControl[] {
  if (kind === 'anthropic') return anthropicThinkingControls
  if (kind === 'google-gemini' || kind === 'google-vertex' || kind === 'chatgpt-subscription' || kind === 'opencode-go') return ['none']
  return compatibleThinkingControls
}
export function isThinkingControlForProvider(control: ThinkingControl, kind: ProviderSettings['kind']): boolean {
  return thinkingControlsForProvider(kind).includes(control)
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
