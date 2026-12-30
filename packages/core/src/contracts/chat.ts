import type { FlowTrial, FlowTrialProgress, ProcessingAttempt, ProcessingTrial, ProcessingDetail } from './processing'
import { z } from 'zod'
import { cellsSchema, tableSchema, type TablePage } from './data-table'
import { checkSchema, sheetSchema, type DiceView, type DiceRecord } from './dice'
import { entityFileSchema, sceneFileSchema, type NativeExportRequest } from './exchange'
import { customMacrosSchema, initialActionSchema, sessionTitleSchema, type InitialSummary } from './initial-sessions'
export { initialActionSchema, sessionTitleSchema, sessionTitleMaxLength, type InitialSummary } from './initial-sessions'
import { characterProfileSchema } from './character'
import { imageLibrarySchema, type ImageLibrary } from './illustration'
import { memoryEntrySchema, memoryKey, type MemoryBookView } from './memory'
import { statusActionIdSchema, statusChangesSchema, type StatusDesignRequest, type StatusDesignCharacter, type StatusPanel, type StatusPanelView } from './status-panel'
import type { RegexRequest, RegexResult, RuntimeRegexRule } from './regex'
import { entityAppearanceSchema, readingLayoutSchema, type EntityAppearance } from './appearance'
import { presetContentSchema, presetIdSchema, type GlobalPreset, type ModuleDescriptor, type PresetImportPreview, type PresetImportOptions } from './presets'
import { sessionThinkingLevelSchema } from './model'
import type { AutomaticModelCapabilities, AvailableModel, ContextWindowInfo, ModelOutputLimits, ModelSettings, ProviderSettings, SessionThinkingState, ThinkingCapabilityInfo } from './model'
import { type GlobalConnection, globalConfigurationSchema, modelSelectionSchema, replyDisplayModeSchema, sessionSettingsSchema, type GlobalConfiguration, type ReplyDisplayMode, type SessionSettings } from './configuration'
import type { Message } from '@earendil-works/pi-ai'
import type { ContextToolGroup, ToolCallRecord, ToolGrant, ToolGroup, ToolInfo, RunStep, SearchProvider } from './tools'
import type { ToolCallView, ToolGroupView } from './tool-view'
export * from './tool-view'
import {
  historyAccessSchema, sceneOptionsSchema, type SceneOptions, instanceSchema, moduleModeSchema, variableNameSchema, type ModuleInstance, type ModuleMode, type VariableBinding,
  type MessageEntry, type ContextEntry, type SessionContext, type Scene, type SceneSession, type MessageImage, type ChatMessage,
  type ResultTarget, type RunSummary, type RunRecord, type RunProgress, type ActiveRun,
} from './conversation'
import type { InputSource, RequestSnapshot } from './request-snapshot'

import { compressionSettingsSchema, type HistoryArchive, type ContextBudget } from './compression'
export * from './compression'
export * from './conversation'
export type * from './request-snapshot'
export { conversationRows } from './conversation-rows'
export type { ReplyFocus, ReplySelection } from './reply-selection'
export type { GrantChoice, ToolApproval, ToolApprovalOption, ToolAuthorization, ToolCallRecord, ToolGrant, ToolGroup, ToolInfo, RunStep, SearchProvider } from './tools'

import { worldBookIds, type WorldBook, type WorldBookPreview } from './world-books'

const id = z.uuid()
const name = z.string().trim().min(1).max(120)
const text = z.string()
const version = z.number().int().positive()
export interface Entity { imageLibrary?: ImageLibrary; id: string; name: string; revision: number; instances: ModuleInstance[]; appearance?: EntityAppearance; replyDisplayMode?: ReplyDisplayMode }

export interface EntityPlacement {
  sceneId: string | null
  folder: string
  tags: string[]
  sidebar: 'auto' | 'show' | 'hide'
}

export function sceneMember(entity: Entity, options: SceneOptions | undefined): Entity {
  const profile = options?.members?.[entity.id]
  if (!profile) return entity
  const { avatar, portrait, background, imageLibrary, replyDisplayMode } = profile
  return { ...entity, name: profile.name ?? entity.name, instances: profile.instances ?? entity.instances,
    ...(imageLibrary && { imageLibrary }), ...(replyDisplayMode && { replyDisplayMode }),
    appearance: { avatar: null, cover: null, ...entity.appearance, ...(avatar !== undefined && { avatar }),
      ...(portrait !== undefined && { portrait }), ...(background !== undefined && { background }) } }
}

