import { resourceVersion, type ReplyResource } from './entity-content'
import { z } from 'zod'
import { remoteVoiceSchema, speechConnection, speechProvider, type CloudSpeechProvider, type SpeechPreset, type RemoteVoice } from './speech-providers'
export * from './speech-providers'
import type { ChatMessage, ModuleInstance, SessionContext } from './conversation'

export const speechModuleId = 'character-speech'
export const speechInputLimit = 4000
export const speechTranscriptLimit = 4000
export const speechReferenceSeconds = 30
export const speechAudioLimit = 16 * 1024 * 1024
export const speechRate = 44_100
export const speechReferenceLimit = 44 + speechRate * 2 * speechReferenceSeconds

const serviceBaseUrl = z.string().trim().max(2048).refine((value) => {
  if (!value) return true
  const url = URL.parse(value)
  return !!url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}, '请输入 HTTP 或 HTTPS 服务根地址，不包含凭据、查询参数或片段。')

export const speechReferenceSchema = z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(260) })
export type SpeechReference = z.infer<typeof speechReferenceSchema>
export const voicePresetSchema = z.strictObject({
  id: z.uuid(), name: z.string().trim().min(1).max(120), note: z.string().trim().max(500),
  reference: speechReferenceSchema.nullable(), transcript: z.string().trim().max(speechTranscriptLimit), remote: remoteVoiceSchema.optional(),
}).refine(v => !v.remote || (!v.reference && !v.transcript), '云端音色不接受本地参考录音或逐字稿。')
export type VoicePreset = z.infer<typeof voicePresetSchema>
export const speechConfigVersion = 2
export const primarySpeechSpeakerId = 'primary'
export const maxAdditionalSpeechSpeakers = 15
const speechAlias = z.string().trim().max(240)
export const speechSpeakerSchema = z.strictObject({
  id: z.uuid(), name: z.string().trim().min(1).max(120), aliases: speechAlias, voiceId: z.uuid().nullable(),
})
export type SpeechSpeaker = z.infer<typeof speechSpeakerSchema>
export type SpeechCastMember = Pick<SpeechSpeaker, 'id' | 'name' | 'aliases'>
export const speechModuleConfig = z.strictObject({
  presetId: z.uuid().nullable().optional(), voiceId: z.uuid().nullable(), primaryAliases: speechAlias, speakers: z.array(speechSpeakerSchema).max(maxAdditionalSpeechSpeakers),
}).refine(({ speakers }) => new Set(speakers.map(({ id }) => id)).size === speakers.length, '说话人编号重复。')
const speakerId = z.union([z.literal(primarySpeechSpeakerId), z.uuid()])
export const speechSpeakerIdsSchema = z.array(speakerId.nullable()).max(speechInputLimit)
export type SpeechSpeakerIds = z.infer<typeof speechSpeakerIdsSchema>
export const speechGenerateOptionsSchema = z.strictObject({
  speakerIds: speechSpeakerIdsSchema.optional(), continuePerformance: z.boolean(),
  voiceIds: z.record(speakerId, z.uuid()).optional(), full: z.boolean().optional(),
  original: z.string().trim().min(1).max(speechInputLimit).optional(), modelProfileId: z.uuid().optional(),
})
export type SpeechGenerateOptions = z.infer<typeof speechGenerateOptionsSchema>
export type SpeechModuleConfig = z.infer<typeof speechModuleConfig>
type SpeechInstances = Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[]
function speechConfigs(instances: SpeechInstances) {
  return instances.flatMap((instance) => {
    if (instance.moduleId !== speechModuleId || instance.configVersion !== speechConfigVersion) return []
    const parsed = speechModuleConfig.safeParse(instance.config)
    return parsed.success ? [parsed.data] : []
  })
}
export function speechPresetBindings(instances: SpeechInstances) {
  return speechConfigs(instances).flatMap(({ presetId }) => presetId ? [presetId] : [])
}
export function speechVoiceBindings(instances: SpeechInstances, owner: string) {
  return speechConfigs(instances).flatMap(({ voiceId, speakers }) => {
    return [
      ...(voiceId ? [{ voiceId, label: `${owner} · 主说话人` }] : []),
      ...speakers.flatMap(({ voiceId, name }) => voiceId ? [{ voiceId, label: `${owner} · ${name}` }] : []),
    ]
  })
}

export const speechModeSchema = z.strictObject({ instanceId: z.uuid(), presetId: z.uuid().optional(), baseUrl: serviceBaseUrl, provider: speechProvider.optional(), mode: z.enum(['generate', 'play']), direct: z.literal(true).optional() })
export type SpeechMode = z.infer<typeof speechModeSchema>
export function speechModeMatches(mode: SpeechMode, instanceId: string, preset?: SpeechPreset): preset is SpeechPreset {
  if (!preset || mode.instanceId !== instanceId || mode.presetId && mode.presetId !== preset.id) return false
  const connection = speechConnection(preset)
  return !!connection && connection.baseUrl === mode.baseUrl && connection.provider === (mode.provider ?? 'local')
}

