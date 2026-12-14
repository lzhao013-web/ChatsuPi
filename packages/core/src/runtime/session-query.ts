import { participatingEntity, speakerSettings, activeInstance } from './scene-profile'
import { planLine } from './processing'
import type { Scenes } from './scenes'
import type { SceneTurns } from './scene-turns'
import { describeInput, estimateInput } from '../context/input-preview'
import { builtinTextCounter, type TokenCounterScope } from '../context/token-count'
import { resolveContextWindow } from '../pi/model-catalog'
import { hasImageInput, imageInputIssue } from '../pi/messages'
import { resolveChatModel, resolveThinkingCapability, thinkingIssue } from '../pi/models'
import type { ChatInputPreview, ChatInputPreviewQuery, ChatState, Entity, Session } from '../contracts/chat'
import { availableSessionTools, readSessionContext } from './session-view'
import { describeWorldBookActivity } from '../context/world-book-activity'
import type { WorldBookPreview } from '../contracts/world-books'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import { instantiatePreset } from '../modules/presets'
import { replyPublications } from './reply-publications'
import { resourceScope, SessionPresentation } from './resource-presentation'
import { IllustrationStore } from '../storage/illustrations'
import type { ChatStore } from '../storage/chat-store'
import type { RunService } from './runs'
import { prepareRunInput } from './run-input'
import { canRetry, continuationTarget, replacementTarget } from './operations'
import { checkpoint } from './checkpoint'
import type { SessionTitles } from './session-titles'
import { ProcessingStore } from '../storage/processing-store'
import { MemoryStore } from '../storage/memory-store'
import { sessionModules } from './session-modules'
import { memoryWriteMessageIds } from './memory-sync'
import { ToolStore } from '../storage/tool-store'
import { toolConnectionKey } from './tool-permissions'
import { resolveSessionSettings, connectionProvider, sessionThinkingOverride } from '../contracts/configuration'
import { StatusStore } from '../storage/status-store'
import { panelResourceReceiver } from './status-panel'
import type { ChatDependencies } from './chat-dependencies'
import { projectReferences } from '../context/references'

export class SessionQuery {
  private readonly memory: MemoryStore
  private readonly status: StatusStore
  private readonly tools: ToolStore
  constructor(private readonly store: ChatStore, private readonly scenes: Scenes,
    private readonly runs: RunService, private readonly sceneTurns: SceneTurns, private readonly titles: SessionTitles,
    private readonly dependencies: Pick<ChatDependencies, 'registry' | 'catalog' | 'credentials' | 'searchCredentials' | 'selectTokenCounter' | 'reportedImageInput'>) {
    this.memory = new MemoryStore(store.db)
    this.status = new StatusStore(store.db)
    this.tools = new ToolStore(store.db)
  }

  readMemberSettings(session: Session, field: 'tools' | 'context' | 'toolGroups') {
    if (field === 'toolGroups') {
      return this.tools.contextGroups(session.id, session.scene && session.entityId).map(({ id, enabled, beforeMessageId }) => ({ id, enabled, beforeMessageId }))
    }
    const entity = this.scenes.speaker(session)
    const { scope } = resolveSessionSettings(this.store.configs.global(), speakerSettings(session))
    const base = this.dependencies.registry.forSession(scope).forInstances(entity.instances)
    if (field === 'context') {
      const { includedInstances, instanceStates, readOnlyMemory, customMacros, variableOverrides, resourceSelections } = session.context
      const { entries } = projectReferences(entity, session, base)
      return { entries, includedInstances, instanceStates, readOnlyMemory, customMacros, variableOverrides, resourceSelections }
    }
    const includes = resourceScope(entity, session.context, session.messages)
    const { registry, shared } = sessionModules(this.memory, this.status, base, entity, session, {
      processing: new ProcessingStore(this.store.db), replies: replyPublications(this.store, session.id, this.store.executions(session.id)).filter(includes),
      illustrations: new IllustrationStore(this.store.db).resources(session.id), entities: () => this.store.entityCatalog().entities, settling: this.runs.settling(session.id),
    })
    return availableSessionTools(entity, session, registry, shared).tools.map(({ key, name, enabled, instanceId }) => ({ id: key, key, name, enabled, instanceId }))
  }