export interface Session {
  id: string; entityId: string; title: string; version: number; settings: SessionSettings
  context: SessionContext; messages: ChatMessage[]; scene?: SceneSession
  forkBaseMessageId?: string
}
export interface SessionSummary { kind: 'direct' | 'group'; sceneId: string; memberIds: string[]; contextOwnerIds: string[]; id: string; entityId: string; title: string; version: number; modelProfileId: string; lastOpenedAt: number | null }
export type InputMessage = { role: 'system' | 'user' | 'assistant'; content: string; images?: MessageImage[]; native?: never; toolGroupId?: never }
  | { role: Message['role']; content: string; images?: never; native: Message; toolGroupId: string }
export interface ContextItem {
  images?: MessageImage[]
  entryId: string; label: string; source: ContextEntry['source'] | { kind: 'tool'; instanceId: string; name: string }; text: string; defaultText: string | null
  defaultMode: ModuleMode | null; issue: string | null
  template: boolean; defaultTemplate: boolean | null; templateText: string; expandedText: string | null
  position: { boundary: number; ordinaryCount: number; effectiveBefore: number; effectiveCount: number } | null
  mode: ContextEntry['mode']; excluded: 'instance-disabled' | 'entry-disabled' | 'empty' | 'replacement-target' | 'condition-unmet' | 'source-disabled' | 'unsupported' | 'processed' | 'compressed' | null
  archiveId?: string
  processedBy?: string
  memoryScope?: 'entity' | 'session' | 'scene'
  reference?: { bookId: string; entryName: string; activation?: 'constant' | { messageId: string; keyword: string } }
}
export interface LogicalMapping { entryId: string; messageIndex: number; start: number; end: number }
export interface ResolvedContext { archivedTools?: string[]; activeArchives?: string[]; items: ContextItem[]; order: string[]; bindings: VariableBinding[]; variableErrors: string[]; resourceErrors?: string[]; macroVariables?: Record<string, string> }
export interface OutputCarrier {
  tool: ToolInfo; messages: InputMessage[]; ranges: { messageIndex: number; start: number; end: number }[]
}
export interface CompiledContext extends ResolvedContext { macroVariables: Record<string, string>; messages: InputMessage[]; mapping: LogicalMapping[]; replacedToolGroupIds: string[]; retriedToolGroupIds?: string[]; selectedResources?: { instanceId: string; ids: string[] }[]; outputCarrier?: OutputCarrier }
export type ContextPreview = { ok: true; value: CompiledContext } | ({ ok: false; error: string } & ResolvedContext)
export interface UnavailableEntity { id: string; name: string; issue: string }
export type SceneTurnActivity = { id: string; phase: 'selecting' | 'replying' | 'stopping' } & (
  { kind: 'single' } | { kind: 'auto'; completed: number; limit: number }
)
type WorkspacePreview = { ok: true; value: ResolvedContext & { outputCarrier?: true | OutputCarrier } } | Extract<ContextPreview, { ok: false }>
interface ChatView {
  guideEntityId: string | null
  sceneTurn: SceneTurnActivity | null
  unavailableEntities: (UnavailableEntity & { index: number })[]
  resourceSurfaces?: import('./entity-content').ResourceSurface[]
  visuals?: import('./visuals').VisualResult
  inlineResourceIds?: readonly string[]
  replyResources?: readonly import('./entity-content').ReplyResource[]
  illustrations?: import('./illustration').Illustration[]
  memoryBooks: MemoryBookView[]
  /** 删除时可能回滚记忆的消息，包含断点前已完成的写入。 */
  memoryWriteMessageIds: string[]
  tableWriteMessageIds: string[]
  dice?: DiceView
  statusPanels?: StatusPanelView[]
  statusPanel?: StatusPanelView | null
  sceneStatus?: Record<string, Record<string, import('./status-panel').StatusValues>>
  scenes: Scene[]; memberViews?: Record<string, {dice?: DiceView; entity?: Entity; look?: import('./visuals').VisualLook; context: SessionContext; rules: RuntimeRegexRule[]; panels: StatusPanelView[]; panel: StatusPanelView | null}>;
  entities: Entity[]; pinnedEntityIds: string[]; pinnedOwnerIds: string[]; sessions: SessionSummary[]; initialSessions: InitialSummary[]
  entityLibrary: Record<string, EntityPlacement>
  global: GlobalConfiguration; hasCredential: boolean
  connectionCredentials: Record<string, boolean>
  modelThinking: Record<string, ThinkingCapabilityInfo>
  models: { id: string; name: string }[]; modules: ModuleDescriptor[]
  moduleIssues: Record<string, string>
  presets: GlobalPreset[]; presetIssues: Record<string, string[]>; active: ActiveRun[]
  generatingTitles: string[]
  replyRegex: { rules: RuntimeRegexRule[]; issue: string | null }
  tools: ToolInfo[]; toolGrants: ToolGrant[]; toolConnectionKey: string | null
  executions: RunSummary[]; runSteps: RunStep[]
  searchCredentials: Record<SearchProvider, boolean>
  worldBookPreview: WorldBookPreview | null
  generation: {
    regenerate: { messageId: string } | null
    continue: { messageId: string } | null
    retry: { runId: string; result: ResultTarget; compressionFailed?: boolean } | null
    resume: { runId: string; result: ResultTarget; issue: string | null } | null
  }
}

