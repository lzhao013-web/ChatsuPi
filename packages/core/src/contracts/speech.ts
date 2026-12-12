import { resourceVersion, type ReplyResource } from './entity-content'
import { z } from 'zod'
import { remoteVoiceSchema, speechProvider, type CloudSpeechProvider, type SpeechServiceConfig, type RemoteVoice } from './speech-providers'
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

export function isDrama3Model(model: string): boolean {
  return /(?:^|[^a-z0-9])drama[-_. ]?3(?:$|[^0-9])/i.test(model)
}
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
  voiceId: z.uuid().nullable(), primaryAliases: speechAlias, speakers: z.array(speechSpeakerSchema).max(maxAdditionalSpeechSpeakers),
}).refine(({ speakers }) => new Set(speakers.map(({ id }) => id)).size === speakers.length, '说话人编号重复。')
export const speechSpeakerIdsSchema = z.array(z.union([z.literal(primarySpeechSpeakerId), z.uuid()]).nullable()).max(speechInputLimit)
export type SpeechSpeakerIds = z.infer<typeof speechSpeakerIdsSchema>
export const speechGenerateOptionsSchema = z.strictObject({ speakerIds: speechSpeakerIdsSchema.optional(), continuePerformance: z.boolean() })
export type SpeechGenerateOptions = z.infer<typeof speechGenerateOptionsSchema>
export type SpeechModuleConfig = z.infer<typeof speechModuleConfig>
export function speechVoiceBindings(instances: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[], owner: string) {
  return instances.flatMap((instance) => {
    if (instance.moduleId !== speechModuleId || instance.configVersion !== speechConfigVersion) return []
    const parsed = speechModuleConfig.safeParse(instance.config)
    if (!parsed.success) return []
    const { voiceId, speakers } = parsed.data
    return [
      ...(voiceId ? [{ voiceId, label: `${owner} · 主说话人` }] : []),
      ...speakers.flatMap(({ voiceId, name }) => voiceId ? [{ voiceId, label: `${owner} · ${name}` }] : []),
    ]
  })
}

export const speechModeSchema = z.strictObject({ instanceId: z.uuid(), baseUrl: serviceBaseUrl, provider: speechProvider.optional(), mode: z.enum(['generate', 'play']), direct: z.literal(true).optional() })
export type SpeechMode = z.infer<typeof speechModeSchema>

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
export type SpeechJob = Pick<SpeechClip, 'id' | 'messageId' | 'versionKey'> &
  ({ phase: 'queued' | 'directing' | 'generating' } | { phase: 'failed'; error: string; directionFailure?: SpeechDirectionDiagnostic })
export interface SpeechState { clips: SpeechClip[]; jobs: SpeechJob[] }
export interface SpeechEvent { sessionId: string; resultsChanged?: true; playId?: string }
export interface SpeechApi {
  audition(id: string, service: SpeechServiceConfig, voice: RemoteVoice): Promise<Uint8Array<ArrayBuffer>>
  cancelAudition(id: string): Promise<void>
  saveKey(provider: CloudSpeechProvider, key: string, baseUrl?: string): Promise<void>
  importReference(name: string, bytes: ArrayBuffer): Promise<SpeechReference>
  state(sessionId: string): Promise<SpeechState>
  preview(target: SpeechTarget): Promise<{ text: string; cast: SpeechCastMember[]; issue?: string }>
  direct(target: SpeechTarget, text: string, requestId: string, modelProfileId?: string): Promise<SpeechDirectionResult>
  generate(target: SpeechTarget, text: string, options: SpeechGenerateOptions): Promise<void>
  cancel(sessionId: string, id: string): Promise<void>
  download(sessionId: string, clipId: string): Promise<void>
  remove(sessionId: string, clipId: string): Promise<void>
  subscribe(callback: (event: SpeechEvent) => void): () => void
}
