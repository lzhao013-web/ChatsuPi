import { z } from 'zod'
import { visualLookSchema, type VisualLook } from './visuals'
import { speechModeSchema, speechPresetSchema, voicePresetSchema, type SpeechMode, type SpeechPreset, type VoicePreset } from './speech'
import { parse as parseIp } from 'ipaddr.js'
import { imagePresetSchema, type ImageLibrary, type ImagePreset } from './illustration'
import { globalAppearanceSchema, imageAssetIdSchema, readingLayoutSchema, type EntityAppearance, type ReadingLayout } from './appearance'
import { modelSettingsSchema, providerSchema, sessionThinkingLevelSchema, vertexConnectionSchema, type ModelSettings, type ProviderSettings, type SessionThinkingLevel } from './model'

import { characterProfileSchema, type CharacterProfile } from './character'
import { worldBookSchema, type WorldBook } from './world-books'
import { randomSourcesSchema, type RandomSource } from './random-sources'
import { statusPanelLibrarySchema, type StatusPanelGroup } from './status-panel'

const id = z.uuid()
// 空字符串表示尚未选择模型，仅允许用于全局默认值和会话选择，不是可引用的资源 ID。
export const modelSelectionSchema = id.or(z.literal(''))
const name = z.string().trim().min(1).max(120)
const proxyUrl = z.string().trim().max(2048).refine((value) => {
  const url = URL.parse(value)
  return url !== null && /^https?:\/\/[^\\/\s?#@]+\/?$/i.test(value) && ['http:', 'https:'].includes(url.protocol)
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
}, '代理地址须为不含认证信息、路径、查询参数或片段的 HTTP(S) 地址')
export const globalConnectionSchema = z.object({
  id, name, kind: z.enum(['anthropic', 'opencode-go', 'openai-compatible', 'google-gemini', 'google-vertex', 'chatgpt-subscription']), baseUrl: z.string().optional(), vertex: vertexConnectionSchema.optional(),
  authMode: z.enum(['api-key', 'none']).optional(), allowInsecureHttp: z.boolean().optional(), proxyUrl: proxyUrl.optional(), tokenizeWithService: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.kind === 'google-vertex') !== (value.vertex !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['vertex'], message: '仅 Vertex AI 连接需要设置 Vertex AI 鉴权方式' })
    return
  }
  const parsed = providerSchema.safeParse(connectionProvider(value, 'validation-model'))
  if (!parsed.success) ctx.addIssue({ code: 'custom', message: '模型连接地址或鉴权配置不合法' })
  if (value.kind !== 'openai-compatible' && (value.baseUrl !== undefined || value.authMode !== undefined || value.allowInsecureHttp !== undefined)) ctx.addIssue({ code: 'custom', message: '官方连接不接受自定义接口字段' })
})
export type GlobalConnection = z.infer<typeof globalConnectionSchema>

/** 只从已配置的直连地址构造计数端点，不解析任意域名或通过代理发送内容。 */
export function privateTokenizerBase(connection: GlobalConnection): string | null {
  if (connection.kind !== 'openai-compatible' || !connection.baseUrl || connection.proxyUrl) return null
  const url = URL.parse(connection.baseUrl)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host !== 'localhost') {
    try {
      if (!['loopback', 'private', 'linkLocal', 'uniqueLocal'].includes(parseIp(host).range())) return null
    } catch { return null }
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') || '/'
  return url.href.replace(/\/$/, '')
}
export const globalModelProfileSchema = z.object({ id, name, connectionId: id, modelId: z.string().trim().min(1).max(200),
  maxTokens: modelSettingsSchema.shape.maxTokens, temperature: modelSettingsSchema.shape.temperature,
  requestMode: modelSettingsSchema.shape.requestMode, thinkingLevel: modelSettingsSchema.shape.thinkingLevel, capabilities: modelSettingsSchema.shape.capabilities }).strict()