interface WorkspaceDetails { toolCalls: ToolCallView[]; toolGroups: ToolGroupView[]; preview: WorkspacePreview }
interface FullDetails { toolCalls: ToolCallRecord[]; toolGroups: ContextToolGroup[]; preview: ContextPreview }

export type SessionChatState<Details extends WorkspaceDetails = WorkspaceDetails> = ChatView & Details & {
  dismissedRunIds: string[]
  replySelections: readonly import('./reply-selection').ReplySelection[]
  selection: 'session'; session: Session; currentEntity: Entity; messageEntries: Record<string, MessageEntry>; unavailableSessionEntityId: null
  sessionModel: ModelSettings | null; sessionThinking: SessionThinkingState | null; contextUsage: ContextWindowInfo & { pendingId?: string; estimatedInputTokens: number | null; tokensBySource: Record<string, number>; toolGroupIds: string[] }
}
export type ChatState<Details extends WorkspaceDetails = WorkspaceDetails> = SessionChatState<Details> | (ChatView & Pick<Details, 'toolCalls' | 'toolGroups'> & {
  session: null; currentEntity: null; sessionModel: null; sessionThinking: null; preview: null; contextUsage: null
} & ({ selection: 'none'; unavailableSessionEntityId: null } | { selection: 'unavailable'; unavailableSessionEntityId: string }))

export type FullChatState = ChatState<FullDetails>

const sessionTarget = { sessionId: id, version }
const memberTarget = { ...sessionTarget, memberId: id.optional() }
const send = z.strictObject({ type: z.literal('send'), ...sessionTarget, imageIds: z.array(id).min(1).optional(), text })
  .refine(v => !!v.text.trim() || !!v.imageIds?.length, '发送内容不能为空')