  private counter(scope: TokenCounterScope): Parameters<typeof estimateInput>[2] {
    const select = this.dependencies.selectTokenCounter
    return select ? (input) => select(input, scope) : () => ({ countText: builtinTextCounter(scope.modelId) })
  }
  async load(sessionId: string | null): Promise<ChatState> {
    this.store.configs.flush()
    const global = this.store.configs.global()
    const presets = this.store.configs.presets().presets.map((preset) => ({ ...preset, modules: preset.modules.map((item) => this.dependencies.registry.normalize(item)) }))
    const { entities, unavailableEntities } = this.store.entityCatalog()
    const active = this.runs.list()
    const session = sessionId ? this.settingsSession(sessionId) : null
    const original = session && entities.find(item => item.id === session.entityId)
    const entity = session && original && participatingEntity(original, session.scene?.options, this.dependencies.registry, session.context)
    const resolved = entity && session ? resolveSessionSettings(global, speakerSettings(session)) : null
    const scoped = entity && resolved ? this.dependencies.registry.forSession(resolved.scope).forInstances(entity.instances) : this.dependencies.registry.forGlobal(global)
    const modelThinking = Object.fromEntries(global.models.map((item) => {
      const connection = global.connections.find((entry) => entry.id === item.connectionId)!
      return [item.id, resolveThinkingCapability({
        provider: connectionProvider(connection, item.modelId), maxTokens: item.maxTokens, temperature: item.temperature,
        ...(item.thinkingLevel === undefined ? {} : { thinkingLevel: item.thinkingLevel }),
        ...(item.capabilities ? { capabilities: item.capabilities } : {}),
      })]
    }))
    const scenes = this.store.scenes.groups()
    const sceneStatus: NonNullable<ChatState['sceneStatus']> = {}
    for (const scene of scenes) {
      for (const i of scene.options?.instances ?? []) {
        const binding = i.enabled && scoped.statusPanel(i)
        if (!binding) continue
        const { group, initialValues } = binding
        const values = this.status.sceneValues(scene.id, i.instanceId, group.id, '', group.fields, initialValues, scene.options?.memberFields)
        sceneStatus[scene.id] = Object.fromEntries(Object.entries(values).filter(([id]) => !scene.options?.memberFields?.includes(id)))
      }
    }
    const catalog = {
      guideEntityId: this.store.guide()?.entityId ?? null,
      scenes, sceneStatus, global, presets, unavailableEntities, modelThinking, models: this.dependencies.catalog, modules: scoped.list(),
      entities: entities.map((item) => ({ ...item, instances: item.instances.map((instance) => scoped.normalize(instance)) })),
      presetIssues: Object.fromEntries(presets.map((preset) => [preset.id, scoped.issues(instantiatePreset(preset))])),
      entityLibrary: this.store.library.entries(), pinnedEntityIds: this.store.pinnedEntityIds(), sessions: this.store.sessions(), active, generatingTitles: this.titles.generating(),
      sceneTurn: sessionId === null ? null : this.sceneTurns.activity(sessionId),
      connectionCredentials: Object.fromEntries(global.connections.map((connection) => [connection.id, this.dependencies.credentials.has(connectionProvider(connection, 'credential'), connection.id)])),
      searchCredentials: { tavily: this.dependencies.searchCredentials.has('tavily'), exa: this.dependencies.searchCredentials.has('exa') },
    }
    if (!session || !entity || !resolved) return { ...catalog,
      ...(session ? { selection: 'unavailable', unavailableSessionEntityId: session.entityId } as const : { selection: 'none', unavailableSessionEntityId: null } as const),
      session: null, currentEntity: null, sessionModel: null, sessionThinking: null, hasCredential: false, contextUsage: null, preview: null,
      generation: { regenerate: null, continue: null, retry: null, resume: null }, worldBookPreview: null, statusPanel: null, moduleIssues: {}, replyRegex: { rules: [], issue: null },
      illustrations: [], tools: [], toolCalls: [], toolGroups: [], toolGrants: [], toolConnectionKey: null, executions: [], runSteps: [], memoryBooks: [], memoryWriteMessageIds: [],
    }
    const executions = this.store.executions(session.id), latest = executions.at(-1)
    const publications = replyPublications(this.store, session.id, executions)
    const illustrations = new IllustrationStore(this.store.db), illustrationResources = illustrations.resources(session.id)
    const presentation = new SessionPresentation()
    const scopeMember = (member: Entity, view: Session, base: ModuleRegistry) => {
      const includes = resourceScope(member, view.context, view.messages)
      const result = sessionModules(this.memory, this.status, base, member, view, { processing: new ProcessingStore(this.store.db), replies: publications.filter(includes), illustrations: illustrationResources, entities: () => entities, settling: this.runs.settling(view.id) })
      if (!session.scene || session.scene.memberIds.includes(member.id)) {
        const panel = result.panel?.view
        presentation.addMember(member, view.context, result.registry, includes, panel && new Map([[panel.instanceId, panelResourceReceiver(panel)]]))
      }
      return result
    }
    const { books, registry, shared, panel } = scopeMember(entity, session, scoped)
    const options = session.scene?.options
    const environment = options?.instances ?? []
    // 环境只读公共字段和场景默认配置，切换下一位不应切换公共画面。
    const sceneRegistry = session.scene && registry.withRuntimeContext({
      imageLibrary: options?.imageLibrary, entityAppearance: options?.appearance, publicField: undefined,
      statusCurrent: new Map(environment.map(i => [i.instanceId, sceneStatus[session.scene!.id] ?? {}])),
    }).withEntityContent({ name: session.scene.name, appearance: options?.appearance, imageLibrary: options?.imageLibrary, instances: environment })
    const visuals = sceneRegistry
      ? environment.filter(i => i.enabled).map(i => sceneRegistry.visuals(i)).find(Boolean)
      : entity.instances.filter(i => activeInstance(session.context, i)).map(i => registry.visuals(i)).find(Boolean)
    this.scenes.rules(session)
    const publicMessages = session.scene ? session.context.entries.filter(({ source }) => source.kind === 'message') : []
    const memberViews: ChatState['memberViews'] = session.scene && Object.fromEntries(Object.keys(session.scene.rulesBySpeaker ?? {}).filter(id => entities.some(e => e.id === id)).map(id => {
      const context = this.store.scenes.context(session.id, id)!
      const member = participatingEntity(entities.find(e => e.id === id)!, options, scoped, context)
      const memberSession = { ...session, entityId: id, context: { ...context, entries: [...context.entries, ...publicMessages] } }
      const scopedMember = id === session.entityId ? { panel, registry } : scopeMember(member, memberSession, this.dependencies.registry.forSession(resolveSessionSettings(global, speakerSettings(memberSession)).scope))
      const look = member.instances.filter(i => !environment.includes(i) && activeInstance(context, i)).map(i => scopedMember.registry.visuals(i)).find(Boolean)?.look
      return [id, { entity: member, look, context, rules: session.scene!.rulesBySpeaker![id], panel: scopedMember.panel?.view ?? null }]
    }))
    const groups = this.tools.contextGroups(session.id,session.scene && entity.id)
    const { moduleIssues, replyRegex, tools, entries, messageEntries, preview } = await readSessionContext(entity, session, registry, shared, groups, global.operationTimeouts?.regex)
    const target = replacementTarget(session), continuation = continuationTarget(session)
    const toolCalls = this.tools.calls(session.id), dismissedRunIds = this.store.dismissedRunIds(session.id)
    const retained = latest && canRetry(latest) ? checkpoint(session, executions, latest,
      session.scene && latest.speakerId !== entity.id ? this.tools.groups(session.id) : groups, toolCalls, dismissedRunIds) : null
    const estimate = preview.ok ? estimateInput(preview.value, tools.filter((tool) => tool.enabled && !tool.issue && !tool.afterReply), this.counter({
      modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
    })) : null
    return { ...catalog, memberViews, selection: 'session', unavailableSessionEntityId: null, messageEntries,
      session: { ...session, context: { ...session.context, entries } }, currentEntity: { ...entity, instances: entity.instances.map(i => scoped.normalize(i)) },
      sessionModel: resolved.model, hasCredential: this.dependencies.credentials.has(resolved.model.provider, resolved.connection.id),
      sessionThinking: { capability: modelThinking[resolved.profile.id], modelDefault: resolved.profile.thinkingLevel ?? null,
        sessionOverride: sessionThinkingOverride(speakerSettings(session)) ?? null, effective: resolved.model.thinkingLevel ?? null, issue: thinkingIssue(resolved.model) },
      preview, contextUsage: { ...resolveContextWindow(resolved.model), estimatedInputTokens: estimate?.total ?? null, tokensBySource: estimate?.tokensBySource ?? {} },
      generation: { regenerate: target ? { messageId: target } : null, continue: continuation ? { messageId: continuation } : null,
        retry: latest && canRetry(latest) ? { runId: latest.id, result: latest.result } : null,
        resume: latest && retained ? { runId: latest.id, result: latest.result, issue: retained.issue } : null },
      worldBookPreview: preview.ok ? { ok: true, books: describeWorldBookActivity(preview.value, session, global.worldBooks ?? [], null) } : { ok: false, error: preview.error },
      moduleIssues, replyRegex, tools, executions, dismissedRunIds, statusPanel: panel?.view ?? null,
      memoryWriteMessageIds: memoryWriteMessageIds(session, executions, toolCalls), memoryBooks: books.map(({ instanceId, scope, name, revision, entries, id }) => ({ instanceId, scope, name, revision, entries, lockedBy: this.runs.memoryOwner(id) })),
      ...(visuals && { visuals }), ...presentation.distribute(publications), illustrations: illustrations.list(session.id), toolCalls, toolGroups: groups,
      toolConnectionKey: toolConnectionKey(resolved.connection),
      toolGrants: [...this.runs.rules(session.id), ...this.tools.grants(session.id, session.scene ? undefined : entity.id)], runSteps: this.tools.steps(session.id),
    }
  }
  private async compileInputPreview(query: ChatInputPreviewQuery) {
    const session = this.scenes.input(this.session(query.sessionId, query.version),query)
    const entity = this.scenes.speaker(session)
    const input = prepareRunInput(this.store, this.dependencies.registry, entity, session, query, null)
    return { ...input, entity, session, draftId: input.user?.id ?? null, compiled: await input.compile() }
  }
  async previewWorldBooks(query: ChatInputPreviewQuery): Promise<WorldBookPreview> {
    const { session, draftId, compiled, resolved } = await this.compileInputPreview(query)
    return compiled.ok
      ? { ok: true, books: describeWorldBookActivity(compiled.value, session, resolved.scope.worldBooks ?? [], draftId) }
      : { ok: false, error: compiled.error }
  }
  async previewInput(query: ChatInputPreviewQuery): Promise<ChatInputPreview> {
    const { session, operation, resolved, registry, entity, groups, draftId, compiled, tools: enabledTools, plan, retained, processingTrigger, global } = await this.compileInputPreview(query)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    if (compiled.value.messages.some(hasImageInput)) {
      const reported = this.dependencies.reportedImageInput?.(resolved.connection.id, resolved.model.provider.modelId)
      if (!resolveChatModel(resolved.model, reported).model.input.includes('image')) return { ok: false, error: imageInputIssue }
    }
    const tools = enabledTools().map((tool) => tool.info)
    return {
      ok: true,
      speakerId: entity.id,
      scope: draftId ? 'draft' : operation.result.kind === 'replace' ? 'replacement' : operation.result.kind === 'extend' ? 'continuation' : 'saved',
      processing: plan.map(p => retained && p.stage === 'before' ? `发送前 · ${p.name} · 不重新执行` : planLine(p, processingTrigger)),
      window: resolveContextWindow(resolved.model), modelName: resolved.profile.name,
      ...describeInput(compiled.value, session, entity, registry.list(), tools, groups, draftId, this.counter({
        modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
      })),
    }
  }
  historyIndex(sessionId: string, before: string | null) {
    this.store.session(sessionId)
    return this.store.historyIndex(sessionId, before)
  }
  historyInput(sessionId: string, runId: string) { return this.store.inputJson(sessionId, runId) }
  historyRequest(sessionId: string, runId: string, sequence: number) { return this.store.request(sessionId, runId, sequence) }
  history(sessionId: string, before: string | null) {
    this.store.session(sessionId)
    return this.store.history(sessionId, before)
  }
  settingsSession(id: string, memberId?: string): Session {
    const session = this.store.session(id, memberId ?? this.runs.list().find(run => run.sessionId === id)?.speakerId)
    if (memberId && !session.scene?.memberIds.includes(memberId)) throw new ToolError('指定成员不在这段多人会话中，请重新查询成员名单。')
    return session
  }
  session(id: string, version: number, memberId?: string): Session {
    const session = this.settingsSession(id, memberId)
    if (session.version !== version) throw new ToolError('会话已更新，请重新加载后操作')
    return session
  }
}
