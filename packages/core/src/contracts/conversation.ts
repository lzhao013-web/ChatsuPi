import { entityAppearanceSchema } from './appearance'
import { replyDisplayModeSchema } from './configuration'
import { imageLibrarySchema } from './illustration'
import { z } from 'zod'
import type { ProcessingSummary } from './processing'
import type { RuntimeRegexRule } from './regex'
import type { RequestSnapshot } from './request-snapshot'
import type { StatusActionEntry, StatusActionRecord, StatusValues } from './status-panel'
import type { WorldBookActivity } from './world-books'
import { moduleTemplateSchema } from './presets'

const id = z.uuid()
export const instanceSchema = moduleTemplateSchema.omit({ templateId: true }).extend({ instanceId: id })
export type ModuleInstance = z.infer<typeof instanceSchema>

export const historyPositionSchema = z.union([
  z.enum(['start', 'end']),
  z.object({ kind: z.literal('anchor'), messageId: id, side: z.enum(['before', 'after']) }).strict(),
  z.object({ kind: z.literal('depth'), depth: z.number().int().nonnegative() }).strict(),
])
export type HistoryPosition = z.infer<typeof historyPositionSchema>
export const moduleModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('system') }).strict(),
  z.object({ kind: z.literal('history'), position: historyPositionSchema, role: z.enum(['user', 'assistant']) }).strict(),
])
export type ModuleMode = z.infer<typeof moduleModeSchema>
export const variableNameSchema = z.enum(['char', 'user'])
export type VariableName = z.infer<typeof variableNameSchema>
export interface VariableBinding {
  name: VariableName; instanceId: string; moduleId: string; label: string
  defaultValue: string; value: string; overridden: boolean; active: boolean
}
export interface InitialAlternative {
  id: string; template: string; templateEnabled: boolean; renderedText: string
}
export interface InitialSource {
  instanceId: string; moduleId: string; moduleVersion: string; configVersion: number; config: Record<string, unknown>
  initialMessageId: string; template: string; templateEnabled: boolean; bindings: VariableBinding[]; renderedText: string
  alternatives?: InitialAlternative[]
}
export interface ModuleEntry {
  id: string; source: { kind: 'module'; instanceId: string; contributionId: string }
  enabled: boolean; override: string | null; mode: ModuleMode; template: boolean
  followPlacement?: true
  referenceOverrides?: { mode?: true; template?: true }
}
export interface MessageEntry {
  id: string; source: { kind: 'message'; messageId: string }; explicitRole?: true; enabled: boolean
  mode: { kind: 'system' } | { kind: 'message'; role: 'user' | 'assistant' }
}
export interface CustomEntry {
  id: string; source: { kind: 'custom' }; name: string; text: string; enabled: boolean; mode: ModuleMode; template: boolean
}
export type ContextEntry = ModuleEntry | MessageEntry | CustomEntry
export interface SessionContext {
  diceSheets?: Record<string, import('./dice').CharacterSheet>
  diceEdits?: Record<string, Record<string, import('./dice').CharacterSheet>>
  compression?: import('./compression').CompressionState
  processingStates?: import('./processing').ProcessingStates
  hiddenMessages?: string[]
  knownAtDeparture?: string[]
  entries: ContextEntry[]; instanceStates: Record<string, boolean>
  includedInstances: string[]; disabledTools: string[]
  readOnlyMemory?: string[]
  statusEdits?: Record<string, Record<string, StatusValues>>
  statusActions?: Record<string, Record<string, StatusActionRecord[]>>
  statusActionJournal?: Record<string, StatusActionEntry[]>
  variableOverrides: Record<string, Partial<Record<VariableName, string>>>
  macroVariables?: Record<string, string>
  customMacros?: Record<string, string>
  resourceSelections?: Record<string, string[]>
}
export const historyAccessSchema = z.enum(['all', 'present'])
export type HistoryAccess = z.infer<typeof historyAccessSchema>
export const memberProfileSchema = z.strictObject({
  group: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1).max(120).optional(), role: z.string().optional(),
  avatar: id.nullable().optional(), portrait: id.nullable().optional(), background: id.nullable().optional(),
  imageLibrary: imageLibrarySchema.optional(), replyDisplayMode: replyDisplayModeSchema.optional(),
  modelProfileId: id.optional(), instances: z.array(instanceSchema).optional(),
})
export type MemberProfile = z.infer<typeof memberProfileSchema>
export const sceneOptionsSchema = z.strictObject({
  modelProfileId: id.optional(), history: historyAccessSchema.optional(), members: z.record(id, memberProfileSchema).optional(),
  instances: z.array(instanceSchema).optional(), memberFields: z.array(z.string().min(1)).optional(),
  appearance: entityAppearanceSchema.pick({ cover: true, background: true, palette: true }).extend({ avatar: z.null().default(null) }).optional(),
  imageLibrary: imageLibrarySchema.optional(),
  stage: z.enum(['off', 'sides', 'focus']).optional(),
})
export type SceneOptions = z.infer<typeof sceneOptionsSchema>
export interface Scene { options?: SceneOptions; id: string; name: string; background: string; memberIds: string[]; revision: number }
export interface SceneSession { options?: SceneOptions; id: string; name: string; background: string; situation: string; memberIds: string[]; nextSpeakerId: string; speakerPinned?: true; names: Record<string,string>; rulesBySpeaker?: Record<string, RuntimeRegexRule[]>; ruleIssues?: Record<string, string> }
export interface MessageImage { assetId: string; resourceId: string }
export type ChatMessage = {
  dice?: import('./dice').DiceRecord
  images?: MessageImage[]
  speaker?: { id: string; name: string }
  id: string; text: string; edited: boolean; status: 'complete' | 'failed' | 'cancelled'; runId: string | null; createdAt: string
  /** 切换或重新生成前保留的手动编辑，按运行 ID 索引。 */
  replyEdits?: Record<string, string>
} & (
  { author: 'user' | 'manual' | 'model' } |
  {
    author: 'initial'; runId: null; status: 'complete'; initialization: InitialSource
    /** 多开场白时当前选中的索引（默认 0）。仅存在多个备选开场白时写入。 */
    greetingIndex?: number
    /** 切换备选开场白前保留的手动编辑，按备选开场白 ID 索引。 */
    greetingEdits?: Record<string, string>
  }
)