const generate = z.strictObject({ type: z.literal('generate'), ...sessionTarget })
const followUpCommands = [
  z.object({ type: z.literal('retry'), ...sessionTarget, runId: id, allowTools: z.boolean().optional(), skipAutoCompression: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('regenerate'), ...sessionTarget, messageId: id, allowTools: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('continue'), ...sessionTarget, messageId: id, allowTools: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('resume'), ...sessionTarget, runId: id, allowTools: z.boolean().optional() }).strict(),
] as const
const runCommands = [send, generate, ...followUpCommands] as const
type RunCommand = z.infer<(typeof runCommands)[number]>
const runCommandTypes = new Set<string>(runCommands.map(schema => schema.shape.type.value))
export function isRunCommand(command: ChatCommand): command is RunCommand {
  return runCommandTypes.has(command.type)
}
export const chatInputPreviewSchema = z.discriminatedUnion('type', [
  send.safeExtend({ speakerId: id.optional() }), generate.extend({ speakerId: id.optional() }), ...followUpCommands,
])
export type ChatInputPreviewQuery = z.infer<typeof chatInputPreviewSchema>
export type ChatInputPreview = { ok: false; error: string } | {
  ok: true; speakerId: string; scope: 'draft' | 'saved' | 'replacement' | 'continuation'; window: ContextWindowInfo; modelName: string; total: number
  budget?: ContextBudget | null
  automatic?: boolean
  processing?: string[]
  sources: InputSource[]; excluded: { id: string; title: string; reason: string }[]
  messages: Pick<InputMessage, 'role' | 'content'>[]
}
const memberIds = z.array(id).min(1).refine(ids => new Set(ids).size === ids.length, '成员不能重复')
const presetRef = z.strictObject({ id: presetIdSchema, revision: version }).nullable()
const libraryTags = z.array(z.string().trim().min(1).max(40)).min(1)
const libraryAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), name: z.string().trim().max(80) }),
  z.strictObject({ kind: z.literal('addTags'), tags: libraryTags }),
  z.strictObject({ kind: z.literal('removeTags'), tags: libraryTags }),
  z.strictObject({ kind: z.literal('sidebar'), value: z.enum(['auto', 'show', 'hide']) }),
  z.strictObject({ kind: z.literal('makeGeneral'), sceneId: id }),
  z.strictObject({ kind: z.literal('makeExclusive'), sceneId: id, revision: version, previousSceneId: id.nullable() }),
])
export type LibraryAction = z.infer<typeof libraryAction>
export const chatCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('entity.organize'), ids: memberIds, action: libraryAction }),
  z.strictObject({ type: z.literal('entity.scene'), name, sceneId: id, revision: version,
    source: z.union([z.strictObject({ preset: presetRef }), z.strictObject({ file: entityFileSchema })]) }),
  z.strictObject({ type: z.literal('scene.import'), file: sceneFileSchema, confirmedMissingBookIds: worldBookIds.optional(), modelProfileId: id.optional() }),
  z.strictObject({ type: z.literal('scene.create'), memberIds, name: z.string().trim().max(120), background: text, options: sceneOptionsSchema.optional() }),
  z.strictObject({ type: z.literal('scene.save'), id, revision: version, memberIds, name: z.string().trim().max(120), background: text, options: sceneOptionsSchema.optional() }),
  z.strictObject({ type: z.literal('scene.delete'), id, revision: version, confirmedSessionIds: z.array(id).optional(),
    confirmedExclusiveRevisions: z.record(id, version.nullable()), keepExclusiveEntities: z.boolean().optional() }),
  z.strictObject({ type: z.literal('scene.session'), sceneId: id, memberIds: memberIds.optional(), title: sessionTitleSchema.optional(), situation: text.optional(), asInitial: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('session.members'), ...sessionTarget, memberIds, history: historyAccessSchema.optional(), situation: text.optional() }),
  z.strictObject({ type: z.literal('session.speaker'), ...sessionTarget, speakerId: id.nullable() }),
  z.strictObject({ type: z.literal('scene.auto-reply'), ...sessionTarget }),
  z.strictObject({ type: z.literal('scene.stop-turn'), sessionId: id, activityId: id }),
  z.object({ type: z.literal('entity.create'), name, presetId: presetIdSchema.nullable() }).strict(),
  z.object({ type: z.literal('entity.start'), name, preset: presetRef, modelProfileId: modelSelectionSchema, userPersonaId: id.nullable() }).strict(),
  z.strictObject({ type: z.literal('entity.import'), name, file: entityFileSchema, modelProfileId: modelSelectionSchema, userPersonaId: id.nullable() }),
  z.object({ type: z.literal('module.select-resources'), ...memberTarget, instanceId: id, resourceIds: worldBookIds.nullable() }).strict(),
  z.object({ type: z.literal('preset.save'), id: presetIdSchema.nullable(), revision: z.number().int().nonnegative(), content: presetContentSchema }).strict(),
  z.object({ type: z.literal('preset.copy'), id: presetIdSchema, revision: version, name }).strict(),
  z.object({ type: z.literal('preset.delete'), id: presetIdSchema, revision: version }).strict(),
  z.object({ type: z.literal('preset.from-entity'), entityId: id, entityRevision: version, name, description: z.string().max(2000) }).strict(),
  z.object({ type: z.literal('entity.save'), id, revision: version, name, instances: z.array(instanceSchema), confirmedRemovedIds: z.array(id), confirmedSessionIds: z.array(id), imageLibrary: imageLibrarySchema.optional(), appearance: entityAppearanceSchema.optional(), replyDisplayMode: replyDisplayModeSchema.optional() }).strict(),
  z.strictObject({ type: z.literal('scene.pin'), id, pinned: z.boolean() }),
  z.object({ type: z.literal('entity.pin'), id, pinned: z.boolean() }).strict(),
  z.object({ type: z.literal('entity.delete'), id, revision: version, confirmedSessionIds: z.array(id) }).strict(),
  z.strictObject({ type: z.literal('guide.reset'), guideEntityId: id.nullable() }),
  z.strictObject({ type: z.literal('guide.open'), resumeSessionId: id.optional(), fresh: z.literal(true).optional(), modelProfileId: id.optional() })
    .refine((value) => !(value.resumeSessionId && (value.fresh || value.modelProfileId)), '指定恢复会话时不能同时请求新建空白会话'),
  z.object({ type: z.literal('session.create'), entityId: id, title: name.optional(), asInitial: z.literal(true).optional(), modelProfileId: id.optional() }).strict(),
  z.strictObject({ type: z.literal('session.initial'), ...sessionTarget, title: sessionTitleSchema.optional(), replace: z.strictObject({ id, revision: version }).optional() }),
  z.strictObject({ type: z.literal('initial.manage'), ownerId: id, id, revision: version, action: initialActionSchema }),
  z.strictObject({ type: z.literal('session.fork'), ...sessionTarget, messageId: id.nullable() }),
  z.object({ type: z.literal('session.rename'), sessionId: id, title: sessionTitleSchema }).strict(),
  z.object({ type: z.literal('session.generate-title'), sessionId: id }).strict(),
  z.strictObject({ type: z.literal('session.visit'), sessionId: id }),
  z.object({ type: z.literal('session.delete'), ...sessionTarget }).strict(),
  z.strictObject({ type: z.literal('character-profile.add'), profile: characterProfileSchema }),
  z.object({ type: z.literal('global.save'), config: globalConfigurationSchema,
    modelReassignment: z.object({ modelProfileId: id, sessionIds: z.array(id).min(1) }).strict().optional(),
  }).strict(),
  z.object({ type: z.literal('connection.key'), connectionId: id, key: z.string().trim().max(4096) }).strict(),
  z.object({ type: z.literal('connection.chatgpt'), connectionId: id, action: z.enum(['login', 'cancel', 'disconnect']) }).strict(),
  z.strictObject({ type: z.literal('session.model'), ...sessionTarget, modelProfileId: id }),
  z.strictObject({ type: z.literal('session.thinking'), ...sessionTarget, modelProfileId: id, level: sessionThinkingLevelSchema.nullable() }),
  z.strictObject({ type: z.literal('session.display'), ...sessionTarget, mode: replyDisplayModeSchema.nullable(), readingLayout: readingLayoutSchema.nullable().optional() }),
  z.strictObject({
    type: z.literal('session.settings'), ...sessionTarget, settings: sessionSettingsSchema,
    scene: z.strictObject({ memberIds, situation: text, history: historyAccessSchema.optional() }).optional(),
    member: z.strictObject({
      id, customMacros: customMacrosSchema.optional(),
      books: z.strictObject({ instanceId: id, resourceIds: worldBookIds.nullable() }).optional(),
    }).optional(),
  }),
  z.object({ type: z.literal('module.include'), ...memberTarget, instanceId: id, mode: moduleModeSchema.optional() }).strict(),
  z.object({ type: z.literal('module.state'), ...memberTarget, instanceId: id, stepId: id.optional(), state: z.enum(['default', 'enabled', 'disabled']) }).strict(),
  z.strictObject({ type: z.literal('custom-macros.save'), ...memberTarget, values: customMacrosSchema }),
  z.object({ type: z.literal('entry.save'), ...memberTarget, entryId: id, enabled: z.boolean(), override: text.nullable(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('variable.save'), ...memberTarget, instanceId: id, name: variableNameSchema, value: z.string().max(120).nullable() }).strict(),
  z.object({ type: z.literal('entry.move'), ...memberTarget, entryId: id, direction: z.enum(['up', 'down']) }).strict(),
  z.object({ type: z.literal('entry.state'), ...memberTarget, entryId: id, enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('entry.reset'), ...memberTarget, entryId: id, field: z.enum(['content', 'placement', 'participation', 'template']) }).strict(),
  z.object({ type: z.literal('custom.create'), ...memberTarget, name, text, enabled: z.boolean(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('custom.save'), ...memberTarget, entryId: id, name, text, enabled: z.boolean(), mode: moduleModeSchema, template: z.boolean().optional(), customMacros: customMacrosSchema.optional() }).strict(),
  z.object({ type: z.literal('custom.delete'), ...memberTarget, entryId: id }).strict(),
  z.strictObject({ type: z.literal('compression.cleanTools'), ...sessionTarget, groupIds: z.array(id).min(1) }),
  z.strictObject({ type: z.literal('compression.configure'), ...sessionTarget, settings: compressionSettingsSchema, protectedIds: z.array(id) }),
  z.strictObject({ type: z.literal('compression.generate'), ...sessionTarget, jobId: id, archiveId: id.optional(), throughMessageId: id.optional() })
    .refine(value => !value.archiveId || !value.throughMessageId, '不能同时指定历史摘要和压缩范围'),
  z.strictObject({ type: z.literal('compression.cancel'), jobId: id }),
  z.strictObject({ type: z.literal('compression.apply'), ...sessionTarget, jobId: id, texts: z.array(text).min(1) }),
  z.strictObject({ type: z.literal('compression.edit'), ...sessionTarget, archiveId: id, text: text.trim().min(1).nullable() }),
  z.strictObject({ type: z.literal('context.participation'), ...sessionTarget, messageIds: z.array(id), groupIds: z.array(id), enabled: z.boolean() })
    .refine(({ messageIds, groupIds }) => messageIds.length + groupIds.length > 0, '请选择要整理的消息或工具历史'),
  z.object({ type: z.literal('message.save'), ...sessionTarget, messageId: id, text, role: z.enum(['user', 'assistant', 'system']), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('message.insert'), ...sessionTarget, text, role: z.enum(['user', 'assistant']), speakerId: id.optional() }).strict(),
  z.object({ type: z.literal('message.version'), ...sessionTarget, messageId: id, runId: id }).strict(),
  z.object({ type: z.literal('message.greeting'), ...sessionTarget, messageId: id, index: z.number().int().nonnegative() }).strict(),
  z.strictObject({ type: z.literal('execution.dismiss'), sessionId: id, runId: id }),
  z.object({ type: z.literal('message.delete'), ...sessionTarget, messageId: id }).strict(),
  z.strictObject({ type: z.literal('message.deleteAfter'), ...sessionTarget, messageId: id }),
  z.object({ type: z.literal('message.move'), ...sessionTarget, messageId: id, direction: z.enum(['up', 'down']) }).strict(),
  z.strictObject({ type: z.literal('table.preview'), config: tableSchema }),
  z.strictObject({ type: z.literal('table.page'), ...memberTarget, instanceId: id, search: z.string().max(200), offset: z.int().nonnegative(), archived: z.boolean() }),
  z.strictObject({ type: z.literal('table.save'), ...memberTarget, instanceId: id, revision: z.int().nonnegative(), rowId: id.optional(), values: cellsSchema, archived: z.boolean() }),
  z.object({ type: z.literal('memory.save'), ...sessionTarget, instanceId: id, revision: version, entry: memoryEntrySchema, create: z.boolean() }).strict(),
  z.object({ type: z.literal('memory.delete'), ...sessionTarget, instanceId: id, revision: version, key: memoryKey }).strict(),
  z.object({ type: z.literal('memory.read-only'), ...memberTarget, instanceId: id, readOnly: z.boolean() }).strict(),
  z.object({ type: z.literal('status.edit'), ...memberTarget, instanceId: id, groupId: id, changes: statusChangesSchema }).strict(),
  z.strictObject({ type: z.literal('dice.edit'), ...sessionTarget, instanceId: id, entityRevision: version, sheet: sheetSchema }),
  z.strictObject({ type: z.literal('dice.roll'), ...sessionTarget, instanceId: id, entityRevision: version, check: checkSchema }),
  z.strictObject({ type: z.literal('status.action'), ...memberTarget, diceId: id.optional(), instanceId: id, groupId: id, actionId: statusActionIdSchema, runId: id.optional(), globalRevision: version, entityRevision: version }),
  z.strictObject({ type: z.literal('processing.recover'), ...sessionTarget, runId: id, action: z.enum(['retry', 'adopt']) }),
  z.object({ type: z.literal('status.retry'), ...sessionTarget, runId: id, instanceId: id.optional() }).strict(),
  z.object({ type: z.literal('status.skip'), ...sessionTarget, runId: id, instanceId: id.optional() }).strict(),
  ...runCommands,
  z.object({ type: z.literal('stop'), sessionId: id, runId: id }).strict(),
  z.strictObject({ type: z.literal('tool.approve'), sessionId: id, runId: id, callId: z.string().min(1).max(256), approvalId: id,
    decision: z.union([z.enum(['once', 'deny', 'deny-run']), z.strictObject({ duration: z.enum(['run', 'session', 'entity']), range: z.enum(['resource', 'all']) })]),
    denialReason: z.string().trim().optional(), imageChoice: id.optional(), targetChoice: z.string().min(1).max(256).optional(),
    textEdits: z.record(z.string().max(120), z.string().max(100_000)).optional(),
  }),
  z.object({ type: z.literal('tool.state'), ...memberTarget, key: z.string().length(64), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('tool.revoke'), sessionId: id, grantId: id.optional() }).strict(),
  z.object({ type: z.literal('tool.group'), ...memberTarget, groupId: id, enabled: z.boolean(), beforeMessageId: id.nullable() }).strict(),
  z.object({ type: z.literal('tool.group.delete'), ...sessionTarget, groupId: id }).strict(),
  z.object({ type: z.literal('search.key'), provider: z.enum(['tavily', 'exa']), key: z.string().trim().max(4096) }).strict(),
])
export const chatHistorySchema = z.object({ sessionId: id, before: id.nullable() }).strict()
export type ChatHistoryQuery = z.infer<typeof chatHistorySchema>
export interface RunPage { runs: RunRecord[]; next: string | null }
export interface HistoryIndex { runs: (RunSummary & { sequences: number[] })[]; next: string | null }
export type ChatCommand = z.infer<typeof chatCommandSchema>
export type ToolApprovalCommand = Extract<ChatCommand, { type: 'tool.approve' }>
export type ChatResult = { kind: 'table.preview'; views: { name: string; result: TablePage | import('./entity-content').ContentResult }[] }
  | { kind: 'table'; page: TablePage } | { kind: 'compression'; archives: HistoryArchive[]; before: number; after: number } | { kind: 'settings'; version: number } | { kind: 'entity' | 'run' | 'preset'; id: string }
  | { kind: 'session'; id: string; sceneId?: string; initialId?: string }
  | { kind: 'dice'; record: DiceRecord; replyIssue?: string }
  | { kind: 'status-action'; replyIssue: string } | { kind: 'draft'; text: string } | { kind: 'done'; entryId?: string; initialId?: string }
