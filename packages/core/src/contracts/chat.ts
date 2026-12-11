import type { ProcessingSummary, ProcessingAttempt, ProcessingTrial, ProcessingDetail } from './processing'
import { z } from 'zod'
import { entityFileSchema, type NativeExportRequest } from './exchange'
import { isCustomMacroName } from '../context/macros'
import { characterProfileSchema } from './character'
import { imageLibrarySchema, type ImageLibrary } from './illustration'
import { memoryEntrySchema, memoryKey, type MemoryBookView } from './memory'
import { statusActionIdSchema, statusChangesSchema, type StatusActionEntry, type StatusActionRecord, type StatusDesignRequest, type StatusDesignCharacter, type StatusPanel, type StatusPanelView, type StatusValues } from './status-panel'
import type { RegexRequest, RegexResult, RuntimeRegexRule } from './regex'
import { entityAppearanceSchema, type EntityAppearance } from './appearance'
import { presetContentSchema, presetIdSchema, type GlobalPreset, type ModuleDescriptor, type PresetImportPreview, type PresetImportOptions } from './presets'
import { sessionThinkingLevelSchema } from './model'
import type { AvailableModel, ContextWindowInfo, ModelOutputLimits, ModelSettings, ProviderSettings, SessionThinkingState, ThinkingCapabilityInfo } from './model'
import { globalConfigurationSchema, replyDisplayModeSchema, sessionSettingsSchema, type GlobalConfiguration, type ReplyDisplayMode, type SessionSettings } from './configuration'
import type { Message } from '@earendil-works/pi-ai'
import type { ToolCallRecord, ToolGrant, ToolGroup, ToolInfo, RunStep, SearchProvider } from './tools'
export { conversationRows } from './conversation-rows'
export type { ToolApprovalMemory, ToolCallRecord, ToolGrant, ToolGroup, ToolInfo, RunStep, SearchProvider } from './tools'

import { worldBookIds, type WorldBook, type WorldBookActivity, type WorldBookPreview } from './world-books'