export type RunIntent = { type: 'send'; text: string; imageIds?: string[] } | { type: 'generate' } | { type: 'retry'; runId: string; allowTools?: boolean; skipAutoCompression?: boolean } | { type: 'resume'; runId: string; allowTools?: boolean } | { type: 'regenerate'; messageId: string; allowTools?: boolean } | { type: 'continue'; messageId: string; allowTools?: boolean }
export type ResultTarget = { kind: 'append' } | { kind: 'replace'; messageId: string } | { kind: 'extend'; messageId: string }
export interface RunOperation { trigger: RunIntent['type']; result: ResultTarget; retriedRunId: string | null }
export interface RunSummary extends RunOperation {
  processing?: ProcessingSummary
  speakerId?: string
  id: string; sessionId: string; status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
  text: string; error: string | null; createdAt: string
  /** 预留或既有的助手回复身份。仅无法恢复归属的旧运行允许为 null。 */
  replyId: string | null
  /** 本次实际写入的消息。删除消息或重新生成不改写此历史事实。 */
  outputMessageId: string | null
  /** 无正文卡片的初始显示位置，不用于判断归属或编译模型上下文。 */
  afterMessageId: string | null
}
export function savedModelReply(message: ChatMessage): message is ChatMessage & { author: 'model'; runId: string } {
  return message.author === 'model' && message.runId !== null
}
export function replyVersions(message: ChatMessage, runs: readonly RunSummary[]): RunSummary[] {
  return message.author === 'model' ? runs.filter((run) => run.status === 'succeeded' && run.replyId === message.id && run.outputMessageId === message.id) : []
}
export function initialGreetings(message: ChatMessage): InitialAlternative[] {
  return message.author === 'initial' && message.initialization.alternatives && message.initialization.alternatives.length > 1
    ? message.initialization.alternatives
    : []
}
export interface RunRecord extends RunSummary {
  inputJson: string; requests: RequestSnapshot[]
}
export interface RunProgress { text: string; thinking: string; phase: 'waiting' | 'thinking' | 'output' | 'tools' | 'settling' | 'preparing' | 'finalizing' | 'attaching'; sequence: number }
export interface ActiveRun extends RunOperation, RunProgress { speakerId: string; processingStep?: string; awaitingApproval: boolean; hasRunGrant: boolean; sessionId: string; runId: string; replyId: string; userMessageId: string | null; worldBooks: WorldBookActivity[]; regexRules: RuntimeRegexRule[] }