export type ToolUpdate<Call = ToolCallRecord, Group = ToolGroup> =
  | { kind: 'call'; call: Call; grant?: ToolGrant; refresh?: true }
  | { kind: 'step'; step: RunStep }
  | { kind: 'group'; group: Group }
export type WorkspaceEvent = ChatEvent<ToolUpdate<ToolCallView, ToolGroupView>>
export type ChatEvent<Update = ToolUpdate> = ({ type: 'progress'; sessionId: string; runId: string } & RunProgress)
  | { type: 'finished'; sessionId: string; runId: string; replySaved: boolean }
  | { type: 'tools'; sessionId: string; runId: string; awaitingApproval: boolean; hasRunGrant: boolean; update: Update }
  | { type: 'tool.approval'; sessionId: string; runId: string; callId: string; approvalId: string; pending: boolean }
  | { type: 'memory.notice' | 'session.fork.notice'; sessionId: string; message: string }
  | { type: 'status.changed' | 'resources.changed'; sessionId: string }
  | { type: 'processing.changed'; sessionId: string; detailOnly?: boolean }
  | { type: 'scene.turn.changed'; sessionId: string; notice?: string }
  | { type: 'session.title' | 'session.open' | 'session.deleted' | 'history.changed'; sessionId: string }
  | { type: 'context.tokens' }
  | { type: 'context.usage'; sessionId: string; pendingId: string; estimate: { total: number; tokensBySource: Record<string, number> } | null }
