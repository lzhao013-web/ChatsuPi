import { currentResources, contentRefKey, type AutomaticResource, type ContentDraft, type ContentPreview, type ContentRef } from '../contracts/entity-content'
import { ProcessingStore } from '../storage/processing-store'
import { configSchemaFor, type ProcessingAttempt, type ProcessingTrial } from '../contracts/processing'
import { planLine, trialStep } from './processing'
import { Scenes, memberContext } from './scenes'
import { SceneTurns, shouldChooseSpeaker } from './scene-turns'
import { executeOnce } from '../pi/execute'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { describeInput, estimateInput } from '../context/input-preview'
import { builtinTextCounter, type SelectTokenCounter, type TokenCounterScope } from '../context/token-count'
import { resolveContextWindow } from '../pi/model-catalog'
import { imageInputIssue } from '../pi/messages'
import { resolveChatModel, resolveThinkingCapability, thinkingIssue } from '../pi/models'
import { isAbsolute, parse, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import { conversationRows } from '../contracts/conversation-rows'
import type { ModuleInstance, ModuleMode, ChatCommand, ChatEvent, ChatInputPreview, ChatInputPreviewQuery, ChatResult, ChatState, Entity, MessageEntry, Session } from '../contracts/chat'
import type { ModelSettings, ProviderSettings } from '../contracts/model'
import { entriesFor, resolveContext } from '../context/compile'
import { sceneDraftSources } from '../context/scene-draft'
import { sceneDraftSystemPrompt, type ImageTarget, type SceneDraft, type SceneDraftSources } from '../contracts/illustration'
import { readSessionContext } from './session-view'
import { describeWorldBookActivity } from '../context/world-book-activity'
import type { WorldBookPreview } from '../contracts/world-books'
import { updateContext } from '../context/edit'
import { ToolError, type ModuleRegistry, type PreparedToolChange } from '../modules/registry'
import type { GlobalPreset, ModuleTemplate } from '../contracts/presets'
import { unpackEntityImages } from '../contracts/exchange'
import { instantiatePreset } from '../modules/presets'
import { PresetStore } from '../storage/preset-store'
import { replyPublications } from './reply-publications'
import { resourceScope, SessionPresentation } from './resource-presentation'
import { IllustrationStore } from '../storage/illustrations'
import { ChatStore } from '../storage/chat-store'
import { SpeechStore } from '../storage/speech'
import { RunService, type PrepareModel } from './runs'
import { appendMessage, prepareRunInput } from './run-input'
import { canRetry, continuationTarget, replacementTarget } from './operations'
import { checkpoint } from './checkpoint'
import { initializeMessages } from './initialize'
import { selectInitialGreeting, selectReplyVersion } from './reply-versions'
import { SessionTitles } from './session-titles'
import { forkSession } from './session-fork'
import { MemoryStore, memoryBookId } from '../storage/memory-store'
import { sessionModules } from './session-modules'
import { formatMemoryNotice, planMemorySync, runMemoryChanges, memoryWriteMessageIds } from './memory-sync'
import { ToolStore } from '../storage/tool-store'
import { resolveTools } from './tools'
import { toolPreferenceKey, type SearchProvider } from '../contracts/tools'
import { emptyModuleScope, resolveSessionSettings, normalizeSessionSettings, connectionProvider, withSessionThinkingOverride, sessionThinkingOverride, type SessionSettings, type GlobalConfiguration } from '../contracts/configuration'
import type { ConfigFiles } from '../storage/config-files'

import { StatusStore } from '../storage/status-store'
import { describeStatusAutomaticResources, statusResourcePresentation, resolvePanelContent, actionStartsReply, applyStatusChanges, evaluateStatusAction, preserveStatusActionPermissions, statusActionEffect, statusActionEvent, statusFieldEvolution, statusStateKey, statusPanelConfigVersion, statusStyleEntry, inspectStatusStyle, statusValues, statusPanelBindingSchema, statusPanelLibrarySchema, statusValidationMessage, type StatusAssembly, type StatusAssemblyTarget, type StatusPanel, type StatusPanelGroup, type StatusDesignRequest, type StatusPreviewRequest, type RenderStatusPreview } from '../contracts/status-panel'
import { panelResourceReceiver, sessionStatus } from './status-panel'
import { designStatusPanel } from './status-design'
import { statusDesignCharacter } from './status-design-characters'

interface Dependencies {
  registry: ModuleRegistry; presets: GlobalPreset[]; guideModules: () => ModuleTemplate[]; configs: ConfigFiles
  catalog: { id: string; name: string }[]; prepare: PrepareModel
  validateModel: (settings: ModelSettings) => void
  readMessageImage: (id: string) => ImageContent
  restoreEntityImages: (images: Record<string, string>) => void
  fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>
  selectTokenCounter?: SelectTokenCounter
  credentials: { has: (provider: ProviderSettings, connectionId: string) => boolean; save: (provider: ProviderSettings, key: string, connectionId: string) => void }
  searchCredentials: { has: (provider: SearchProvider) => boolean; save: (provider: SearchProvider, key: string) => void }
  emit: (event: ChatEvent) => void; onFatal: () => void
}
const sameIds = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id) => b.includes(id)) && new Set(a).size === a.length
function move<T>(items: T[], index: number, direction: 'up' | 'down'): void {
  const target = index + (direction === 'up' ? -1 : 1)
  if (index < 0 || target < 0 || target >= items.length) throw new Error('无法越过列表边界')
  ;[items[index], items[target]] = [items[target], items[index]]
}

export function validateStatusPanelDesigns(previous: StatusPanelGroup[], next: StatusPanelGroup[]): void {
  for (const group of next) {
    for (const style of group.styles) {
      const entry = statusStyleEntry(previous, style.id)
      // 旧样式不参与运行，但原样保留的设置不能阻止其他面板保存。
      if (entry && isDeepStrictEqual(style, entry.style) && !inspectStatusStyle(entry).success) continue
      const checked = inspectStatusStyle({ group, style })
      if (!checked.success) throw new ToolError(`状态面板「${style.name}」：${statusValidationMessage(checked.error)}`)
    }
  }
}