const id = z.uuid()
const name = z.string().trim().min(1).max(120)
export const sessionTitleMaxLength = 120
export const sessionTitleSchema = z.string().trim().min(1).max(sessionTitleMaxLength).regex(/^[^\r\n]+$/u)
const text = z.string()
const version = z.number().int().positive()
export const instanceSchema = z.object({
  instanceId: id, moduleId: z.string().min(1).max(80), name,
  configVersion: version, config: z.record(z.string(), z.unknown()), enabled: z.boolean(),
}).strict()
export type ModuleInstance = z.infer<typeof instanceSchema>
export interface Entity { imageLibrary?: ImageLibrary; id: string; name: string; revision: number; instances: ModuleInstance[]; appearance?: EntityAppearance; replyDisplayMode?: ReplyDisplayMode }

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
export interface Scene { id: string; name: string; background: string; memberIds: string[]; revision: number }
export interface SceneSession { id: string; name: string; background: string; situation: string; memberIds: string[]; nextSpeakerId: string; speakerPinned?: true; names: Record<string,string>; rulesBySpeaker?: Record<string, RuntimeRegexRule[]>; ruleIssues?: Record<string, string> }
export interface MessageImage { assetId: string; resourceId: string }
export type ChatMessage = {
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
export interface Session {
  id: string; entityId: string; title: string; version: number; settings: SessionSettings
  context: SessionContext; messages: ChatMessage[]; scene?: SceneSession
  forkBaseMessageId?: string
}
export interface SessionSummary { kind: 'direct' | 'group'; sceneId: string; memberIds: string[]; contextOwnerIds: string[]; id: string; entityId: string; title: string; version: number; modelProfileId: string }
export type InputMessage = { role: 'system' | 'user' | 'assistant'; content: string; images?: MessageImage[]; native?: never; toolGroupId?: never }
  | { role: Message['role']; content: string; images?: never; native: Message; toolGroupId: string }
export interface ContextItem {
  images?: MessageImage[]
  entryId: string; label: string; source: ContextEntry['source']; text: string; defaultText: string | null
  defaultMode: ModuleMode | null; issue: string | null
  template: boolean; defaultTemplate: boolean | null; templateText: string; expandedText: string | null
  position: { boundary: number; ordinaryCount: number; effectiveBefore: number; effectiveCount: number } | null
  mode: ContextEntry['mode']; excluded: 'instance-disabled' | 'entry-disabled' | 'empty' | 'replacement-target' | 'condition-unmet' | 'source-disabled' | 'unsupported' | 'processed' | null
  processedBy?: string
  memoryScope?: 'entity' | 'session'
  reference?: { bookId: string; entryName: string; activation?: 'constant' | { messageId: string; keyword: string } }
}
export interface LogicalMapping { entryId: string; messageIndex: number; start: number; end: number }
export interface ResolvedContext { items: ContextItem[]; order: string[]; bindings: VariableBinding[]; variableErrors: string[]; resourceErrors?: string[]; macroVariables?: Record<string, string> }
export interface OutputCarrier {
  tool: ToolInfo; messages: InputMessage[]; ranges: { messageIndex: number; start: number; end: number }[]
}
export interface CompiledContext extends ResolvedContext { macroVariables: Record<string, string>; messages: InputMessage[]; mapping: LogicalMapping[]; replacedToolGroupIds: string[]; retriedToolGroupIds?: string[]; selectedResources?: { instanceId: string; ids: string[] }[]; outputCarrier?: OutputCarrier }
export type RunIntent = { type: 'send'; text: string; imageIds?: string[] } | { type: 'generate'; allowTools?: boolean } | { type: 'retry' | 'resume'; runId: string; allowTools?: boolean } | { type: 'regenerate'; messageId: string; allowTools?: boolean } | { type: 'continue'; messageId: string; allowTools?: boolean }
export type ResultTarget = { kind: 'append' } | { kind: 'replace'; messageId: string } | { kind: 'extend'; messageId: string }
export interface RunOperation { trigger: RunIntent['type']; result: ResultTarget; retriedRunId: string | null }
export type ContextPreview = { ok: true; value: CompiledContext } | ({ ok: false; error: string } & ResolvedContext)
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
export function replyVersions(message: ChatMessage, runs: RunSummary[]): RunSummary[] {
  return message.author === 'model' ? runs.filter((run) => run.status === 'succeeded' && run.replyId === message.id && run.outputMessageId === message.id) : []
}
export function initialGreetings(message: ChatMessage): InitialAlternative[] {
  return message.author === 'initial' && message.initialization.alternatives && message.initialization.alternatives.length > 1
    ? message.initialization.alternatives
    : []
}
export type RequestLocation = {
  path: (string | number)[]
  range?: { start: number; end: number }
}
export type RequestSource = Pick<InputSource, 'id' | 'title' | 'origin' | 'activation'> & { kind: Exclude<InputSourceKind, 'draft'>; locations: RequestLocation[] }
export interface RequestSnapshot { sequence: number; payloadJson: string; sources: RequestSource[] | null }
export interface RunRecord extends RunSummary {
  inputJson: string; requests: RequestSnapshot[]
}
export interface RunProgress { text: string; thinking: string; phase: 'waiting' | 'thinking' | 'output' | 'tools' | 'settling' | 'preparing' | 'finalizing' | 'attaching'; sequence: number }
export interface ActiveRun extends RunOperation, RunProgress { speakerId: string; processingStep?: string; awaitingApproval: boolean; hasRunGrant: boolean; sessionId: string; runId: string; replyId: string; userMessageId: string | null; worldBooks: WorldBookActivity[]; regexRules: RuntimeRegexRule[] }
export interface UnavailableEntity { id: string; name: string; issue: string }
export type SceneTurnActivity = { id: string; phase: 'selecting' | 'replying' | 'stopping' } & (
  { kind: 'single' } | { kind: 'auto'; completed: number; limit: number }
)
interface ChatView {
  guideEntityId: string | null
  sceneTurn: SceneTurnActivity | null
  unavailableEntities: (UnavailableEntity & { index: number })[]
  resourceSurfaces?: import('./entity-content').ResourceSurface[]
  inlineResourceIds?: readonly string[]
  replyResources?: readonly import('./entity-content').ReplyResource[]
  illustrations?: import('./illustration').Illustration[]
  memoryBooks: MemoryBookView[]
  statusPanel?: StatusPanelView | null
  scenes: Scene[]; memberViews?: Record<string, {context: SessionContext; rules: RuntimeRegexRule[]; panel: StatusPanelView | null}>;
  entities: Entity[]; pinnedEntityIds: string[]; sessions: SessionSummary[]
  global: GlobalConfiguration; hasCredential: boolean
  connectionCredentials: Record<string, boolean>
  modelThinking: Record<string, ThinkingCapabilityInfo>
  models: { id: string; name: string }[]; modules: ModuleDescriptor[]
  moduleIssues: Record<string, string>
  presets: GlobalPreset[]; presetIssues: Record<string, string[]>; active: ActiveRun[]
  generatingTitles: string[]
  replyRegex: { rules: RuntimeRegexRule[]; issue: string | null }
  tools: ToolInfo[]; toolCalls: ToolCallRecord[]; toolGroups: ToolGroup[]; toolGrants: ToolGrant[]
  executions: RunSummary[]; runSteps: RunStep[]
  searchCredentials: Record<SearchProvider, boolean>
  worldBookPreview: WorldBookPreview | null
  generation: {
    regenerate: { messageId: string } | null
    continue: { messageId: string } | null
    retry: { runId: string; result: ResultTarget } | null
    resume: { runId: string; result: ResultTarget; issue: string | null } | null
  }
}

export type SessionChatState = ChatView & {
  dismissedRunIds: string[]
  selection: 'session'; session: Session; currentEntity: Entity; messageEntries: Record<string, MessageEntry>; unavailableSessionEntityId: null
  sessionModel: ModelSettings; sessionThinking: SessionThinkingState; preview: ContextPreview; contextUsage: ContextWindowInfo & { estimatedInputTokens: number | null }
}
export type ChatState = SessionChatState | (ChatView & {
  session: null; currentEntity: null; sessionModel: null; sessionThinking: null; preview: null; contextUsage: null
} & ({ selection: 'none'; unavailableSessionEntityId: null } | { selection: 'unavailable'; unavailableSessionEntityId: string }))

const customMacrosSchema = z.record(z.string().refine(isCustomMacroName, '自定义宏名称无效'), z.string().refine((value) => !!value.trim(), '自定义宏值不能为空')).refine((values) => Object.keys(values).length <= 1000 && Object.entries(values).reduce((size, [key, value]) => size + key.length + value.length, 0) <= 4 * 1024 * 1024, '自定义宏超过数量或长度限制')
const sessionTarget = { sessionId: id, version }
const memberTarget = { ...sessionTarget, memberId: id.optional() }
const runCommands = [
  z.strictObject({ type: z.literal('send'), ...sessionTarget, imageIds: z.array(id).min(1).optional(), text }).refine(v => !!v.text.trim() || !!v.imageIds?.length, '发送内容不能为空'),
  z.object({ type: z.literal('generate'), ...sessionTarget }).strict(),
  z.object({ type: z.literal('retry'), ...sessionTarget, runId: id, allowTools: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('regenerate'), ...sessionTarget, messageId: id, allowTools: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('continue'), ...sessionTarget, messageId: id, allowTools: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('resume'), ...sessionTarget, runId: id, allowTools: z.boolean().optional() }).strict(),
] as const
export const chatInputPreviewSchema = z.discriminatedUnion('type', [runCommands[0].safeExtend({ speakerId: id.optional() }), runCommands[1].extend({ speakerId: id.optional() }), runCommands[2], runCommands[3], runCommands[4], runCommands[5]])
export type ChatInputPreviewQuery = z.infer<typeof chatInputPreviewSchema>
export type InputSourceKind = 'history' | 'reference' | 'system' | 'tools' | 'draft'
export interface InputSource {
  id: string; kind: InputSourceKind; title: string; origin: string; position: string; tokens: number; content: string; toolDefinition?: true; activation?: string
}
export type ChatInputPreview = { ok: false; error: string } | {
  ok: true; scope: 'draft' | 'saved' | 'replacement' | 'continuation'; window: ContextWindowInfo; modelName: string; total: number
  processing?: string[]
  sources: InputSource[]; excluded: { id: string; title: string; reason: string }[]
  messages: Pick<InputMessage, 'role' | 'content'>[]
}
const memberIds = z.array(id).min(1).refine(ids => new Set(ids).size === ids.length, '成员不能重复')
export const chatCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('scene.create'), memberIds, name: z.string().trim().max(120), background: text }),
  z.strictObject({ type: z.literal('scene.save'), id, revision: version, memberIds, name: z.string().trim().max(120), background: text }),
  z.strictObject({ type: z.literal('scene.delete'), id, revision: version, confirmedSessionIds: z.array(id).optional() }),
  z.strictObject({ type: z.literal('scene.session'), sceneId: id }),
  z.strictObject({ type: z.literal('session.members'), ...sessionTarget, memberIds, situation: text.optional() }),
  z.strictObject({ type: z.literal('session.speaker'), ...sessionTarget, speakerId: id.nullable() }),
  z.strictObject({ type: z.literal('scene.auto-reply'), ...sessionTarget }),
  z.strictObject({ type: z.literal('scene.stop-turn'), sessionId: id, activityId: id }),
  z.object({ type: z.literal('entity.create'), name, presetId: presetIdSchema.nullable() }).strict(),
  z.object({ type: z.literal('entity.start'), name, preset: z.object({ id: presetIdSchema, revision: version }).strict().nullable(), modelProfileId: id, userPersonaId: id.nullable() }).strict(),
  z.strictObject({ type: z.literal('entity.import'), name, file: entityFileSchema, modelProfileId: id, userPersonaId: id.nullable() }),
  z.object({ type: z.literal('module.select-resources'), ...memberTarget, instanceId: id, resourceIds: worldBookIds.nullable() }).strict(),
  z.object({ type: z.literal('preset.save'), id: presetIdSchema.nullable(), revision: z.number().int().nonnegative(), content: presetContentSchema }).strict(),
  z.object({ type: z.literal('preset.copy'), id: presetIdSchema, revision: version, name }).strict(),
  z.object({ type: z.literal('preset.delete'), id: presetIdSchema, revision: version }).strict(),
  z.object({ type: z.literal('preset.from-entity'), entityId: id, entityRevision: version, name, description: z.string().max(2000) }).strict(),
  z.object({ type: z.literal('entity.save'), id, revision: version, name, instances: z.array(instanceSchema), confirmedRemovedIds: z.array(id), confirmedSessionIds: z.array(id), imageLibrary: imageLibrarySchema.optional(), appearance: entityAppearanceSchema.optional(), replyDisplayMode: replyDisplayModeSchema.optional() }).strict(),
  z.object({ type: z.literal('entity.pin'), id, pinned: z.boolean() }).strict(),
  z.object({ type: z.literal('entity.delete'), id, revision: version, confirmedSessionIds: z.array(id) }).strict(),
  z.strictObject({ type: z.literal('guide.open'), resumeSessionId: id.optional(), fresh: z.literal(true).optional() })
    .refine((value) => !(value.resumeSessionId && value.fresh), '指定恢复会话时不能同时请求新建空白会话'),
  z.object({ type: z.literal('session.create'), entityId: id, title: name.optional() }).strict(),
  z.strictObject({ type: z.literal('session.fork'), ...sessionTarget, messageId: id }),
  z.object({ type: z.literal('session.rename'), sessionId: id, title: sessionTitleSchema }).strict(),
  z.object({ type: z.literal('session.generate-title'), sessionId: id }).strict(),
  z.object({ type: z.literal('session.delete'), ...sessionTarget }).strict(),
  z.strictObject({ type: z.literal('character-profile.add'), profile: characterProfileSchema }),
  z.object({ type: z.literal('global.save'), config: globalConfigurationSchema,
    modelReassignment: z.object({ modelProfileId: id, sessionIds: z.array(id).min(1) }).strict().optional(),
  }).strict(),
  z.object({ type: z.literal('connection.key'), connectionId: id, key: z.string().trim().max(4096) }).strict(),
  z.object({ type: z.literal('connection.chatgpt'), connectionId: id, action: z.enum(['login', 'cancel', 'disconnect']) }).strict(),
  z.strictObject({ type: z.literal('session.model'), ...sessionTarget, modelProfileId: id }),
  z.strictObject({ type: z.literal('session.thinking'), ...sessionTarget, modelProfileId: id, level: sessionThinkingLevelSchema.nullable() }),
  z.strictObject({ type: z.literal('session.display'), ...sessionTarget, mode: replyDisplayModeSchema.nullable() }),
  z.object({ type: z.literal('session.settings'), ...sessionTarget, settings: sessionSettingsSchema, scene: z.strictObject({ memberIds, situation: text }).optional() }).strict(),
  z.object({ type: z.literal('module.include'), ...memberTarget, instanceId: id, mode: moduleModeSchema.optional() }).strict(),
  z.object({ type: z.literal('module.state'), ...memberTarget, instanceId: id, state: z.enum(['default', 'enabled', 'disabled']) }).strict(),
  z.strictObject({ type: z.literal('custom-macros.save'), ...memberTarget, values: customMacrosSchema }),
  z.object({ type: z.literal('entry.save'), ...memberTarget, entryId: id, enabled: z.boolean(), override: text.nullable(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('variable.save'), ...memberTarget, instanceId: id, name: variableNameSchema, value: z.string().max(120).nullable() }).strict(),
  z.object({ type: z.literal('entry.move'), ...memberTarget, entryId: id, direction: z.enum(['up', 'down']) }).strict(),
  z.object({ type: z.literal('entry.state'), ...memberTarget, entryId: id, enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('entry.reset'), ...memberTarget, entryId: id, field: z.enum(['content', 'placement', 'participation', 'template']) }).strict(),
  z.object({ type: z.literal('custom.create'), ...memberTarget, name, text, enabled: z.boolean(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('custom.save'), ...memberTarget, entryId: id, name, text, enabled: z.boolean(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('custom.delete'), ...memberTarget, entryId: id }).strict(),
  z.object({ type: z.literal('message.save'), ...sessionTarget, messageId: id, text, role: z.enum(['user', 'assistant', 'system']), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('message.insert'), ...sessionTarget, text, role: z.enum(['user', 'assistant']) }).strict(),
  z.object({ type: z.literal('message.version'), ...sessionTarget, messageId: id, runId: id }).strict(),
  z.object({ type: z.literal('message.greeting'), ...sessionTarget, messageId: id, index: z.number().int().nonnegative() }).strict(),
  z.strictObject({ type: z.literal('execution.dismiss'), sessionId: id, runId: id }),
  z.object({ type: z.literal('message.delete'), ...sessionTarget, messageId: id }).strict(),
  z.object({ type: z.literal('message.move'), ...sessionTarget, messageId: id, direction: z.enum(['up', 'down']) }).strict(),
  z.object({ type: z.literal('memory.save'), ...sessionTarget, instanceId: id, revision: version, entry: memoryEntrySchema, create: z.boolean() }).strict(),
  z.object({ type: z.literal('memory.delete'), ...sessionTarget, instanceId: id, revision: version, key: memoryKey }).strict(),
  z.object({ type: z.literal('memory.read-only'), ...memberTarget, instanceId: id, readOnly: z.boolean() }).strict(),
  z.object({ type: z.literal('status.edit'), ...sessionTarget, instanceId: id, groupId: id, changes: statusChangesSchema }).strict(),
  z.strictObject({ type: z.literal('status.action'), ...sessionTarget, instanceId: id, groupId: id, actionId: statusActionIdSchema, runId: id.optional(), globalRevision: version, entityRevision: version }),
  z.strictObject({ type: z.literal('processing.recover'), ...sessionTarget, runId: id, action: z.enum(['retry', 'adopt']) }),
  z.object({ type: z.literal('status.retry'), ...sessionTarget, runId: id }).strict(),
  z.object({ type: z.literal('status.skip'), ...sessionTarget, runId: id }).strict(),
  ...runCommands,
  z.object({ type: z.literal('stop'), sessionId: id, runId: id }).strict(),
  z.object({ type: z.literal('tool.approve'), sessionId: id, runId: id, callId: z.string().min(1).max(256), allow: z.boolean(), rememberResource: z.literal(true).optional(), denialReason: z.string().trim().optional(), imageChoice: id.optional(), targetChoice: z.string().min(1).max(256).optional(), textEdits: z.record(z.string().max(120), z.string().max(100_000)).optional(), remember: z.union([z.boolean(), z.enum(['session', 'run', 'entity', 'auto'])]) }).strict().refine(command => !command.allow || command.denialReason === undefined, '只有拒绝调用时才能附上理由'),
  z.object({ type: z.literal('tool.state'), ...memberTarget, key: z.string().length(64), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('tool.revoke'), sessionId: id, grant: z.object({ key: z.string().length(64), scope: z.string().min(1).max(4096), entityWide: z.literal(true).optional() }).strict().optional() }).strict(),
  z.object({ type: z.literal('tool.group'), ...memberTarget, groupId: id, enabled: z.boolean(), beforeMessageId: id.nullable() }).strict(),
  z.object({ type: z.literal('tool.group.delete'), ...sessionTarget, groupId: id }).strict(),
  z.object({ type: z.literal('search.key'), provider: z.enum(['tavily', 'exa']), key: z.string().trim().max(4096) }).strict(),
])
export const chatHistorySchema = z.object({ sessionId: id, before: id.nullable() }).strict()
export type ChatHistoryQuery = z.infer<typeof chatHistorySchema>
export interface RunPage { runs: RunRecord[]; next: string | null }
export type ChatCommand = z.infer<typeof chatCommandSchema>
export type ToolApprovalCommand = Extract<ChatCommand, { type: 'tool.approve' }>
export type ChatResult = { kind: 'settings'; version: number } | { kind: 'entity' | 'session' | 'run' | 'preset'; id: string }
  | { kind: 'status-action'; replyIssue: string } | { kind: 'draft'; text: string } | { kind: 'done' }
export type ChatEvent = ({ type: 'progress'; sessionId: string; runId: string } & RunProgress)
  | { type: 'finished'; sessionId: string; runId: string; replySaved: boolean }
  | { type: 'tools'; sessionId: string; runId: string }
  | { type: 'tool.approval'; sessionId: string; runId: string; callId: string; pending: boolean }
  | { type: 'memory.notice' | 'session.fork.notice'; sessionId: string; message: string }
  | { type: 'status.changed' | 'processing.changed' | 'resources.changed'; sessionId: string }
  | { type: 'scene.turn.changed'; sessionId: string; notice?: string }
  | { type: 'session.title' | 'session.open' | 'history.changed'; sessionId: string }
  | { type: 'context.tokens' }
export type StorageDirectory = 'config' | 'data' | 'state' | 'cache' | 'legacy'
export type CacheKind = 'tokenizers' | 'electron'
export type UsageCategory = 'records' | 'images' | 'sessions' | 'cache' | 'resources' | 'system'
export interface UsageItem { label: string; bytes: number; directory: StorageDirectory; estimated?: boolean; clean?: CacheKind }
export interface StorageUsage {
  directories: Record<StorageDirectory, string>
  groups: { id: UsageCategory; bytes: number; items: UsageItem[] }[]
  total: number
}
export interface ChatApi {
  copyText: (text: string) => Promise<void>
  exportNative: (file: NativeExportRequest) => Promise<boolean>
  storageUsage: () => Promise<StorageUsage>
  openStorageDirectory: (directory: StorageDirectory) => Promise<void>
  clearStorageCache: (kind: CacheKind) => Promise<void>
  processingDetail: (sessionId: string, runId: string) => Promise<ProcessingDetail>
  trialProcessor: (jobId: string, request: ProcessingTrial) => Promise<ProcessingAttempt>
  cancelProcessorTrial: (jobId: string) => Promise<void>
  previewEntityContent: (draft: import('./entity-content').ContentDraft, refs: import('./entity-content').ContentRef[], selections?: readonly import('./entity-content').AutomaticResource[]) => Promise<import('./entity-content').ContentPreview>
  statusDesignCharacters: () => Promise<StatusDesignCharacter[]>
  designStatusPanel: (jobId: string, request: StatusDesignRequest) => Promise<StatusPanel>
  cancelStatusDesign: (jobId: string) => Promise<void>
  processRegex: (request: RegexRequest) => Promise<RegexResult[]>
  stopRegexProcessing: () => Promise<void>
  importWorldBook: (name: string, bytes: ArrayBuffer) => Promise<WorldBook>
  importPreset: (name: string, bytes: ArrayBuffer, options?: PresetImportOptions) => Promise<PresetImportPreview>
  load: (sessionId: string | null) => Promise<ChatState>
  command: (command: ChatCommand) => Promise<ChatResult>
  history: (query: ChatHistoryQuery) => Promise<RunPage>
  previewInput: (query: ChatInputPreviewQuery) => Promise<ChatInputPreview>
  previewWorldBooks: (query: ChatInputPreviewQuery) => Promise<WorldBookPreview>
  connectionModels: (connectionId: string) => Promise<AvailableModel[]>
  modelOutputLimits: () => Promise<ModelOutputLimits>
  thinkingCapability: (provider: ProviderSettings) => Promise<ThinkingCapabilityInfo>
  pickDirectory: (currentPath?: string | null) => Promise<string | null>
  subscribe: (callback: (event: ChatEvent) => void) => () => void
}
export const chatLoadSchema = id.nullable()
export const connectionModelsSchema = id
export const pickDirectorySchema = z.string().trim().max(4096).nullable().optional()