export type StorageDirectory = 'config' | 'data' | 'state' | 'cache' | 'legacy'
export type CacheKind = 'tokenizers' | 'electron' | 'orphan-images' | 'database'
export type UsageCategory = 'records' | 'images' | 'sessions' | 'cache' | 'resources' | 'system'
export interface UsageItem { label: string; bytes: number; directory: StorageDirectory; estimated?: boolean; clean?: CacheKind }
export interface StorageUsage {
  databaseBytes: number
  protectedOrphanCount: number
  orphanImageIds: string[]
  directories: Record<StorageDirectory, string>
  groups: { id: UsageCategory; bytes: number; items: UsageItem[] }[]
  total: number
}
export type DraftPreview = WorldBookPreview & { budget?: ContextBudget | null }
export interface ChatApi {
  copyText: (text: string) => Promise<void>
  exportNative: (file: NativeExportRequest) => Promise<boolean>
  storageUsage: (protectedImageIds?: string[]) => Promise<StorageUsage>
  openStorageDirectory: (directory: StorageDirectory) => Promise<void>
  clearStorageCache: (kind: CacheKind, images?: { protectedIds: string[]; confirmedIds: string[] }) => Promise<void>
  configConflicts: () => Promise<import('../storage/config-files').ConfigPublicationConflict[]>
  resolveConfigConflict: (jobId: number, resolution: import('../storage/config-files').ConfigConflictResolution) => Promise<{ backupPath?: string }>
  processingDetail: (sessionId: string, runId: string) => Promise<ProcessingDetail>
  trialProcessor: (jobId: string, request: ProcessingTrial) => Promise<ProcessingAttempt>
  trialFlow: (jobId: string, request: FlowTrial, progress?: (update: FlowTrialProgress) => void) => Promise<ProcessingDetail>
  cancelProcessorTrial: (jobId: string) => Promise<void>
  previewEntityContent: (draft: import('./entity-content').ContentDraft, refs: import('./entity-content').ContentRef[], selections?: readonly import('./entity-content').AutomaticResource[]) => Promise<import('./entity-content').ContentPreview>
  statusDesignCharacters: () => Promise<StatusDesignCharacter[]>
  designStatusPanel: (jobId: string, request: StatusDesignRequest) => Promise<StatusPanel>
  cancelStatusDesign: (jobId: string) => Promise<void>
  processRegex: (request: RegexRequest) => Promise<RegexResult[]>
  stopRegexProcessing: () => Promise<void>
  importWorldBook: (name: string, bytes: ArrayBuffer) => Promise<WorldBook>
  importPreset: (name: string, bytes: ArrayBuffer, options?: PresetImportOptions) => Promise<PresetImportPreview>
  load: (sessionId: string | null) => Promise<FullChatState>
  workspace: (sessionId: string | null, deferUsage?: boolean) => Promise<ChatState>
  toolCall: (sessionId: string, runId: string, callId: string) => Promise<ToolCallRecord>
  toolMessages: (sessionId: string, groupIds: string[]) => Promise<Record<string, ToolGroup['messages']>>
  command: (command: ChatCommand) => Promise<ChatResult>
  history: (query: ChatHistoryQuery) => Promise<RunPage>
  historyIndex: (query: ChatHistoryQuery) => Promise<HistoryIndex>
  historyInput: (sessionId: string, runId: string) => Promise<string>
  historyRequest: (sessionId: string, runId: string, sequence: number) => Promise<RequestSnapshot>
  previewInput: (query: ChatInputPreviewQuery) => Promise<ChatInputPreview>
  previewDraft: (query: ChatInputPreviewQuery) => Promise<DraftPreview>
  connectionModels: (connectionId: string, jobId?: string) => Promise<AvailableModel[]>
  initialConnectionModels: (connectionId: string, jobId: string) => Promise<{ source: 'builtin' | 'service'; models: AvailableModel[] }>
  testConnection: (connection: GlobalConnection, jobId: string) => Promise<number>
  testModel: (profileId: string, revision: number, jobId: string) => Promise<string>
  cancelModelRequest: (jobId: string) => Promise<void>
  credentialStorage: () => Promise<string | null>
  modelOutputLimits: () => Promise<ModelOutputLimits>
  modelCapabilities: (connectionId: string, provider: ProviderSettings) => Promise<AutomaticModelCapabilities>
  pickEntityFile: () => Promise<{ name: string; bytes: Uint8Array } | null>
  pickDirectory: (currentPath?: string | null) => Promise<string | null>
  subscribe: (callback: (event: WorkspaceEvent) => void) => () => void
}
export const chatLoadSchema = id.nullable()
export const connectionModelsSchema = id
export const pickDirectorySchema = z.string().trim().max(4096).nullable().optional()