export function activeSpeech(entity: { instances: ModuleInstance[] }, session: { context: Pick<SessionContext, 'includedInstances' | 'instanceStates'> }) {
  return entity.instances.find((instance) => instance.moduleId === speechModuleId &&
    session.context.includedInstances.includes(instance.instanceId) && (session.context.instanceStates[instance.instanceId] ?? instance.enabled))
}
export const speechVersion = resourceVersion
export function speechMessage(message: ChatMessage): boolean {
  return message.status === 'complete' && (message.author === 'model' || message.author === 'initial') && !!message.text.trim()
}

export const speechTargetSchema = z.strictObject({
  sessionId: z.uuid(), messageId: z.uuid(), instanceId: z.uuid(), version: z.int().positive(),
  entityRevision: z.int().positive(), globalRevision: z.int().positive(),
})
export type SpeechTarget = z.infer<typeof speechTargetSchema>
export const speechTextSchema = z.string().trim().min(1).max(speechInputLimit)
export interface SpeechDirectionFailure { phase: 'generation' | 'insertion'; message: string; rawReply: string }
export interface SpeechDirectionWarning { phase: 'skipped'; reasons: string[]; rawReply: string }
export type SpeechDirectionDiagnostic = SpeechDirectionFailure | SpeechDirectionWarning
export type SpeechDirectionResult = ({ ok: true; text: string; warning?: SpeechDirectionWarning; speakerIds?: SpeechSpeakerIds } | { ok: false; failure: SpeechDirectionFailure })
export interface SpeechClip {
  owner?: NonNullable<ReplyResource['owner']>
  id: string; messageId: string; versionKey: string; sourceText: string; spokenText: string; directionFallback?: boolean; directionFailure?: SpeechDirectionDiagnostic
}
export type SpeechJob = Pick<SpeechClip, 'id' | 'messageId' | 'versionKey'> & { source: 'manual' | 'automatic' } &
  ({ phase: 'queued' | 'directing' | 'generating' } | { phase: 'failed'; error: string; uncertain?: true; directionFailure?: SpeechDirectionDiagnostic })
export interface SpeechState { clips: SpeechClip[]; jobs: SpeechJob[] }
export interface SpeechEvent { sessionId: string; resultsChanged?: true; playId?: string; pendingPlayId?: string }
export interface SpeechDraft { text: string; options: SpeechGenerateOptions }
export interface SpeechPreview {
  text: string; fullText: string; speakers: SpeechSpeaker[]; preset?: SpeechPreset; issue?: string
  voices: { id: string; name: string; issue?: string }[]
  retry?: SpeechDraft; uncertain?: true
}
export const cloneVoiceId = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_-]{6,254}[A-Za-z0-9]$/, '音色 ID 需要 8–256 位，以英文字母开头，以字母或数字结尾，中间可用 - 和 _。')
export const miniCloneRequest = z.strictObject({ referenceId: z.uuid(), voiceId: cloneVoiceId })
export const voiceQuery = z.strictObject({ group: z.enum(['voice_cloning','voice_generation','system']).optional(), cursor: z.string().min(1).max(4096).optional() })
export type VoiceQuery = z.infer<typeof voiceQuery>
export type VoicePage = { voices: { id: string; name: string }[]; next?: string }
export interface SpeechApi {
  listVoices(id: string, preset: SpeechPreset, query: VoiceQuery): Promise<VoicePage>
  cloneMiniMax(id: string, request: z.infer<typeof miniCloneRequest>): Promise<void>
  hasKey(provider: CloudSpeechProvider, baseUrl?: string): Promise<boolean>
  audition(id: string, service: SpeechPreset, voice: RemoteVoice): Promise<Uint8Array<ArrayBuffer>>
  cancelVoiceRequest(id: string): Promise<void>
  saveKey(provider: CloudSpeechProvider, key: string, baseUrl?: string): Promise<void>
  importReference(name: string, bytes: ArrayBuffer): Promise<SpeechReference>
  state(sessionId: string): Promise<SpeechState>
  preview(target: SpeechTarget): Promise<SpeechPreview>
  direct(target: SpeechTarget, text: string, requestId: string, modelProfileId?: string): Promise<SpeechDirectionResult>
  generate(target: SpeechTarget, text: string, options: SpeechGenerateOptions): Promise<void>
  cancel(sessionId: string, id: string): Promise<void>
  download(sessionId: string, clipId: string): Promise<void>
  remove(sessionId: string, clipId: string): Promise<void>
  subscribe(callback: (event: SpeechEvent) => void): () => void
}