export class ChatService {
  private readonly scenes: Scenes
  private readonly sceneTurns: SceneTurns
  private readonly store: ChatStore
  private readonly runs: RunService
  private readonly memory: MemoryStore
  private readonly titles: SessionTitles
  private readonly tools: ToolStore
  private readonly status: StatusStore
  private readonly trials = new Map<string, { controller: AbortController; done: Promise<ProcessingAttempt> }>()
  private readonly statusDesigns = new Map<string, { controller: AbortController; done: Promise<import('../contracts/status-panel').StatusPanel> }>()
  private readonly presets: PresetStore
  constructor(db: Database.Database, private readonly dependencies: Dependencies) {
    this.memory = new MemoryStore(db)
    this.store = new ChatStore(db, dependencies.configs)
    this.scenes = new Scenes(this.store,dependencies.registry,(e,id) => this.seedMemory(e.instances,e.id,id))
    this.presets = new PresetStore(this.store, dependencies.registry, db, dependencies.presets)
    this.tools = new ToolStore(db)
    this.status = new StatusStore(db)
    this.titles = new SessionTitles(this.store, dependencies.prepare, dependencies.emit, dependencies.onFatal)
    this.runs = new RunService(this.store, dependencies.registry, dependencies.prepare, dependencies.emit, dependencies.onFatal, (id) => this.titles.afterReply(id), dependencies.readMessageImage, dependencies.fetchImage)
    this.sceneTurns = new SceneTurns(this.store, this.scenes, this.runs, dependencies.prepare, dependencies.emit)
    this.store.transaction(() => { if (!this.store.guide()) this.createGuide(dependencies.configs.global()) })
  }
  private counter(scope: TokenCounterScope): Parameters<typeof estimateInput>[2] {
    const select = this.dependencies.selectTokenCounter
    return select ? (input) => select(input, scope) : () => ({ countText: builtinTextCounter(scope.modelId) })
  }
  async load(sessionId: string | null, memberId?: string): Promise<ChatState> {
    this.dependencies.configs.flush()
    const global = this.dependencies.configs.global()
    const presets = this.dependencies.configs.presets().presets.map((preset) => ({ ...preset, modules: preset.modules.map((item) => this.dependencies.registry.normalize(item)) }))
    const { entities, unavailableEntities } = this.store.entityCatalog()
    const active = this.runs.list()
    const session = sessionId ? this.settingsSession(sessionId, memberId) : null
    const entity = session && entities.find((item) => item.id === session.entityId)
    const resolved = entity && session ? resolveSessionSettings(global, session.settings) : null
    const scoped = entity && resolved ? this.dependencies.registry.forSession(resolved.scope).forInstances(entity.instances) : this.dependencies.registry.forGlobal(global)
    const modelThinking = Object.fromEntries(global.models.map((item) => {
      const connection = global.connections.find((entry) => entry.id === item.connectionId)!
      return [item.id, resolveThinkingCapability({
        provider: connectionProvider(connection, item.modelId), maxTokens: item.maxTokens, temperature: item.temperature,
        ...(item.thinkingLevel === undefined ? {} : { thinkingLevel: item.thinkingLevel }),
        ...(item.capabilities ? { capabilities: item.capabilities } : {}),
      })]
    }))
    const catalog = {
      guideEntityId: this.store.guide()?.entityId ?? null,
      scenes:this.store.scenes.groups(),global, presets, unavailableEntities, modelThinking, models: this.dependencies.catalog, modules: scoped.list(),
      entities: entities.map((item) => ({ ...item, instances: item.instances.map((instance) => scoped.normalize(instance)) })),
      presetIssues: Object.fromEntries(presets.map((preset) => [preset.id, scoped.issues(instantiatePreset(preset))])),
      pinnedEntityIds: this.store.pinnedEntityIds(), sessions: this.store.sessions(), active, generatingTitles: this.titles.generating(),
      sceneTurn: sessionId === null ? null : this.sceneTurns.activity(sessionId),
      connectionCredentials: Object.fromEntries(global.connections.map((connection) => [connection.id, this.dependencies.credentials.has(connectionProvider(connection, 'credential'), connection.id)])),
      searchCredentials: { tavily: this.dependencies.searchCredentials.has('tavily'), exa: this.dependencies.searchCredentials.has('exa') },
    }
    if (!session || !entity || !resolved) return { ...catalog,
      ...(session ? { selection: 'unavailable', unavailableSessionEntityId: session.entityId } as const : { selection: 'none', unavailableSessionEntityId: null } as const),
      session: null, currentEntity: null, sessionModel: null, sessionThinking: null, hasCredential: false, contextUsage: null, preview: null,
      generation: { regenerate: null, continue: null, retry: null, resume: null }, worldBookPreview: null, statusPanel: null, moduleIssues: {}, replyRegex: { rules: [], issue: null },
      illustrations: [], tools: [], toolCalls: [], toolGroups: [], toolGrants: [], executions: [], runSteps: [], memoryBooks: [], memoryWriteMessageIds: [],
    }
    const executions = this.store.executions(session.id), latest = executions.at(-1)
    const publications = replyPublications(this.store, session.id, executions)
    const illustrations = new IllustrationStore(this.store.db), illustrationResources = illustrations.resources(session.id)
    const presentation = new SessionPresentation()
    const scopeMember = (member: Entity, view: Session, base: ModuleRegistry) => {
      const includes = resourceScope(member, view.context, view.messages)
      const result = sessionModules(this.memory, this.status, base, member, view, { replies: publications.filter(includes), illustrations: illustrationResources, settling: this.runs.settling(view.id) })
      if (!session.scene || session.scene.memberIds.includes(member.id)) {
        const panel = result.panel?.view
        presentation.addMember(member, view.context, result.registry, includes, panel && new Map([[panel.instanceId, panelResourceReceiver(panel)]]))
      }
      return result
    }
    const { books, registry, shared, panel } = scopeMember(entity, session, scoped)
    this.scenes.rules(session)
    const publicMessages = session.scene ? session.context.entries.filter(({ source }) => source.kind === 'message') : []
    const memberViews: ChatState['memberViews'] = session.scene && Object.fromEntries(Object.keys(session.scene.rulesBySpeaker ?? {}).filter(id => entities.some(e => e.id === id)).map(id => {
      const context = this.store.scenes.context(session.id, id)!, member = entities.find(e => e.id === id)!
      const memberSession = { ...session, entityId: id, context: { ...context, entries: [...context.entries, ...publicMessages] } }
      const memberPanel = id === session.entityId ? panel : scopeMember(member, memberSession, this.dependencies.registry.forSession(resolved.scope)).panel
      return [id, { context, rules: session.scene!.rulesBySpeaker![id], panel: memberPanel?.view ?? null }]
    }))
    const groups = this.tools.contextGroups(session.id,session.scene && entity.id)
    const { moduleIssues, replyRegex, tools, entries, messageEntries, preview } = await readSessionContext(entity, session, registry, shared, groups, global.operationTimeouts?.regex)
    const target = replacementTarget(session), continuation = continuationTarget(session)
    const toolCalls = this.tools.calls(session.id)
    const retained = latest && canRetry(latest) ? checkpoint(session, executions, latest,
      session.scene && latest.speakerId !== entity.id ? this.tools.groups(session.id) : groups, toolCalls) : null
    const estimatedInputTokens = preview.ok ? estimateInput(preview.value, tools.filter((tool) => tool.enabled && !tool.issue && !tool.afterReply), this.counter({
      modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
    })) : null
    return { ...catalog, memberViews, selection: 'session', unavailableSessionEntityId: null, messageEntries,
      session: { ...session, context: { ...session.context, entries } }, currentEntity: catalog.entities.find((item) => item.id === entity.id)!,
      sessionModel: resolved.model, hasCredential: this.dependencies.credentials.has(resolved.model.provider, resolved.connection.id),
      sessionThinking: { capability: modelThinking[resolved.profile.id], modelDefault: resolved.profile.thinkingLevel ?? null,
        sessionOverride: sessionThinkingOverride(session.settings) ?? null, effective: resolved.model.thinkingLevel ?? null, issue: thinkingIssue(resolved.model) },
      preview, contextUsage: { ...resolveContextWindow(resolved.model), estimatedInputTokens },
      generation: { regenerate: target ? { messageId: target } : null, continue: continuation ? { messageId: continuation } : null,
        retry: latest && canRetry(latest) ? { runId: latest.id, result: latest.result } : null,
        resume: latest && retained ? { runId: latest.id, result: latest.result, issue: retained.issue } : null },
      worldBookPreview: preview.ok ? { ok: true, books: describeWorldBookActivity(preview.value, session, global.worldBooks ?? [], null) } : { ok: false, error: preview.error },
      moduleIssues, replyRegex, tools, executions, dismissedRunIds: this.store.dismissedRunIds(session.id), statusPanel: panel?.view ?? null,
      memoryWriteMessageIds: memoryWriteMessageIds(session, executions, toolCalls), memoryBooks: books.map(({ instanceId, scope, name, revision, entries, id }) => ({ instanceId, scope, name, revision, entries, lockedBy: this.runs.memoryOwner(id) })),
      ...presentation.distribute(publications), illustrations: illustrations.list(session.id), toolCalls, toolGroups: groups,
      toolGrants: [...this.tools.grants(session.id), ...(session.scene ? [] : this.tools.entityGrants(entity.id))], runSteps: this.tools.steps(session.id),
    }
  }
  private async compileInputPreview(query: ChatInputPreviewQuery) {
    const session = this.scenes.input(this.session(query.sessionId, query.version),query)
    const entity = this.store.entity(session.entityId)
    const input = prepareRunInput(this.store, this.dependencies.registry, entity, session, query, null)
    return { ...input, entity, session, draftId: input.user?.id ?? null, compiled: await input.compile() }
  }
  async sceneDraftSources(target: ImageTarget): Promise<SceneDraftSources> {
    const session = this.store.forMessage(this.session(target.sessionId, target.version),target.messageId)
    this.scenes.rules(session)
    const entity = this.store.entity(session.entityId), global = this.store.configs.global()
    if (entity.revision !== target.entityRevision || global.revision !== target.globalRevision) throw new Error('设置已变化，请重新打开绘图面板。')
    const end = session.messages.findIndex(message => message.id === target.messageId)
    if (end < 0) throw new Error('所选消息已删除')
    session.messages = session.messages.slice(0, end + 1)
    const ids = new Set(session.messages.map(message => message.id))
    session.context.entries = session.context.entries.filter(entry => entry.source.kind === 'message' && ids.has(entry.source.messageId))
    // 只解析对话来源。保留当前的上下文正则，不加载世界书、记忆和工具历史。
    const registry = this.dependencies.registry
    const dialogueEntity = { ...entity, instances: entity.instances.filter(instance => registry.resourceField(instance) === undefined) }
    return sceneDraftSources(session, await resolveContext(dialogueEntity, session, registry, undefined, undefined, global.operationTimeouts?.regex))
  }
  async describeScene(target: ImageTarget, input: SceneDraft, signal: AbortSignal, options: { modelProfileId?: string; draftPrompt?: string; readReferenceImage: (id: string) => ImageContent }): Promise<string> {
    const session = this.session(target.sessionId, target.version), global = this.store.configs.global()
    const { modelProfileId, draftPrompt } = options
    if (modelProfileId && !global.models.some(p => p.id === modelProfileId)) throw new Error('所选画面描述模型已不存在，请重新选择。')
    const { model, connection, profile } = resolveSessionSettings(global, { ...session.settings, modelProfileId: modelProfileId ?? session.settings.modelProfileId })
    const prepared = this.dependencies.prepare(model, connection, session.id)
    const { references, sendReferenceImages, ...scene } = input
    const payload = JSON.stringify({ ...scene, references: references.map(({ name }, index) => ({ number: index + 1, name })) })
    let content: UserMessage['content'] = payload
    if (sendReferenceImages && references.length) {
      if (!prepared.model.input.includes('image')) {
        // 兼容接口和 Gemini 的模型描述目前声明为纯文本。用户本次主动选择图片输入时，交由目标接口验证模型能力。
        if (connection.kind !== 'openai-compatible' && connection.kind !== 'google-gemini' && connection.kind !== 'google-vertex') {
          throw new Error(`「${profile.name}」未声明支持图片输入。请选择其他描述模型，或取消同时发送图片。`)
        }
        prepared.model = { ...prepared.model, input: [...prepared.model.input, 'image'] }
      }
      content = [{ type: 'text', text: payload }, ...references.flatMap(({ id }, index) => [
        { type: 'text' as const, text: `图 ${index + 1}` }, options.readReferenceImage(id),
      ])]
    }
    const timestamp = Date.now()
    const result = await executeOnce({ ...prepared, signal, budget: { requestMilliseconds: global.runBudget?.requestMilliseconds }, messages: [
      { role: 'system', timestamp, content: sceneDraftSystemPrompt(draftPrompt) },
      { role: 'user', timestamp, content },
    ] })
    if (result.status === 'cancelled') throw new Error('画面描述拟写已停止，未提交绘图任务。')
    if (result.status !== 'succeeded' || !result.text.trim()) {
      const suggestion = typeof content === 'string' ? '可更换描述模型、稍后重试或手动填写。' : '请检查描述模型是否支持图片输入，或取消同时发送图片后重试。'
      throw new Error(`「${profile.name}」未能拟写画面描述，未提交绘图任务。${suggestion}`)
    }
    return result.text
  }
  processingDetail(sessionId: string, runId: string) {
    const detail = new ProcessingStore(this.store.db).detail(sessionId, runId)
    return { ...detail, requests: this.store.requests(runId) }
  }
  trialProcessor(jobId: string, request: ProcessingTrial) {
    if (this.trials.has(jobId)) throw new Error('试跑已开始')
    const { step } = configSchemaFor(request.stage).parse({ step: request.step }), global = this.store.configs.global()
    const { model, profile, connection } = resolveSessionSettings(global, { modelProfileId: step.model ?? request.modelId, userPersonaId: null, workspaceDirectory: null })
    const controller = new AbortController()
    const p = { step, id: jobId, name: '试跑此步', stage: request.stage, profileId: profile.id, modelName: `${profile.name} · ${profile.modelId}`, connectionName: connection.name, model, connection }
    const done = trialStep(p, request.sample, {
      sessionId: jobId, prepare: this.dependencies.prepare, signal: controller.signal, budget: global.runBudget, startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => {},
    }).finally(() => this.trials.delete(jobId))
    this.trials.set(jobId, { controller, done }); return done
  }
  cancelProcessorTrial(id: string) { this.trials.get(id)?.controller.abort() }
  private entityContentDefaults(global: GlobalConfiguration, draft: ContentDraft) {
    return this.dependencies.registry.forSession({ ...emptyModuleScope, worldBooks: global.worldBooks, statusPanels: global.statusPanels, characterProfiles: global.characterProfiles,
      userPersona: global.personas.find(p => p.id === global.defaultUserPersonaId) ?? null }).contentFor(draft)
  }
  previewEntityContent(draft: ContentDraft, refs: ContentRef[], selections: readonly AutomaticResource[] = []): ContentPreview {
    const reader = this.entityContentDefaults(this.store.configs.global(), draft)
    return { items: reader.list(), resources: currentResources(reader, selections), values: Object.fromEntries(refs.map(ref => [contentRefKey(ref), reader.read(ref)])) }
  }
  statusDesignCharacters() {
    this.dependencies.configs.flush()
    const global = this.dependencies.configs.global(), registry = this.dependencies.registry.forGlobal(global)
    return this.store.entityCatalog().entities.flatMap((entity) => entity.instances.flatMap((instance) => {
      const source = statusDesignCharacter(entity, instance, registry, global.revision)
      return source ? [source] : []
    }))
  }
  designStatusPanel(jobId: string, input: StatusDesignRequest, renderPreview?: RenderStatusPreview) {
    if (this.statusDesigns.has(jobId)) throw new Error('此状态面板设计已启动。')
    this.dependencies.configs.flush()
    const global = this.dependencies.configs.global()
    let material: string | undefined
    if (input.character) {
      const { entityId, instanceId, revision } = input.character
      const entity = this.store.entity(entityId)
      if (entity.revision !== revision) throw new Error('角色设定已更新，请刷新角色素材后重试。')
      const instance = entity.instances.find((item) => item.instanceId === instanceId)
      const source = instance && statusDesignCharacter(entity, instance, this.dependencies.registry.forGlobal(global), global.revision)
      if (!source) throw new Error('所选角色设定不可用，请重新选择。')
      if (source.target.globalRevision !== input.character.globalRevision) throw new Error('全局设置已更新，请重新打开角色素材后重试。')
      material = source.text
    }
    const { model, connection } = resolveSessionSettings(global, {
      modelProfileId: input.modelProfileId ?? global.defaultModelProfileId, userPersonaId: null, workspaceDirectory: null,
    })
    if (input.structured && connection.kind !== 'openai-compatible') throw new Error('JSON Schema 设计输出仅适用于支持该格式的 OpenAI 兼容接口。')
    const request = this.dependencies.prepare(model, connection, randomUUID())
    const controller = new AbortController(), milliseconds = global.operationTimeouts?.statusDesign
    const signal = milliseconds === undefined ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(milliseconds)])
    const done = designStatusPanel(input, { ...request, signal, budget: { requestMilliseconds: global.runBudget?.requestMilliseconds } }, material, renderPreview)
      .finally(() => { this.statusDesigns.delete(jobId) })
    this.statusDesigns.set(jobId, { controller, done })
    return done
  }
  cancelStatusDesign(jobId: string): void { this.statusDesigns.get(jobId)?.controller.abort() }
  async previewWorldBooks(query: ChatInputPreviewQuery): Promise<WorldBookPreview> {
    const { session, draftId, compiled, resolved } = await this.compileInputPreview(query)
    return compiled.ok
      ? { ok: true, books: describeWorldBookActivity(compiled.value, session, resolved.scope.worldBooks ?? [], draftId) }
      : { ok: false, error: compiled.error }
  }
  async previewInput(query: ChatInputPreviewQuery): Promise<ChatInputPreview> {
    const { session, operation, resolved, registry, entity, groups, draftId, compiled, tools: enabledTools, plan, retained, processingTrigger, global } = await this.compileInputPreview(query)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    if (compiled.value.messages.some(m => m.images?.length) && !resolveChatModel(resolved.model).model.input.includes('image')) return { ok: false, error: imageInputIssue }
    const tools = enabledTools().map((tool) => tool.info)
    return {
      ok: true,
      scope: draftId ? 'draft' : operation.result.kind === 'replace' ? 'replacement' : operation.result.kind === 'extend' ? 'continuation' : 'saved',
      processing: plan.map(p => retained && p.stage === 'before' ? `发送前 · ${p.name} · 不重新执行` : planLine(p, processingTrigger)),
      window: resolveContextWindow(resolved.model), modelName: resolved.profile.name,
      ...describeInput(compiled.value, session, entity, registry.list(), tools, groups, draftId, this.counter({
        modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
      })),
    }
  }
  history(sessionId: string, before: string | null) {
    this.store.session(sessionId)
    return this.store.history(sessionId, before)
  }
  settingsSession(id: string, memberId?: string): Session {
    const session = this.store.session(id, memberId ?? this.runs.list().find(run => run.sessionId === id)?.speakerId)
    if (memberId && !session.scene?.memberIds.includes(memberId)) throw new ToolError('指定成员不在这段多人会话中，请重新查询成员名单。')
    return session
  }
  private session(id: string, version: number, memberId?: string): Session {
    const session = this.settingsSession(id, memberId)
    if (session.version !== version) throw new ToolError('会话已更新，请重新加载后操作')
    return session
  }
  private isActive(id: string): boolean { return this.runs.isActive(id) || this.sceneTurns.activity(id) !== null }
  private assertIdle(id: string): void { if (this.isActive(id)) throw new Error('请先停止运行并等待结束，再删除') }
  private assertMemoryIdle(bookIds: Iterable<string>, entity: Entity): void {
    for (const bookId of bookIds) {
      if (!this.runs.memoryOwner(bookId)) continue
      const name = entity.instances.find((item) => bookId.startsWith(`${item.instanceId}:`))?.name ?? '记忆本'
      throw new Error(`「${name}」正在使用，请等待运行结束后再操作`)
    }
  }
  private messageEntry(session: Session, messageId: string): MessageEntry {
    const entry = session.context.entries.find((item) => item.source.kind === 'message' && item.source.messageId === messageId)
    if (!entry || entry.source.kind !== 'message') throw new Error('消息上下文引用不存在')
    return entry as MessageEntry
  }
  private saveEntity(command: Extract<ChatCommand, { type: 'entity.save' }>): void {
    const old = this.store.entity(command.id)
    if (old.revision !== command.revision) throw new ToolError('实体已更新，请重新加载后编辑')
    const global = this.dependencies.configs.global()
    this.dependencies.registry.forGlobal(global).validate(command.instances)
    this.validateBookBindings(command.instances, global)
    this.validateStatusBindings(command.instances, global)
    if (command.instances.length) {
      const { entities, unavailableEntities } = this.store.entityCatalog()
      const ids = new Set(command.instances.map((item) => item.instanceId))
      if (entities.some((entity) => entity.id !== old.id && entity.instances.some((item) => ids.has(item.instanceId)))) throw new Error('实例 ID 属于其他实体')
      if (unavailableEntities.length && command.instances.some((item) => !old.instances.some((prior) => prior.instanceId === item.instanceId))) {
        throw new Error(`无法核实新增实例的 ID，请先修复实体「${unavailableEntities[0].name}」的配置。`)
      }
    }
    for (const instance of command.instances) {
      const previous = old.instances.find((item) => item.instanceId === instance.instanceId)
      if (previous && this.dependencies.registry.memoryConfig(instance) && instance.config.scope !== previous.config.scope) throw new Error('不能改变既有记忆本的作用域，请添加新的记忆本')
      if (previous && previous.moduleId !== instance.moduleId) throw new Error('不能改变既有实例的模块类型')
    }
    const removed = old.instances.filter((item) => !command.instances.some((next) => next.instanceId === item.instanceId)).map((item) => item.instanceId)
    const affected = this.store.sessions().filter((session) => session.contextOwnerIds.includes(old.id))
    if (!sameIds(removed, command.confirmedRemovedIds)) throw new Error('请确认移除模块实例及其会话覆盖的影响范围')
    if (removed.length && !sameIds(affected.map((session) => session.id), command.confirmedSessionIds)) throw new Error('受影响会话已变化，请重新确认')
    if (removed.length) affected.forEach((session) => this.assertIdle(session.id))
    this.store.transaction(() => {
      this.store.saveEntity({ ...old, name: command.name, instances: command.instances,
        ...(command.imageLibrary === undefined ? {} : { imageLibrary: command.imageLibrary }),
        ...(command.appearance === undefined ? {} : { appearance: command.appearance }),
        ...(command.replyDisplayMode === undefined ? {} : { replyDisplayMode: command.replyDisplayMode }),
      })
      this.seedMemory(command.instances.filter((item) => !old.instances.some((prior) => prior.instanceId === item.instanceId)), old.id, null)
      for (const id of removed) {
        this.memory.removeInstance(id)
        this.tools.revokeEntityInstanceGrants(old.id, id)
      }
      if (!removed.length) return
      for (const summary of affected) {
        const session = this.store.session(summary.id,old.id)
        session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'module' || !removed.includes(entry.source.instanceId))
        session.context.includedInstances = session.context.includedInstances.filter((id) => !removed.includes(id))
        if (session.context.readOnlyMemory) session.context.readOnlyMemory = session.context.readOnlyMemory.filter((id) => !removed.includes(id))
        for (const id of removed) {
          this.tools.revoke(session.id, id)
          delete session.context.instanceStates[id]
          delete session.context.variableOverrides[id]
          for (const records of [session.context.statusEdits, session.context.statusActions, session.context.statusActionJournal]) {
            for (const key of Object.keys(records ?? {})) if (key.startsWith(`${id}:`)) delete records![key]
          }
          if (session.context.resourceSelections) delete session.context.resourceSelections[id]
        }
        this.store.saveSession(session)
      }
    })
  }
  private validateBookBindings(items: Pick<Entity['instances'][number], 'moduleId' | 'configVersion' | 'config'>[], global: GlobalConfiguration): void {
    const known = new Set(global.worldBooks?.map((book) => book.id))
    for (const item of items) {
      const field = this.dependencies.registry.resourceField(item)
      if (field && Array.isArray(item.config[field]) && item.config[field].some((id) => !known.has(id))) throw new Error('不能绑定或删除正在引用的世界书，请先调整实体、会话或预设的选书')
    }
  }
  private validateStatusBindings(items: Pick<Entity['instances'][number], 'moduleId' | 'configVersion' | 'config'>[], global: GlobalConfiguration): void {
    for (const item of items) {
      const id = this.dependencies.registry.statusStyleId(item)
      if (id && !statusStyleEntry(global.statusPanels ?? [], id)) throw new Error('不能绑定或删除正在引用的状态面板，请先调整实体或预设的选择。')
    }
  }
  private validateStatusLibrary(previous: GlobalConfiguration, next: GlobalConfiguration, replacement?: Entity): void {
    const current = next.statusPanels ?? []
    if (isDeepStrictEqual(previous.statusPanels ?? [], current)) return
    let removed = false
    const evolved = new Set<string>()
    for (const group of previous.statusPanels ?? []) {
      const retained = current.find(({ id }) => id === group.id)
      if (retained && !isDeepStrictEqual(group.fields, retained.fields)) {
        const issue = statusFieldEvolution(group.fields, retained.fields)
        if (issue) throw new ToolError(issue)
        for (const { id } of retained.styles) evolved.add(id)
      }
      for (const { id } of group.styles) {
        const found = statusStyleEntry(current, id)
        if (!found) removed = true
        else if (found.group.id !== group.id) throw new Error('不能将已有样式移到其他字段组，请另建样式。')
      }
    }
    validateStatusPanelDesigns(previous.statusPanels ?? [], current)
    if (!removed && !evolved.size) return
    const registry = this.dependencies.registry.forGlobal(next)
    const validate = (owner: string, items: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[]) => {
      if (removed) this.validateStatusBindings(items, next)
      for (const item of items) {
        const styleId = registry.statusStyleId(item)
        if (!styleId || !evolved.has(styleId)) continue
        const issue = registry.configurationIssue(item)
        if (issue) throw new ToolError(`「${owner}」的状态面板：${issue}`)
      }
    }
    for (const entry of this.store.entities()) {
      const entity = replacement?.id === entry.id ? replacement : entry
      validate(entity.name, entity.instances)
    }
    for (const preset of this.store.configs.presets().presets) validate(preset.name, preset.modules)
  }
  private seedMemory(instances: Entity['instances'], entityId: string, sessionId: string | null): void {
    for (const instance of instances) {
      const config = this.dependencies.registry.memoryConfig(instance)
      if (config && (config.scope === 'session') === (sessionId !== null)) this.memory.create(instance.instanceId, entityId, sessionId, config.initial)
    }
  }
  private newSession(entity: Entity, title: string, settings: SessionSettings, global: GlobalConfiguration): Session {
    const registry = this.dependencies.registry.forSession(resolveSessionSettings(global, settings).scope)
    const session: Session = { id: randomUUID(), entityId: entity.id, title, version: 1, settings,
      context: memberContext(entity,registry), messages: [] }
    initializeMessages(entity, session, registry)
    for (const m of session.messages) m.speaker = {id:entity.id,name:entity.name}
    return session
  }
  private startDirectSession(entity: Entity, settings: SessionSettings, global: GlobalConfiguration, title?: string) {
    const session = this.newSession(entity, title ?? this.store.nextSessionTitle(entity.id), settings, global)
    this.store.transaction(() => {
      this.store.insertSession(session, title === undefined)
      this.seedMemory(entity.instances, entity.id, session.id)
      this.store.rememberGuideSession(entity.id, session.id)
    })
    return session.id
  }
  configurationResources(kind: 'entity' | 'session' | 'preset', query: string) {
    if (kind === 'session') {
      const rows = this.store.findSessions(query), exact = rows.find(row => row.id === query)
      const matches = exact ? [exact] : rows
      if (matches.some(row => !row.direct)) {
        if (matches.some(row => row.direct)) throw new ToolError('同名目标包含单聊和多人会话。请查阅会话目录并明确使用目标 ID。')
        throw new ToolError('此工具的 session 仅接受单聊。多人会话请用通用设置工具，或为面板等实体配置指定成员的实体 ID。')
      }
      return matches.map(s => ({ id: s.id, label: `${this.store.configs.readEntity(s.entityId).name} / ${s.title}` }))
    }
    const resources = (kind === 'entity' ? this.store.entityCatalog().entities : this.store.configs.presets().presets).filter(r => r.id === query || r.name === query).map(r => {
      const modules = 'instances' in r ? r.instances : r.modules
      return { id: r.id, name: r.name, label: r.name, hint: modules.length ? `${modules.length} 个模块：${modules.slice(0, 3).map(i => i.name).join('、')}` : '无模块' }
    })
    const exact = resources.find(r => r.id === query)
    return exact ? [exact] : resources.filter(r => r.name === query)
  }
  configurationEntity(id: string) { return this.store.entity(id) }
  saveConfigurationPreset(entity: Entity, name: string) {
    if (this.store.entity(entity.id).revision !== entity.revision) throw new ToolError('实体已更新，请重新确认另存的内容。')
    return this.presets.command({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name, description: '' })!
  }
  configurationPreset(presetId: string) {
    const { id, revision, name, modules } = this.presets.get(presetId)
    return { id, revision, name, moduleIds: modules.map(m => m.moduleId), modules: modules.map(m => `${m.name}（${m.moduleId}${m.enabled ? '' : '，停用'}）`) }
  }
  /** 与手动创建共用初始消息、模块校验及实体和首个会话的提交边界。 */
  startConfiguredEntity(name: string, modules: ModuleTemplate[], settings: SessionSettings, base?: { id: string; revision: number }) {
    const instances = base ? instantiatePreset(this.presets.get(base.id, base.revision)) : []
    const entityId = randomUUID()
    const sessionId = this.startEntity({ id: entityId, revision: 1, name, instances: [...instances, ...instantiatePreset({ modules })] }, settings)
    return { entityId, sessionId }
  }
  private startEntity(entity: Entity, settings: SessionSettings, images?: Record<string, string>): string {
    const global = this.store.configs.global()
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    this.validateBookBindings(entity.instances, global)
    this.validateStatusBindings(entity.instances, global)
    const session = this.newSession(entity, '对话 1', settings, global)
    this.store.transaction(() => {
      this.store.insertEntity(entity); this.seedMemory(entity.instances, entity.id, null)
      this.store.insertSession(session, true); this.seedMemory(entity.instances, entity.id, session.id)
      if (images) this.dependencies.restoreEntityImages(images)
    })
    return session.id
  }
  private createGuide(global: GlobalConfiguration): Entity {
    const entity: Entity = { id: randomUUID(), revision: 1, name: 'ChatsuPi 向导', instances: instantiatePreset({ modules: this.dependencies.guideModules() }) }
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    this.store.insertEntity(entity)
    this.seedMemory(entity.instances, entity.id, null)
    this.store.registerGuide(entity.id)
    return entity
  }
  private openGuide(global: GlobalConfiguration, requested?: string, fresh?: true): string {
    return this.store.transaction(() => {
      const existing = this.store.guide()
      if (requested && !existing) throw new Error('内置向导已删除，请重新打开')
      if (existing) {
        const sessionId = this.store.resumeGuideSession(existing.entityId, existing.sessionId, requested)
        if (sessionId && (!fresh || (this.store.session(sessionId).messages.length === 0 && this.store.executions(sessionId).length === 0))) {
          return sessionId
        }
      }
      const settings = { modelProfileId: global.defaultModelProfileId, userPersonaId: null, workspaceDirectory: null }
      const entity = existing ? this.store.entity(existing.entityId) : this.createGuide(global)
      return this.startDirectSession(entity, settings, global)
    })
  }
  configurationTarget(id: string) {
    const session = this.store.configurationSummary(id)
    if (!session) throw new ToolError('指定的单聊已删除或变为多人会话，请重新选择调整目标。')
    const entity = this.store.entity(session.entityId)
    return { id, entityId: entity.id, version: session.version, revision: entity.revision, label: `${entity.name} / ${session.title}`,
      modules: entity.instances.map(i => ({ name: i.name, included: session.included.includes(i.instanceId), enabled: session.states[i.instanceId] ?? i.enabled })) }
  }
  private statusAssemblyTarget(args: StatusAssemblyTarget, moduleId: string) {
    this.dependencies.configs.flush()
    const session = args.kind === 'session' ? this.store.session(args.target) : null
    if (session?.scene) throw new ToolError('请指定实体或单聊。多人会话中的成员面板跟随实体配置。')
    const global = this.store.configs.global()
    const entity = this.store.entity(session?.entityId ?? args.target)
    const prior = entity.instances.find((instance) => instance.moduleId === moduleId)
    const config = statusPanelBindingSchema.safeParse(prior?.config).data
    const entry = config?.styleId ? statusStyleEntry(global.statusPanels ?? [], config.styleId) : undefined
    const design = entry && inspectStatusStyle(entry)
    const binding = entry && design?.success ? { ...entry, design: design.data } : undefined
    const issue = prior && prior.configVersion !== statusPanelConfigVersion ? '已有状态面板使用旧版模块配置。请先在实体设置中修复装配。'
      : prior && !config ? '已有状态面板模块配置无效。请先在实体设置中修复装配。'
      : config?.styleId && !entry ? '引用的状态面板样式不存在。请先在实体设置中重新选择样式。'
      : entry && design && !design.success ? `状态面板「${entry.style.name}」无法使用：${statusValidationMessage(design.error)}。请先在状态面板库手动修复。`
      : undefined
    return { global, entity, prior, config, binding, issue, session }
  }
  statusPreviewDesign(source: StatusPreviewRequest['source'], moduleId: string): StatusPanel {
    if (source.kind === 'draft') return source.design
    const { binding, issue } = this.statusAssemblyTarget(source, moduleId)
    if (issue || !binding) throw new ToolError(issue ?? '目标没有绑定状态面板。可以改为预览草稿。')
    return binding.design
  }
  readStatusAssembly(args: StatusAssemblyTarget, moduleId: string) {
    const { global, entity, prior, binding, config, issue, session } = this.statusAssemblyTarget(args, moduleId)
    return { entity: entity.name, entityId: entity.id, ...(session && { sessionId: session.id }), ...(prior && { instanceId: prior.instanceId }), name: binding?.style.name, basedOn: { globalRevision: global.revision, entityRevision: entity.revision },
      ...(binding && !issue && {
        htmlPath: ['statusPanels', binding.group.id, 'styles', binding.style.id, 'html'],
        cssPath: ['statusPanels', binding.group.id, 'styles', binding.style.id, 'css'],
      }),
      ...(issue && { issue }), contentSources: this.entityContentDefaults(global, entity).list(), contentBindings: config?.contentBindings,
      initialValues: config?.initialValues, design: issue ? null : binding?.design ?? null }
  }
  prepareStatusAssembly(args: StatusAssembly, module: ModuleTemplate): PreparedToolChange {
    const { global, entity, prior, config, binding, issue: targetIssue, session } = this.statusAssemblyTarget(args, module.moduleId)
    if (targetIssue) throw new ToolError(targetIssue)
    if ((binding && !args.basedOn) || (args.basedOn && (args.basedOn.globalRevision !== global.revision || args.basedOn.entityRevision !== entity.revision))) {
      throw new ToolError('请先读取目标当前面板，再基于返回的修订号重新提出修改。')
    }
    if (session) this.configurationSession(session.id, session.version)
    const { actions = binding?.group.actions, contextRules = binding?.group.contextRules,
      replyChoices = binding?.group.replyChoices, modelActions = binding?.group.modelActions, html, css = binding?.style.css } = args.design
    const fields = binding ? preserveStatusActionPermissions(args.design.fields, binding.group.fields) : args.design.fields
    const design = { fields, actions, contextRules, replyChoices, modelActions, html, css }
    const style = { id: binding?.style.id ?? randomUUID(), name: args.name, html, css }
    const groupId = binding?.group.id ?? randomUUID()
    const currentLibrary = global.statusPanels ?? []
    const statusPanels = binding ? currentLibrary.map(group => group.id === groupId ? {
      ...group, fields, actions, contextRules, replyChoices, modelActions, styles: group.styles.map(item => item.id === style.id ? style : item),
    } : group) : [...currentLibrary, { id: groupId, fields, actions, contextRules, replyChoices, modelActions, styles: [style] }]
    const checked = statusPanelLibrarySchema.safeParse(statusPanels)
    if (!checked.success) throw new ToolError(statusValidationMessage(checked.error))
    const nextGlobal = { ...global, statusPanels: checked.data, revision: global.revision + 1 }
    const initialValues = { ...config?.initialValues, ...args.initialValues }
    const contentBindings = { ...config?.contentBindings, ...args.contentBindings }
    const instance: ModuleInstance = {
      ...(prior ?? instantiatePreset({ modules: [module] })[0]), enabled: true,
      config: { styleId: style.id, ...(Object.keys(contentBindings).length ? { contentBindings } : {}), ...(Object.keys(initialValues).length ? { initialValues } : {}) },
    }
    const nextEntity = { ...entity, instances: prior ? entity.instances.map(i => i === prior ? instance : i) : [...entity.instances, instance] }
    this.validateStatusLibrary(global, nextGlobal, nextEntity)
    const registry = this.dependencies.registry.forGlobal(nextGlobal)
    const issue = registry.configurationIssue(instance)
    if (issue) throw new ToolError(issue)
    const siblings = binding ? new Set(binding.group.styles.map(({ id }) => id)) : new Set<string>()
    const references = (items: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[]) => items.some(item => {
      const id = this.dependencies.registry.statusStyleId(item)
      return id ? siblings.has(id) : false
    })
    const impact = () => ({
      entities: this.store.entityCatalog().entities.filter(item => item.id !== entity.id && references(item.instances))
        .map(({ id, name, revision }) => ({ id, name, revision })),
      presets: this.store.configs.presets().presets.filter(item => references(item.modules)).map(({ id, name, revision }) => ({ id, name, revision })),
    })
    const affected = impact()
    const added = fields.filter(field => !binding?.group.fields.some(item => item.id === field.id))
    const resourceScopes = describeStatusAutomaticResources(html)
    const text = [
      `实体：${entity.name}${session ? ` · 会话：${session.title}` : '（已有会话的模块参与设置不变）'}`,
      binding ? '更新已有字段组与当前样式，保留实例、字段 ID、会话值和历史请求。' : '新建状态面板并绑定实体。',
      ...(added.length ? [`新增字段：${added.map(({ label }) => label).join('、')}`] : []),
      ...resourceScopes.map(scope => `自动接管 · ${scope}`),
      ...(!resourceScopes.length && binding && statusResourcePresentation(binding.design.html).automatic.length ? ['不再自动接管资源。'] : []),
      ...(affected.entities.length ? [`同组实体：${affected.entities.map(({ name }) => name).join('、')}`] : []),
      ...(affected.presets.length ? [`同组预设：${affected.presets.map(({ name }) => name).join('、')}`] : []),
      ...(session ? ['同时在指定会话启用模块，不改写其他会话的参与设置。'] : []),
    ].join('\n')
    const draftSession = session && { ...session, context: { ...session.context,
      includedInstances: [...new Set([...session.context.includedInstances, instance.instanceId])],
      instanceStates: { ...session.context.instanceStates, [instance.instanceId]: true },
    } }
    const view = draftSession && sessionModules(this.memory, this.status, this.dependencies.registry.forSession(resolveSessionSettings(nextGlobal, draftSession.settings).scope), nextEntity, draftSession).panel!.view
    const values = view ? view.values : statusValues(fields, initialValues)
    const reader = this.entityContentDefaults(nextGlobal, nextEntity)
    const content = view ? view.content : resolvePanelContent(html, contentBindings, reader)
    const resources = view ? view.resources : currentResources(reader, statusResourcePresentation(html).automatic)
    return {
      preview: { kind: 'configuration', title: `装配「${style.name}」`, text, statusPanel: { name: style.name, design, values, content, resources } },
      apply: async (signal) => {
        signal?.throwIfAborted()
        this.dependencies.configs.flush()
        if (this.store.configs.global().revision !== global.revision || this.store.entity(entity.id).revision !== entity.revision) {
          throw new ToolError('实体或状态面板库已更新，请重新试用并确认。')
        }
        if (!isDeepStrictEqual(affected, impact())) throw new ToolError('共享面板的引用已变化，请重新试用并确认。')
        const current = session && this.configurationSession(session.id, session.version)
        this.store.transaction(() => {
          this.dependencies.configs.saveGlobal(nextGlobal)
          this.store.saveEntity(nextEntity)
          if (current) {
            current.context.instanceStates[instance.instanceId] = true
            if (!current.context.includedInstances.includes(instance.instanceId)) this.includeModule(current, instance, registry)
            else this.store.saveSession(current)
          }
        })
        return { content: [{ type: 'text', text: `已为「${entity.name}」装配「${style.name}」。` }], details: session ? { sessionId: session.id } : { entityId: entity.id } }
      },
    }
  }
  private configurationSession(id: string, version: number) {
    const session = this.session(id, version)
    if (session.scene || this.isActive(id)) throw new ToolError('目标已变为多人会话或正在生成，不能应用修改。')
    return session
  }
  async addSessionInstruction(id: string, version: number, name: string, text: string) {
    this.configurationSession(id, version)
    await this.command({ type: 'custom.create', sessionId: id, version, name, text, template: false, enabled: true, mode: { kind: 'system' } })
  }
  attachSessionModule(id: string, version: number, revision: number, module: ModuleTemplate) {
    const session = this.configurationSession(id, version), entity = this.store.entity(session.entityId)
    const [instance] = instantiatePreset({ modules: [module] })
    const registry = this.dependencies.registry.forSession(resolveSessionSettings(this.store.configs.global(), session.settings).scope)
    this.store.transaction(() => {
      this.saveEntity({ type: 'entity.save', id: entity.id, revision, name: entity.name, instances: [...entity.instances, instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
      this.includeModule(session, instance, registry)
    })
  }
  private includeModule(session: Session, instance: ModuleInstance, registry: ModuleRegistry, mode?: ModuleMode) {
    if (session.context.includedInstances.includes(instance.instanceId)) throw new Error('此实例已纳入')
    const entries = entriesFor(instance, registry)
    if (mode) for (const entry of entries) {
      if (JSON.stringify(entry.mode) !== JSON.stringify(mode)) delete entry.followPlacement
      entry.mode = structuredClone(mode)
    }
    session.context.includedInstances.push(instance.instanceId)
    session.context.entries.push(...entries)
    this.store.transaction(() => { this.store.saveSession(session); this.seedMemory([instance], session.entityId, session.id) })
  }
  command(command: ChatCommand): ChatResult | Promise<ChatResult> {
    // 取消、拒绝和撤权不依赖配置文件可读或待发布写入成功。
    if (command.type === 'stop') { this.runs.stop(command.sessionId, command.runId); return { kind: 'done' } }
    if (command.type === 'scene.stop-turn') { this.sceneTurns.stop(command.sessionId, command.activityId); return { kind: 'done' } }
    if (command.type === 'tool.approve') {
      this.store.session(command.sessionId)
      this.runs.approve(command)
      return { kind: 'done' }
    }
    if (command.type === 'tool.revoke') {
      const session = this.store.session(command.sessionId)
      if (command.grant?.entityWide) {
        if (session.scene) throw new Error('请在该实体的单聊中撤销跨会话授权')
        this.tools.revokeEntityGrant(session.entityId, command.grant.key, command.grant.scope)
      } else if (command.grant) this.tools.revokeGrant(command.sessionId, command.grant.key, command.grant.scope)
      else { this.tools.revoke(command.sessionId); this.runs.revoke(command.sessionId); this.sceneTurns.stop(command.sessionId) }
      return { kind: 'done' }
    }
    this.dependencies.configs.flush()
    if (command.type === 'session.generate-title') return this.titles.generate(this.store.session(command.sessionId)).then(() => ({ kind: 'done' }))
    const global = this.dependencies.configs.global()
    const forSession = (session: Session) => this.dependencies.registry.forSession({ ...resolveSessionSettings(global, session.settings).scope, sessionId: session.id })
    switch (command.type) {
      case 'preset.save': case 'preset.copy': case 'preset.delete': case 'preset.from-entity': {
        if (command.type === 'preset.save') {
          this.validateBookBindings(command.content.modules, global)
          this.validateStatusBindings(command.content.modules, global)
        }
        const id = this.presets.command(command)
        return id === null ? { kind: 'done' } : { kind: 'preset', id }
      }
      case 'guide.open': return { kind: 'session', id: this.openGuide(global, command.resumeSessionId, command.fresh) }
      case 'entity.import': case 'entity.start': {
        const source = command.type === 'entity.import' ? command.file.content : command.preset && this.presets.get(command.preset.id, command.preset.revision)
        const assets = command.type === 'entity.import' ? unpackEntityImages(command.file.content) : null
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: source ? instantiatePreset(source, assets?.ids) : [], ...assets?.settings,
          ...(command.type === 'entity.import' && command.file.content.replyDisplayMode && { replyDisplayMode: command.file.content.replyDisplayMode }),
        }
        return { kind: 'session', id: this.startEntity(entity, { modelProfileId: command.modelProfileId, userPersonaId: command.userPersonaId, workspaceDirectory: null }, assets?.images) }
      }
      case 'entity.create': {
        const preset = command.presetId === null ? null : this.presets.get(command.presetId)
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: preset ? instantiatePreset(preset) : [] }
        this.dependencies.registry.forGlobal(global).validate(entity.instances)
        this.validateStatusBindings(entity.instances, global)
        this.store.transaction(() => { this.store.insertEntity(entity); this.seedMemory(entity.instances, entity.id, null) })
        return { kind: 'entity', id: entity.id }
      }
      case 'entity.save': this.saveEntity(command); break
      case 'entity.pin': this.store.pinEntity(command.id, command.pinned); break
      case 'entity.delete': {
        const entity = this.store.entity(command.id)
        if (entity.revision !== command.revision) throw new Error('实体已更新，请重新确认删除')
        if (this.store.scenes.groups().some(s=>s.memberIds.includes(entity.id)) || this.store.sessions().some(s=>s.sceneId!==entity.id && s.memberIds.includes(entity.id))) throw new Error('此实体仍被多人场景或会话使用，请先移除成员引用')
        const sessions = this.store.sessions().filter((session) => session.sceneId === entity.id)
        if (!sameIds(sessions.map((session) => session.id), command.confirmedSessionIds)) throw new Error('关联会话已变化，请重新确认删除')
        sessions.forEach((session) => this.assertIdle(session.id))
        this.store.deleteEntity(entity.id)
        sessions.forEach((session) => this.titles.cancel(session.id))
        break
      }
      case 'scene.create': case 'scene.session': return this.scenes.create(command,global)
      case 'scene.delete': {
        const removed = this.store.transaction(() => {
          const scene = this.store.scenes.group(command.id)
          if (scene.revision !== command.revision) throw new Error('场景已更新，请重新打开设置并确认删除')
          const ids = this.store.scenes.sessionIds(scene.id)
          if (!sameIds(ids, command.confirmedSessionIds ?? [])) throw new Error('场景中的会话已变化，请重新确认删除')
          ids.forEach(id => this.assertIdle(id))
          ids.forEach(id => this.store.deleteSession(id))
          this.store.scenes.deleteGroup(scene.id)
          return ids
        })
        removed.forEach(id => this.titles.cancel(id))
        break
      }
      case 'scene.save': {
        command.memberIds.forEach(id=>this.store.entity(id))
        this.store.transaction(()=>this.store.scenes.update(command)); break
      }
      case 'session.members': case 'session.speaker': {
        const session = this.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('请等待本次发言结束后再调整本场设置或发言者')
        if (command.type === 'session.speaker') this.scenes.chooseSpeaker(session, command.speakerId)
        else this.scenes.members(session, command.memberIds, global, command.situation)
        break
      }
      case 'session.create': {
        const entity = this.store.entity(command.entityId)
        return { kind: 'session', id: this.startDirectSession(entity, { modelProfileId: global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId, workspaceDirectory: null }, global, command.title) }
      }
      case 'session.fork': {
        const fork = this.store.transaction(() => {
          const session = this.session(command.sessionId, command.version)
          if (this.isActive(session.id)) throw new Error('请等待当前生成或状态结算结束后再分叉')
          const result = forkSession(this.store, this.dependencies.registry, global, session, command.messageId)
          if (!session.scene) this.store.rememberGuideSession(session.entityId, result.id)
          return result
        })
        if (fork.notes) this.dependencies.emit({ type: 'session.fork.notice', sessionId: fork.id, message: fork.notes })
        if (fork.memoryNotice) this.dependencies.emit({ type: 'memory.notice', sessionId: fork.id, message: fork.memoryNotice })
        return { kind: 'session', id: fork.id }
      }
      case 'session.rename': this.titles.rename(command.sessionId, command.title); break
      case 'session.delete': {
        this.session(command.sessionId, command.version); this.assertIdle(command.sessionId)
        this.store.deleteSession(command.sessionId); this.titles.cancel(command.sessionId); break
      }
      case 'character-profile.add': {
        const characterProfiles = [...global.characterProfiles ?? [], command.profile]
        this.store.transaction(() => this.dependencies.configs.saveGlobal({ ...global, characterProfiles, revision: global.revision + 1 }))
        break
      }
      case 'global.save': {
        if (command.config.revision !== global.revision) throw new Error('全局配置已更新，请重新加载')
        for (const model of command.config.models) this.dependencies.validateModel({
          provider: connectionProvider(command.config.connections.find((connection) => connection.id === model.connectionId)!, model.modelId),
          maxTokens: model.maxTokens, temperature: model.temperature, requestMode: model.requestMode,
          ...(model.thinkingLevel === undefined ? {} : { thinkingLevel: model.thinkingLevel }),
          capabilities: model.capabilities,
        })
        const retainedProfiles = new Set(command.config.characterProfiles?.map(({ id }) => id))
        const removedProfiles = new Set(global.characterProfiles?.map(({ id }) => id).filter((id) => !retainedProfiles.has(id)))
        if (removedProfiles.size) {
          const owners = [
            ...this.store.entities().map(({ name, instances }) => ({ label: `实体「${name}」`, items: instances })),
            ...this.dependencies.configs.presets().presets.map(({ name, modules }) => ({ label: `预设「${name}」`, items: modules })),
          ].filter(({ items }) => items.some((item) => {
            const id = this.dependencies.registry.characterProfileId(item)
            return id !== undefined && removedProfiles.has(id)
          }))
          if (owners.length) throw new Error(`角色设定仍被${owners.map(({ label }) => label).join('、')}使用，请先更换设定或复制到本地。`)
        }
        this.validateStatusLibrary(global, command.config)
        const removedBooks = (global.worldBooks ?? []).filter((book) => !command.config.worldBooks?.some((next) => next.id === book.id))
        if (removedBooks.length) {
          for (const entity of this.store.entities()) this.validateBookBindings(entity.instances, command.config)
          for (const preset of this.dependencies.configs.presets().presets) this.validateBookBindings(preset.modules, command.config)
        }
        const removedBookIds = new Set(removedBooks.map((book) => book.id))
        const sessions = this.store.sessions()
        const modelIds = new Set(command.config.models.map(({ id }) => id))
        const affected = sessions.filter(({ modelProfileId }) => !modelIds.has(modelProfileId)).map(({ id }) => id)
        const reassignment = command.modelReassignment
        if (!reassignment && affected.length) throw new Error('待删除的模型仍被会话使用，请选择替代模型')
        if (reassignment && (!modelIds.has(reassignment.modelProfileId) || !sameIds(reassignment.sessionIds, affected))) throw new Error('受影响的会话或替代模型已变化，请重新确认删除')
        const affectedIds = new Set(affected)
        const updated: Session[] = []
        for (const summary of sessions) {
          const session = this.store.session(summary.id)
          if (reassignment && affectedIds.has(session.id)) {
            const { thinkingLevels } = session.settings
            const keptLevels = Object.fromEntries(Object.entries(thinkingLevels ?? {}).filter(([id]) => modelIds.has(id)))
            delete session.settings.thinkingLevels
            session.settings.modelProfileId = reassignment.modelProfileId
            if (Object.keys(keptLevels).length) session.settings.thinkingLevels = keptLevels
            updated.push(session)
          }
          resolveSessionSettings(command.config, session.settings)
          if (removedBooks.length && (session.scene ? summary.contextOwnerIds.map(id=>this.store.scenes.context(session.id,id)!) : [session.context]).some(context=>Object.values(context.resourceSelections ?? {}).some(ids=>ids.some(id=>removedBookIds.has(id))))) throw new Error('世界书仍被会话引用，请先在会话设置中取消选择')
        }
        for (const connection of command.config.connections) {
          const old = global.connections.find((item) => item.id === connection.id)
          if (!old) continue
          if (old.kind !== connection.kind || old.baseUrl !== connection.baseUrl) throw new Error('已有连接的服务类型和地址不可改写，请新建连接')
          if (old.vertex?.mode !== connection.vertex?.mode || (old.vertex?.mode === 'adc' && connection.vertex?.mode === 'adc' && old.vertex.project !== connection.vertex.project)) {
            throw new Error('已有 Vertex AI 连接的鉴权方式和项目不可改写，请新建连接')
          }
        }
        this.store.transaction(() => {
          for (const session of updated) this.store.saveSession(session)
          this.dependencies.configs.saveGlobal({ ...command.config, appearance: command.config.appearance ?? global.appearance, revision: global.revision + 1 })
        })
        break
      }
      case 'connection.chatgpt': throw new Error('ChatGPT 订阅登录由桌面主进程处理')
      case 'connection.key': {
        const connection = global.connections.find((item) => item.id === command.connectionId)
        if (!connection) throw new Error('全局连接不存在')
        this.dependencies.credentials.save(connectionProvider(connection, 'credential'), command.key, connection.id)
        break
      }
      case 'session.display': {
        const session = this.session(command.sessionId, command.version)
        session.settings = normalizeSessionSettings({ ...session.settings, replyDisplayMode: command.mode ?? undefined })
        this.store.saveSession(session)
        break
      }
      case 'session.model': case 'session.thinking': case 'session.settings': {
        const session = this.session(command.sessionId, command.version)
        const sceneEdit = command.type === 'session.settings' ? command.scene : undefined
        if (command.type === 'session.settings' && !session.scene && (command.settings.sceneSpeakerMode !== undefined || command.settings.autoReplyLimit !== undefined)) throw new Error('发言方式和自动接话上限仅适用于多人会话')
        if (sceneEdit && !session.scene) throw new Error('请先邀请成员，再调整本场设置')
        if (command.type === 'session.settings' && !sceneEdit && command.settings.replyDisplayMode !== session.settings.replyDisplayMode
          && isDeepStrictEqual({ ...command.settings, replyDisplayMode: undefined }, { ...session.settings, replyDisplayMode: undefined })) {
          session.settings = command.settings
          this.store.saveSession(session)
          break
        }
        if (this.isActive(session.id)) throw new Error('生成期间只能修改回复展示，请等本次生成结束后再修改其他会话设置')
        const validModelIds = new Set(global.models.map((item) => item.id))
        if (command.type === 'session.thinking' && command.modelProfileId !== session.settings.modelProfileId) throw new Error('会话选择的模型已改变，请重新选择思考强度')
        const settings = command.type === 'session.model' ? { ...session.settings, modelProfileId: command.modelProfileId }
          : command.type === 'session.thinking' ? withSessionThinkingOverride(session.settings, command.level ?? undefined) : command.settings
        const filteredLevels = settings.thinkingLevels
          ? Object.fromEntries(Object.entries(settings.thinkingLevels).filter(([modelId]) => validModelIds.has(modelId)))
          : undefined
        const nextSettings = normalizeSessionSettings({ ...settings, thinkingLevels: filteredLevels })
        const resolved = resolveSessionSettings(global, nextSettings)
        const prevOverride = sessionThinkingOverride(session.settings, nextSettings.modelProfileId)
        const nextOverride = sessionThinkingOverride(nextSettings)
        const changedThinking = nextOverride !== prevOverride
        const sameModel = nextSettings.modelProfileId === session.settings.modelProfileId
        if ((sameModel || changedThinking) && nextOverride !== undefined) {
          const issue = thinkingIssue(resolved.model)
          if (issue) throw new Error(issue)
        }
        const directory = nextSettings.workspaceDirectory
        if (directory && directory !== session.settings.workspaceDirectory && (!isAbsolute(directory) || resolve(directory) === parse(resolve(directory)).root)) throw new Error('会话工作目录必须是本机绝对目录，不能授权整个磁盘')
        this.store.transaction(() => {
          if (session.settings.workspaceDirectory !== nextSettings.workspaceDirectory) {
            const before = forSession(session), after = forSession({ ...session, settings: nextSettings })
            for (const instance of (session.scene?.memberIds ?? [session.entityId]).flatMap(id=>this.store.entity(id).instances)) {
              const oldKeys = before.tools(instance).map((tool) => tool.info.key)
              const newKeys = after.tools(instance).map((tool) => tool.info.key)
              if (!sameIds(oldKeys, newKeys)) this.tools.revoke(session.id, instance.instanceId)
            }
          }
          session.settings = nextSettings
          if (session.scene && (nextSettings.sceneSpeakerMode !== 'model' || (sceneEdit && !sceneEdit.memberIds.includes(session.scene.nextSpeakerId)))) delete session.scene.speakerPinned
          this.store.saveSession(session)
          if (sceneEdit) this.scenes.members(session, sceneEdit.memberIds, global, sceneEdit.situation)
        })
        if (command.type !== 'session.settings') return { kind: 'settings', version: session.version + 1 }
        break
      }
      case 'module.include': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance) throw new Error('实例不属于当前实体')
        this.includeModule(session, instance, forSession(session), command.mode); break
      }
      case 'module.select-resources': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance?.enabled || !this.dependencies.registry.resourceField(instance)) throw new Error('请先在实体中启用世界书模块')
        if (command.resourceIds?.some((id) => !global.worldBooks?.some((book) => book.id === id))) throw new Error('选中的世界书已不存在')
        if (!session.context.includedInstances.includes(instance.instanceId)) session.context.includedInstances.push(instance.instanceId)
        delete session.context.instanceStates[instance.instanceId]
        if (command.resourceIds === null) {
          if (session.context.resourceSelections) delete session.context.resourceSelections[instance.instanceId]
        } else {
          const selections = session.context.resourceSelections ??= {}
          selections[instance.instanceId] = command.resourceIds
        }
        this.store.saveSession(session)
        break
      }
      case 'memory.save': case 'memory.delete': case 'memory.read-only': {
        const session = this.session(command.sessionId, command.version, 'memberId' in command ? command.memberId : undefined)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        const config = instance && this.dependencies.registry.memoryConfig(instance)
        if (!config || !session.context.includedInstances.includes(command.instanceId)) throw new Error('记忆本不属于当前会话')
        if (command.type === 'memory.read-only') {
          const rest = (session.context.readOnlyMemory ?? []).filter((id) => id !== command.instanceId)
          session.context.readOnlyMemory = command.readOnly ? [...rest, command.instanceId] : rest
          this.store.saveSession(session); break
        }
        const id = memoryBookId(command.instanceId, config.scope === 'session' ? session.id : session.entityId)
        if (this.runs.memoryOwner(id)) throw new Error('记忆本正在使用，请等待运行结束后再编辑')
        if (command.type === 'memory.save' && !!this.memory.entry(id, command.entry.key) === command.create) throw new Error(command.create ? '条目标识已存在' : '条目已不存在，请重新打开记忆本')
        this.memory.change(id, command.type === 'memory.delete' ? command.key : command.entry, command.revision); break
      }
      case 'module.state': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        if (!session.context.includedInstances.includes(command.instanceId)) throw new Error('请先纳入该实例')
        if (command.state === 'default') delete session.context.instanceStates[command.instanceId]
        else session.context.instanceStates[command.instanceId] = command.state === 'enabled'
        this.store.saveSession(session); break
      }
      case 'variable.save': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance || !session.context.includedInstances.includes(instance.instanceId)) throw new Error('名称绑定只属于当前会话已纳入的实例')
        if (!forSession(session).resolve(instance).variables.some((variable) => variable.name === command.name)) throw new Error('该实例不提供此名称变量')
        if (command.value === null) {
          const overrides = session.context.variableOverrides[instance.instanceId]
          if (overrides) {
            delete overrides[command.name]
            if (!Object.keys(overrides).length) delete session.context.variableOverrides[instance.instanceId]
          }
        } else {
          const overrides = session.context.variableOverrides[instance.instanceId] ??= {}
          overrides[command.name] = command.value
        }
        this.store.saveSession(session); break
      }
      case 'custom-macros.save': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        session.context.customMacros = command.values
        this.store.saveSession(session); break
      }
      case 'entry.save':
      case 'entry.move':
      case 'entry.state':
      case 'entry.reset':
      case 'custom.create':
      case 'custom.save':
      case 'custom.delete': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        return updateContext(session, this.store.entity(session.entityId), forSession(session), command, (id) => {
          if (command.memberId) throw new ToolError('公共消息不能按成员修改，请在聊天区操作。')
          this.runs.assertMessageEditable(session.id, id)
        }, global.operationTimeouts?.regex)
          .then(() => {
            if ('customMacros' in command && command.customMacros) session.context.customMacros = command.customMacros
            this.store.saveSession(session); return { kind: 'done' }
          })
      }
      case 'message.insert': {
        const session = this.session(command.sessionId, command.version)
        this.runs.assertCanInsert(session.id)
        appendMessage(session, command.text, command.role, 'manual', null)
        this.store.saveSession(session); break
      }
      case 'message.save': {
        const session = this.session(command.sessionId, command.version)
        this.runs.assertMessageEditable(session.id, command.messageId)
        const message = session.messages.find((message) => message.id === command.messageId)
        if (!message) throw new Error('消息不存在')
        const entry = this.messageEntry(session, message.id)
        if (message.text !== command.text) message.edited = true
        if (command.role !== (entry.mode.kind === 'system' ? 'system' : entry.mode.role)) entry.explicitRole = true
        message.text = command.text; entry.enabled = command.enabled
        entry.mode = command.role === 'system' ? { kind: 'system' } : { kind: 'message', role: command.role }
        this.store.saveSession(session); break
      }
      case 'message.version': {
        const session = this.store.forMessage(this.session(command.sessionId, command.version),command.messageId)
        if (this.isActive(session.id)) throw new Error('生成结束后才能切换回复版本')
        this.messageEntry(session, command.messageId)
        const previousRunId = session.messages.find((item) => item.id === command.messageId)?.runId ?? null
        const runs = this.store.executions(session.id)
        selectReplyVersion(session, command.messageId, command.runId, runs)
        if (previousRunId === command.runId) {
          this.store.saveSession(session); break
        }
        const entity = this.store.historicalEntity(session.entityId)
        const calls = this.tools.calls(session.id)
        const revertChanges = entity && previousRunId ? runMemoryChanges(calls, runs, previousRunId, entity, session.id, this.dependencies.registry) : []
        const applyChanges = entity ? runMemoryChanges(calls, runs, command.runId, entity, session.id, this.dependencies.registry) : []
        const plan = planMemorySync(this.memory, revertChanges, applyChanges)
        if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        this.store.transaction(() => {
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          this.store.saveSession(session)
        })
        const notice = formatMemoryNotice('version', plan)
        if (notice) this.dependencies.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
        break
      }
      case 'message.greeting': {
        const session = this.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('生成结束后才能切换开场白')
        this.messageEntry(session, command.messageId)
        selectInitialGreeting(session, command.messageId, command.index, this.store.executions(session.id).length > 0)
        this.store.saveSession(session); break
      }
      case 'execution.dismiss': {
        const session = this.store.session(command.sessionId)
        const rows = conversationRows(session.messages, this.store.executions(session.id), this.store.dismissedRunIds(session.id))
        const card = rows.find((row) => !row.message && row.attempts.at(-1)?.id === command.runId)
        if (!card || card.attempts.some((run) => run.status === 'running')) throw new Error('只能移除已结束且没有正文的执行卡片')
        this.store.dismissRuns(card.attempts.map(({ id }) => id))
        break
      }
      case 'message.delete': {
        const session = this.store.forMessage(this.session(command.sessionId, command.version),command.messageId)
        this.runs.assertMessageEditable(session.id, command.messageId)
        this.messageEntry(session, command.messageId)
        const position = session.messages.findIndex((message) => message.id === command.messageId)
        const target = session.messages[position]
        const previousMessageId = session.messages[position - 1]?.id ?? null
        const reanchorActions = (context: Session['context']) => {
          let changed = false
          for (const journal of Object.values(context.statusActionJournal ?? {})) for (const action of journal) {
            if (action.afterMessageId === command.messageId) { action.afterMessageId = previousMessageId; changed = true }
          }
          return changed
        }
        const entity = this.store.historicalEntity(session.entityId)
        const changes = entity && target?.runId ? runMemoryChanges(this.tools.calls(session.id), this.store.executions(session.id), target.runId, entity, session.id, this.dependencies.registry) : []
        const plan = planMemorySync(this.memory, changes, [])
        if (entity) this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        this.store.transaction(() => {
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          this.tools.excludeForMessage(session.id, command.messageId)
          new SpeechStore(this.store.db).removeMessage(session.id, command.messageId)
          for (const edits of Object.values(session.context.statusEdits ?? {})) delete edits[command.messageId]
          for (const actions of Object.values(session.context.statusActions ?? {})) delete actions[command.messageId]
          reanchorActions(session.context)
          if (session.scene) for (const id of this.store.scenes.contextOwners(session.id)) {
            if (id === session.entityId) continue
            const member = this.store.session(session.id, id)
            if (reanchorActions(member.context)) this.store.scenes.saveContext(session.id, id,
              { ...member.context, entries: member.context.entries.filter(entry => entry.source.kind !== 'message' || entry.source.messageId !== command.messageId) }, member.settings.speech)
          }
          session.messages = session.messages.filter((message) => message.id !== command.messageId)
          session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'message' || entry.source.messageId !== command.messageId)
          this.store.saveSession(session)
        })
        const notice = formatMemoryNotice('delete', plan)
        if (notice) this.dependencies.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
        break
      }
      case 'message.move': {
        const session = this.session(command.sessionId, command.version)
        this.runs.assertMessageEditable(session.id, command.messageId)
        const index = session.messages.findIndex((message) => message.id === command.messageId)
        const other = session.messages[index + (command.direction === 'up' ? -1 : 1)]
        if (other) this.runs.assertMessageEditable(session.id, other.id)
        move(session.messages, index, command.direction)
        this.store.saveSession(session); break
      }
      case 'processing.recover': {
        const session = this.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
        this.runs.recoverProcessing(session, command.runId, command.action); break
      }
      case 'status.action': case 'status.edit': case 'status.retry': case 'status.skip': {
        const session = this.session(command.sessionId, command.version)
        if (session.scene) {
          const owner = 'instanceId' in command ? session.scene.memberIds.find(id=>this.store.scenes.context(session.id,id)?.includedInstances.includes(command.instanceId)) : this.store.executions(session.id).find(r=>r.id===command.runId)?.speakerId
          if (owner && owner !== session.entityId) Object.assign(session,this.store.session(session.id,owner))
        }
        if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
        if (command.type === 'status.retry') { this.runs.retryStatus(session, command.runId); break }
        const entity = this.store.entity(session.entityId)
        const frame = sessionStatus(this.status, forSession(session), entity, session)
        if (!frame) throw new Error('当前会话未启用状态面板')
        const { view } = frame
        if (command.type === 'status.skip') {
          if (view.current?.runId !== command.runId || view.current.state !== 'failed') throw new Error('只能跳过当前回复未完成的结算')
          const turn = this.status.selected([command.runId]).get(command.runId)!
          this.status.save(command.runId, { ...turn, state: 'skipped', material: null, issue: undefined })
        } else {
          if (view.instanceId !== command.instanceId || view.groupId !== command.groupId) throw new Error('状态面板已变更，请重新打开')
          if (view.current?.state === 'failed') throw new Error('请先跳过或重试未完成的结算')
          const key = statusStateKey(view.instanceId, view.groupId)
          const anchor = frame.editAnchor
          if (command.type === 'status.action') {
            if (command.globalRevision !== global.revision || command.entityRevision !== entity.revision) throw new Error('状态面板配置已更新，请重新打开')
            const candidates = command.runId ? (view.current?.runId === command.runId ? view.replyActions : undefined) : view.design.actions
            const action = candidates?.find(({ id }) => id === command.actionId)
            if (!action) throw new Error(command.runId ? '此回复按钮已不可用，请查看最新回复' : '此状态面板没有该动作')
            const result = evaluateStatusAction(view.design.fields, view.values, action, !!command.runId)
            if (!result.ok) throw new Error(result.reason)
            const effect = statusActionEffect(action)
            if (effect.kind === 'chat.draft') return { kind: 'draft', text: effect.text }
            if (effect.kind === 'chat.send') {
              const intent = { type: 'send', text: effect.text, sessionId: session.id, version: session.version, speakerId: entity.id } as const
              return this.runs.start(entity, this.scenes.input(session, intent), intent).then(id => ({ kind: 'run', id }))
            }
            const startsReply = actionStartsReply(effect)
            const journal = (session.context.statusActionJournal ??= {})[key] ??= []
            journal.push({ id: randomUUID(), afterMessageId: session.messages.at(-1)?.id ?? null, label: action.label,
              event: statusActionEvent(action), changes: result.changes,
              ...(startsReply && { startsReply: true as const }), ...(command.runId && { replyAction: { runId: command.runId, id: action.id } }),
            })
            const previousEdit = session.context.statusEdits?.[key]?.[anchor]
            if (previousEdit) for (const { field } of result.changes) delete previousEdit[field]
            this.store.saveSession(session)
            if (startsReply) return this.generateForStatusAction(session.id, entity.id)
          } else {
            const next = applyStatusChanges(view.design.fields, view.values, command.changes, () => true)
            const edits = (session.context.statusEdits ??= {})[key] ??= {}
            const current = edits[anchor] ??= {}
            for (const { field } of command.changes) current[field] = next[field]
            this.store.saveSession(session)
          }
        }
        break
      }
      case 'scene.auto-reply': {
        this.sceneTurns.autoReply(this.session(command.sessionId, command.version))
        break
      }
      case 'send':
      case 'generate':
      case 'retry':
      case 'resume':
      case 'regenerate':
      case 'continue': {
        const session = this.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('本会话已有活动发言或状态结算')
        if ((command.type === 'send' || command.type === 'generate') && shouldChooseSpeaker(session)) {
          return this.sceneTurns.start(session, command).then((id) => id ? { kind: 'run', id } : { kind: 'done' })
        }
        const view=this.scenes.input(session,command)
        return this.runs.start(this.store.entity(view.entityId), view, command).then((id) => ({ kind: 'run', id }))
      }
      case 'tool.state': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        const entity = this.store.entity(session.entityId)
        const { registry, shared } = sessionModules(this.memory, this.status, forSession(session).forInstances(entity.instances), entity, session)
        const tool = resolveTools(entity, session, registry, shared).find((item) => item.info.key === command.key)
        if (!tool) throw new Error('工具不属于当前有效模块')
        if (tool.info.moduleManaged) throw new ToolError('此工具随所属模块启用，无需单独设置。')
        const preference = toolPreferenceKey(tool.info)
        session.context.disabledTools = session.context.disabledTools.filter((key) => key !== preference)
        if (!command.enabled) session.context.disabledTools.push(preference)
        this.store.saveSession(session); break
      }
      case 'tool.group': {
        const session = this.session(command.sessionId, command.version, command.memberId)
        this.assertIdle(session.id)
        if (command.memberId && !this.tools.contextGroups(session.id, command.memberId).some(item => item.id === command.groupId)) throw new ToolError('工具历史不属于选定成员')
        const group = this.tools.groups(session.id).find((item) => item.id === command.groupId)
        if (!group) throw new ToolError('工具历史不属于此会话')
        if (command.enabled && command.beforeMessageId !== null && !session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === command.beforeMessageId && entry.mode.kind === 'message')) throw new Error('位置需要是本会话普通消息之前')
        this.store.transaction(() => { this.tools.saveGroup(session.id, { ...group, enabled: command.enabled, beforeMessageId: command.beforeMessageId }); this.store.saveSession(session) }); break
      }
      case 'tool.group.delete': {
        const session = this.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        this.store.transaction(() => { this.tools.deleteGroup(session.id, command.groupId); this.store.saveSession(session) }); break
      }
      case 'search.key': this.dependencies.searchCredentials.save(command.provider, command.key); break
    }
    return { kind: 'done' }
  }
  private async generateForStatusAction(sessionId: string, speakerId: string): Promise<ChatResult> {
    try {
      // 面板动作已经提交。使用该成员的新状态直接生成，不提交草稿，也不再选人。
      const session = this.store.session(sessionId, speakerId)
      const intent = { type: 'generate', sessionId, version: session.version, speakerId } as const
      const view = this.scenes.input(session, intent)
      const id = await this.runs.start(this.store.entity(view.entityId), view, intent)
      return { kind: 'run', id }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '发生未知错误'
      return { kind: 'status-action', replyIssue: `动作已执行，但未能开始生成：${reason}。处理后可以直接生成回复，无需再次执行动作。` }
    }
  }
  async shutdown(): Promise<void> {
    this.titles.shutdown()
    const jobs = [...this.statusDesigns.values(), ...this.trials.values()]
    for (const job of jobs) job.controller.abort()
    await Promise.all([this.sceneTurns.shutdown(), this.runs.shutdown(), Promise.allSettled(jobs.map(({ done }) => done))])
  }
}