export type GlobalModelProfile = z.infer<typeof globalModelProfileSchema>
export const globalUserPersonaSchema = z.object({ id, name: z.string().max(120), description: z.string() }).strict()
export type GlobalUserPersona = z.infer<typeof globalUserPersonaSchema>
// setTimeout 超过此值会溢出为约 1 毫秒，不能接受为有效时限。
const durationSchema = z.number().int().positive().max(2_147_483_647).optional()
export const runBudgetSchema = z.object({
  requests: z.number().int().positive().optional(),
  calls: z.number().int().positive().optional(),
  milliseconds: durationSchema,
  requestMilliseconds: durationSchema,
  toolMilliseconds: durationSchema,
}).strict()
export type RunBudget = z.infer<typeof runBudgetSchema>
export const operationTimeoutsSchema = z.strictObject({
  statusDesign: durationSchema, sessionTitle: durationSchema, modelList: durationSchema,
  tokenizerRequest: durationSchema, tokenizerDownload: durationSchema, drawing: durationSchema,
  speech: durationSchema, chatGptLogin: durationSchema, chatGptRefresh: durationSchema, regex: durationSchema,
})
export type OperationTimeouts = z.infer<typeof operationTimeoutsSchema>
export const chatPreferencesSchema = z.object({
  sendShortcut: z.enum(['enter', 'modifier-enter']).default('enter'),
  autoSessionTitle: z.boolean().default(true),
  notifyReplyCompleted: z.boolean().default(true),
  notifyToolApproval: z.boolean().default(true),
  downloadTokenizers: z.boolean().optional(),
  hideHomeGuide: z.boolean().optional(),
}).strict().prefault({})
export const globalConfigurationSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().positive(),
  hideExperimentalModules: z.boolean().default(true), autoApproveAllTools: z.boolean().default(false),
  chatPreferences: chatPreferencesSchema,
  defaultModelProfileId: modelSelectionSchema, defaultUserPersonaId: id.nullable(), runBudget: runBudgetSchema.optional(), operationTimeouts: operationTimeoutsSchema.optional(), appearance: globalAppearanceSchema.optional(),
  connections: z.array(globalConnectionSchema), models: z.array(globalModelProfileSchema), personas: z.array(globalUserPersonaSchema),
  webProxyUrl: proxyUrl.optional(),
  imagePresets: z.array(imagePresetSchema).optional(),
  speechPresets: z.array(speechPresetSchema).optional(), defaultSpeechPresetId: z.uuid().optional(),
  voiceLibrary: z.array(voicePresetSchema).optional(),
  worldBooks: z.array(worldBookSchema).optional(),
  randomSources: randomSourcesSchema.optional(),
  statusPanels: statusPanelLibrarySchema.optional(),
  characterProfiles: z.array(characterProfileSchema).optional(),
  modelPicker: z.array(z.object({ modelProfileId: id, folded: z.literal(true).optional() }).strict()).optional(),
}).strict().superRefine((value, ctx) => {
  for (const items of [value.connections, value.models, value.personas, value.characterProfiles ?? [], value.worldBooks ?? [], value.imagePresets ?? [], value.speechPresets ?? [], value.voiceLibrary ?? []]) if (new Set(items.map((item) => item.id)).size !== items.length) ctx.addIssue({ code: 'custom', message: '全局资源 ID 重复' })
  const modelIds = new Set(value.models.map((model) => model.id))
  if (value.defaultModelProfileId && !modelIds.has(value.defaultModelProfileId)) ctx.addIssue({ code: 'custom', message: '默认模型配置不存在' })
  if (value.defaultSpeechPresetId && !value.speechPresets?.some(p => p.id === value.defaultSpeechPresetId)) ctx.addIssue({ code: 'custom', path: ['defaultSpeechPresetId'], message: '默认语音预设不存在。' })
  for (const preset of value.imagePresets ?? []) {
    if (preset.draftModelProfileId && !modelIds.has(preset.draftModelProfileId)) ctx.addIssue({ code: 'custom', path: ['imagePresets'], message: `绘图预设「${preset.name}」引用的画面描述模型不存在，请更换模型或选择跟随会话。` })
  }
  const pickerIds = new Set<string>()
  for (const { modelProfileId } of value.modelPicker ?? []) {
    if (!modelIds.has(modelProfileId) || pickerIds.has(modelProfileId)) ctx.addIssue({ code: 'custom', path: ['modelPicker'], message: '快捷列表引用了不存在或重复的模型配置' })
    pickerIds.add(modelProfileId)
  }
  if (value.defaultUserPersonaId !== null && !value.personas.some((persona) => persona.id === value.defaultUserPersonaId)) ctx.addIssue({ code: 'custom', message: '默认用户人设不存在' })
  for (const model of value.models) if (!value.connections.some((connection) => connection.id === model.connectionId)) ctx.addIssue({ code: 'custom', message: `模型 ${model.name} 引用的连接不存在` })
})
export type GlobalConfiguration = z.infer<typeof globalConfigurationSchema>
export const replyDisplayModeSchema = z.enum(['chronological', 'compact', 'body-first'])
export type ReplyDisplayMode = z.infer<typeof replyDisplayModeSchema>
export const replyDisplayLabels: Record<ReplyDisplayMode, string> = { chronological: '按顺序显示', compact: '集中收起', 'body-first': '正文优先' }
export function resolveReplyDisplayMode(entityDefault?: ReplyDisplayMode, sessionOverride?: ReplyDisplayMode): ReplyDisplayMode {
  return sessionOverride ?? entityDefault ?? 'chronological'
}
const toolHistoryModeSchema = z.enum(['selected', 'none'])
export const sceneSpeakerModeSchema = z.enum(['round-robin', 'model'])
export const defaultAutoReplyLimit = 3
export const maxAutoReplyLimit = 20
export interface SessionSettings {
  modelProfileId: string
  userPersonaId: string | null
  workspaceDirectory: string | null
  thinkingLevels?: Record<string, SessionThinkingLevel>
  replyDisplayMode?: ReplyDisplayMode
  readingLayout?: ReadingLayout
  visualPins?: VisualLook
  sceneBackgroundId?: string
  toolHistoryMode?: z.infer<typeof toolHistoryModeSchema>
  speech?: SpeechMode
  speechDirectionModelProfileId?: string
  sceneSpeakerMode?: z.infer<typeof sceneSpeakerModeSchema>
  allowHandoff?: boolean
  autoHandoff?: boolean
  autoReplyLimit?: number
}
export function nonDisplaySettings(settings: SessionSettings) {
  return { ...settings, replyDisplayMode: undefined, readingLayout: undefined, visualPins: undefined, sceneBackgroundId: undefined }
}
export function normalizeSessionSettings(raw: SessionSettings): SessionSettings {
  const levels = raw.thinkingLevels
  return {
    modelProfileId: raw.modelProfileId,
    userPersonaId: raw.userPersonaId,
    workspaceDirectory: raw.workspaceDirectory,
    ...(raw.replyDisplayMode === undefined ? {} : { replyDisplayMode: raw.replyDisplayMode }),
    ...(raw.readingLayout === undefined ? {} : { readingLayout: raw.readingLayout }),
    ...(raw.visualPins && Object.keys(raw.visualPins).length ? { visualPins: raw.visualPins } : {}),
    ...(raw.sceneBackgroundId === undefined ? {} : { sceneBackgroundId: raw.sceneBackgroundId }),
    ...(raw.toolHistoryMode === 'none' ? { toolHistoryMode: raw.toolHistoryMode } : {}),
    ...(raw.speech === undefined ? {} : { speech: raw.speech }),
    ...(raw.speechDirectionModelProfileId === undefined ? {} : { speechDirectionModelProfileId: raw.speechDirectionModelProfileId }),
    ...(levels && Object.keys(levels).length > 0 ? { thinkingLevels: levels } : {}),
    ...(raw.sceneSpeakerMode === undefined ? {} : { sceneSpeakerMode: raw.sceneSpeakerMode }),
    ...(raw.allowHandoff === false && { allowHandoff: false }),
    ...(raw.autoHandoff === false && { autoHandoff: false }),
    ...(raw.autoReplyLimit === undefined ? {} : { autoReplyLimit: raw.autoReplyLimit }),
  }
}
export function sessionThinkingOverride(
  settings: Pick<SessionSettings, 'modelProfileId' | 'thinkingLevels'>,
  modelProfileId = settings.modelProfileId,
): SessionThinkingLevel | undefined {
  return settings.thinkingLevels?.[modelProfileId]
}
export function withSessionThinkingOverride(
  settings: SessionSettings,
  level: SessionThinkingLevel | undefined,
  modelProfileId = settings.modelProfileId,
): SessionSettings {
  const levels: Record<string, SessionThinkingLevel> = { ...settings.thinkingLevels }
  if (level === undefined) delete levels[modelProfileId]
  else levels[modelProfileId] = level
  return normalizeSessionSettings({ ...settings, thinkingLevels: levels })
}
export const portableSessionSettingsSchema = z.strictObject({
  replyDisplayMode: replyDisplayModeSchema.optional(),
  readingLayout: readingLayoutSchema.optional(),
  toolHistoryMode: toolHistoryModeSchema.optional(),
  sceneSpeakerMode: sceneSpeakerModeSchema.optional(),
  allowHandoff: z.boolean().optional(),
  autoHandoff: z.boolean().optional(),
  autoReplyLimit: z.number().int().min(1).max(maxAutoReplyLimit).optional(),
})
export const sessionSettingsSchema = portableSessionSettingsSchema.extend({
  modelProfileId: modelSelectionSchema, userPersonaId: id.nullable(),
  workspaceDirectory: z.string().trim().max(4096).nullable().transform((value) => value || null),
  visualPins: visualLookSchema.optional(),
  sceneBackgroundId: imageAssetIdSchema.optional(),
  speech: speechModeSchema.optional(),
  speechDirectionModelProfileId: id.optional(),
  thinkingLevels: z.record(id, sessionThinkingLevelSchema).optional(),
}).transform(normalizeSessionSettings)
export interface ModuleSessionScope {
  dice?: import('./dice').DiceView
  randomSources?: RandomSource[]
  messageImages?: readonly import('./conversation').MessageImage[]
  /** 本会话已保存的插画。未列出的插画仅供按已知资源 ID 引用。 */
  sessionIllustrations?: readonly (import('./conversation').MessageImage & { name: string; unlisted?: boolean })[]
  /** 仅供按已知 ID 核对跨实体绘图来源，不向模型列出目录。 */
  otherEntityImages?: () => readonly { id: string; name: string; entityId: string; entityName: string }[]
  webProxyUrl?: string
  content?: import('./entity-content').EntityContentReader
  tableMemberId?: string
  tableValue?: (instanceId: string, viewId: string) => import('./entity-content').ContentResult
  publicField?: (instanceId: string, key: string) => import('./processing').FieldValue | undefined
  statusCurrent?: ReadonlyMap<string, import('./status-panel').StatusValues>
  statusUpdate?: readonly import('./status-panel').PanelTarget[]
  modelProfileId?: string; characterProfiles?: CharacterProfile[]; imageLibrary?: ImageLibrary; imagePresets?: ImagePreset[]; entityAppearance?: EntityAppearance
  speechPresets?: SpeechPreset[]; defaultSpeechPresetId?: string; voiceLibrary?: VoicePreset[]
  memoryText?: ReadonlyMap<string, string>; statusText?: ReadonlyMap<string, string>; statusPanels?: StatusPanelGroup[]
  userPersona: GlobalUserPersona | null; workspaceDirectory: string | null; sessionId?: string; worldBooks?: WorldBook[]
  sceneId?: string
}
export const emptyModuleScope: ModuleSessionScope = { userPersona: null, workspaceDirectory: null }
export function connectionProvider(connection: Pick<GlobalConnection, 'kind' | 'baseUrl' | 'authMode' | 'allowInsecureHttp' | 'vertex'>, modelId: string): ProviderSettings {
  if (connection.kind === 'google-vertex') {
    if (!connection.vertex) throw new Error('缺少 Vertex AI 鉴权设置')
    return { kind: connection.kind, modelId, vertex: connection.vertex }
  }
  return connection.kind !== 'openai-compatible' ? { kind: connection.kind, modelId } : {
    kind: 'openai-compatible', baseUrl: connection.baseUrl ?? '', modelId,
    ...(connection.authMode === undefined ? {} : { authMode: connection.authMode }),
    ...(connection.allowInsecureHttp === undefined ? {} : { allowInsecureHttp: connection.allowInsecureHttp }),
  }
}
export function resolveSessionScope(global: GlobalConfiguration, settings: SessionSettings): ModuleSessionScope {
  const { modelProfileId } = settings
  if (modelProfileId && !global.models.some(item => item.id === modelProfileId)) throw new Error('会话引用的全局模型已不存在，请重新选择')
  const persona = settings.userPersonaId === null ? null : global.personas.find((item) => item.id === settings.userPersonaId)
  if (persona === undefined) throw new Error('会话引用的全局用户人设已不存在，请重新选择')
  return { randomSources: global.randomSources, webProxyUrl: global.webProxyUrl, modelProfileId: modelProfileId || undefined, characterProfiles: global.characterProfiles, imagePresets: global.imagePresets, speechPresets: global.speechPresets, defaultSpeechPresetId: global.defaultSpeechPresetId, voiceLibrary: global.voiceLibrary, statusPanels: global.statusPanels ?? [], userPersona: persona, workspaceDirectory: settings.workspaceDirectory, worldBooks: global.worldBooks ?? [] }
}

export function resolveSessionSettings(global: GlobalConfiguration, settings: SessionSettings): { model: ModelSettings; profile: GlobalModelProfile; connection: GlobalConnection; scope: ModuleSessionScope } {
  if (!settings.modelProfileId) throw new Error('请先为会话选择模型')
  const model = global.models.find((item) => item.id === settings.modelProfileId)
  if (!model) throw new Error('会话引用的全局模型已不存在，请重新选择')
  const connection = global.connections.find((item) => item.id === model.connectionId)!
  const override = sessionThinkingOverride(settings)
  const thinkingLevel = override === undefined ? model.thinkingLevel : override === 'auto' ? undefined : override
  return {
    model: {
      provider: connectionProvider(connection, model.modelId), maxTokens: model.maxTokens, temperature: model.temperature,
      ...(model.requestMode === undefined ? {} : { requestMode: model.requestMode }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(model.capabilities ? { capabilities: model.capabilities } : {}),
    },
    profile: model, connection,
    scope: resolveSessionScope(global, settings),
  }
}
