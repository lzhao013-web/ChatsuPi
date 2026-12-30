import { DataTables } from '../storage/data-tables'
import { randomUUID } from 'node:crypto'
import { includedToolIds } from '../context/archives'
import { participatingEntity, speakerSettings, activeInstance } from './scene-profile'
import { planLine } from './processing'
import { contextBudget } from '../contracts/compression'
import type { Scenes } from './scenes'
import type { SceneTurns } from './scene-turns'
import { describeInput, estimateInput } from '../context/input-preview'
import { builtinTextCounter, type TokenCounterScope } from '../context/token-count'
import { resolveContextWindow } from '../pi/model-catalog'
import { hasImageInput, imageInputIssue } from '../pi/messages'
import { resolveChatModel, resolveThinkingCapability, thinkingIssue } from '../pi/models'
import type { ChatInputPreview, ChatInputPreviewQuery, ChatState, DraftPreview, Entity, FullChatState, Session } from '../contracts/chat'
import { availableSessionTools, readSessionContext } from './session-view'
import { describeWorldBookActivity } from '../context/world-book-activity'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import { instantiatePreset } from '../modules/presets'
import { replyPublications } from './reply-publications'
import { replySelections } from '../contracts/reply-selection'
import { ReplyRelations } from '../contracts/reply-relations'
import { resourceScope, SessionPresentation } from './resource-presentation'
import { IllustrationStore } from '../storage/illustrations'
import type { ChatStore } from '../storage/chat-store'
import type { RunService } from './runs'
import { prepareRunInput } from './run-input'
import { versionToolGroups } from './reply-versions'
import { canRetry, continuationTarget, replacementTarget } from './operations'
import { checkpoint } from './checkpoint'
import type { SessionTitles } from './session-titles'
import { ProcessingStore } from '../storage/processing-store'
import { MemoryStore } from '../storage/memory-store'
import { sessionModules } from './session-modules'
import { memoryWriteMessageIds } from './memory-sync'
import { ToolStore } from '../storage/tool-store'
import { toolGroupIndex } from '../contracts/tool-view'
import { toolConnectionKey } from './tool-permissions'
import { resolveSessionScope, resolveSessionSettings, connectionProvider, sessionThinkingOverride } from '../contracts/configuration'
import { StatusStore } from '../storage/status-store'
import { panelResourceReceiver } from './status-panel'
import type { ChatDependencies } from './chat-dependencies'
import { projectReferences } from '../context/references'
import { previewContext } from '../context/compile'
import { diagnoseInstance, type DiagnosticView } from './session-diagnostics'
import { sceneMemberFields } from '../contracts/status-panel'

export class SessionQuery {
  private readonly memory: MemoryStore
  private readonly status: StatusStore
  private readonly tools: ToolStore
  constructor(private readonly store: ChatStore, private readonly scenes: Scenes,
    private readonly runs: RunService, private readonly sceneTurns: SceneTurns, private readonly titles: SessionTitles,
    private readonly dependencies: Pick<ChatDependencies, 'registry' | 'catalog' | 'credentials' | 'searchCredentials' | 'selectTokenCounter' | 'reportedImageInput' | 'emit'>) {
    this.memory = new MemoryStore(store.db)
    this.status = new StatusStore(store.db)
    this.tools = new ToolStore(store.db)
  }

  contextGroups(session: Session) {
    return versionToolGroups(session, new ReplyRelations(session, this.store.executions(session.id)), this.tools.groups(session.id, session.scene && session.entityId))
  }

  readMemberSettings(session: Session, field: 'tools' | 'context' | 'toolGroups') {
    if (field === 'toolGroups') {
      return this.contextGroups(session).filter(group => !group.otherVersion).map(({ id, enabled, beforeMessageId }) => ({ id, enabled, beforeMessageId }))
    }
    const entity = this.scenes.speaker(session)
    const scope = resolveSessionScope(this.store.configs.global(), speakerSettings(session))
    const base = this.dependencies.registry.forSession(scope).forInstances(entity.instances)
    if (field === 'context') {
      const { includedInstances, instanceStates, readOnlyMemory, customMacros, variableOverrides, resourceSelections } = session.context
      const { entries } = projectReferences(entity, session, base)
      return { entries, includedInstances, instanceStates, readOnlyMemory, customMacros, variableOverrides, resourceSelections }
    }
    const { registry, shared } = this.memberModules(session, entity, base)
    return availableSessionTools(entity, session, registry, shared).tools.map(({ key, name, enabled, instanceId }) => ({ id: key, key, name, enabled, instanceId }))
  }

  private memberModules(session: Session, entity: Entity, base: ModuleRegistry) {
    const includes = resourceScope(entity, session.context, session.messages)
    return sessionModules(this.memory, this.status, base, entity, session, {
      tables: new DataTables(this.store.db), processing: new ProcessingStore(this.store.db), replies: replyPublications(this.store, session.id, this.store.executions(session.id)).filter(includes),
      illustrations: new IllustrationStore(this.store.db).resources(session.id), entities: () => this.store.entityCatalog().entities, settling: this.runs.settling(session.id),
    })
  }

  async diagnose({ target, memberId, capability, instanceId }: { target: string; memberId?: string; capability: string; instanceId?: string }) {
    const session = this.settingsSession(target, memberId)
    if (session.scene && !memberId) throw new ToolError('多人会话请先查询 session / roster，再指定要诊断的成员 memberId。')
    const result = { scope: 'session', sessionId: session.id, ...(memberId ? { memberId } : { entityId: session.entityId }), capability }
    const member = session.scene?.options?.members?.[session.entityId]
    if (capability === 'preset') return { ...result, inherited: false, reason: '预设只在创建实体时复制模块，不持续继承。改预设不会更新已有实体或会话。' }
    const global = this.store.configs.global()
    const scope = resolveSessionScope(global, speakerSettings(session))
    if (capability === 'model' && !scope.modelProfileId) return { ...result, reason: '会话尚未选择模型。' }
    if (capability === 'model') return { ...result, modelProfileId: scope.modelProfileId, source: member?.modelProfileId ? 'member' : 'session',
      ...(member?.modelProfileId && { sessionModelProfileId: session.settings.modelProfileId }),
      reason: member?.modelProfileId ? '场景成员指定的模型优先于会话选择，对已有会话也生效。' : '使用本会话已选模型。场景和全局默认模型只用于初始化新会话。',
    }
    const descriptor = this.dependencies.registry.list().find(m => m.moduleId === capability)
    if (!descriptor) throw new ToolError('未找到此模块。请从 catalog / modules 确认模块 ID。', { code: 'unavailable' })
    const entity = this.scenes.speaker(session)
    const instances = entity.instances.filter(i => i.moduleId === capability && (!instanceId || i.instanceId === instanceId))
    if (instanceId && !instances.length) {
      const original = this.store.entity(session.entityId).instances
      const matches = (i: Entity['instances'][number]) => i.instanceId === instanceId && i.moduleId === capability
      if (member?.instances && original.some(matches)) return { ...result, installed: false, assembly: 'member', reason: '成员独立装配替代了实体默认装配，此实例不参与本场景。' }
      if ((member?.instances ?? original).some(matches)) return { ...result, installed: true, instances: [{ instanceId, active: false,
        reasons: ['场景公共模块已接管同类个人模块。个人配置和覆盖仍保留。'] }] }
      throw new ToolError('指定实例不属于当前成员的此模块，请核对 instanceId 和成员装配。', { code: 'target_not_found' })
    }
    const assembly = member?.instances ? 'member' : 'entity'
    if (!instances.length) return { ...result, assembly, installed: false, reason: member?.instances
      ? '该成员的独立装配替代了整套实体默认模块，当前没有装配此模块。' : '当前未装配此模块。' }
    const base = this.dependencies.registry.forSession(scope).forInstances(entity.instances)
    let view: DiagnosticView | undefined
    const needsContext = !!descriptor.resourceBinding || (descriptor.hasContextEntries && !descriptor.memoryBook)
    if ((needsContext || descriptor.hasTools) && instances.some(i => activeInstance(session.context, i) && !base.configurationIssue(i))) {
      const { registry, shared, books } = this.memberModules(session, entity, base)
      const { tools, mainTools } = availableSessionTools(entity, session, registry, shared)
      view = { books, tools, mainTools }
      if (needsContext) {
        this.scenes.rules(session)
        const groups = this.contextGroups(session)
        view.preview = await previewContext(entity, session, registry, { kind: 'append' }, groups, true, global.operationTimeouts?.regex, { mainTools: () => mainTools })
      }
    }
    return { ...result, installed: true, instances: instances.map(i => diagnoseInstance(session, i, descriptor, base, view)),
      ...(descriptor.usesWorkspaceDirectory && { workspaceConfigured: !!scope.workspaceDirectory }),
      ...(descriptor.hasTools && { authorization: '可见只表示工具能提供给主模型，不代表已授权执行。实际调用仍按资源和操作检查授权。' }),
    }
  }

  private counter(scope: TokenCounterScope): Parameters<typeof estimateInput>[2] {
    const select = this.dependencies.selectTokenCounter
    return select ? (input) => select(input, scope) : () => ({ countTexts: builtinTextCounter(scope.modelId) })
  }
  toolCall(sessionId: string, runId: string, callId: string) {
    return this.tools.call(sessionId, runId, callId)
  }
  toolMessages(sessionId: string, ids: string[]) {
    const session = this.settingsSession(sessionId)
    const groups = this.tools.selectedGroups(session.id, ids, session.scene && session.entityId)
    if (groups.length !== new Set(ids).size) throw new Error('工具历史已删除或不属于当前会话成员')
    return Object.fromEntries(groups.map(group => [group.id, group.messages]))
  }
  load(sessionId: string | null) { return this.read(sessionId) }
  async workspace(sessionId: string | null, deferUsage = false): Promise<ChatState> {
    const state = await this.read(sessionId, 'workspace', deferUsage)
    if (!state.session) { this.tools.clearWorkspace(); return state }
    // 预算与世界书保留全部文本和图片计数，工作区只需要条目，不跨进程传输原生消息和正文载体。
    const { preview } = state
    const view = { ...state, toolGroups: state.toolGroups.map(toolGroupIndex) }
    if (!preview.ok) return view
    const { items, order, bindings, variableErrors, resourceErrors, activeArchives, archivedTools, outputCarrier } = preview.value
    return { ...view, preview: { ok: true, value: { items, order, bindings, variableErrors, resourceErrors, activeArchives, archivedTools,
      ...(outputCarrier && { outputCarrier: true }) } } }
  }
  private read(sessionId: string | null): Promise<FullChatState>
  private read(sessionId: string | null, mode: 'workspace', deferUsage: boolean): Promise<ChatState>
  private async read(sessionId: string | null, mode?: 'workspace', deferUsage = false): Promise<ChatState> {
    this.store.configs.flush()
    const global = this.store.configs.global()
    const presets = this.store.configs.presets().presets.map((preset) => ({ ...preset, modules: preset.modules.map((item) => this.dependencies.registry.normalize(item)) }))
    const { entities, unavailableEntities } = this.store.entityCatalog()
    const active = this.runs.list()
    const session = sessionId ? this.settingsSession(sessionId) : null
    const original = session && entities.find(item => item.id === session.entityId)
    const entity = session && original && participatingEntity(original, session.scene?.options, this.dependencies.registry, session.context)
    const settings = entity && session ? speakerSettings(session) : null
    const resolved = settings?.modelProfileId ? resolveSessionSettings(global, settings) : null
    const scope = settings && (resolved?.scope ?? resolveSessionScope(global, settings))
    const scoped = entity && scope ? this.dependencies.registry.forSession(scope).forInstances(entity.instances) : this.dependencies.registry.forGlobal(global)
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
        const personal = sceneMemberFields(i, scene.options)
        const { values } = this.status.sceneState(scene.id, i.instanceId, group.id, '', group.fields, initialValues, personal)
        const panels = sceneStatus[scene.id] ??= {}
        panels[i.instanceId] = Object.fromEntries(Object.entries(values).filter(([id]) => !personal.includes(id)))
      }
    }
    const catalog = {
      guideEntityId: this.store.guide()?.entityId ?? null, initialSessions: this.store.initial.summaries(),
      scenes, sceneStatus, global, presets, unavailableEntities, modelThinking, models: this.dependencies.catalog, modules: scoped.list(),
      entities: entities.map((item) => ({ ...item, instances: item.instances.map((instance) => scoped.normalize(instance)) })),
      presetIssues: Object.fromEntries(presets.map((preset) => [preset.id, scoped.issues(instantiatePreset(preset))])),
      entityLibrary: this.store.library.entries(), pinnedEntityIds: this.store.pinnedEntityIds(), pinnedOwnerIds: this.store.pinnedOwnerIds(), sessions: this.store.sessions(), active, generatingTitles: this.titles.generating(),
      sceneTurn: sessionId === null ? null : this.sceneTurns.activity(sessionId),
      connectionCredentials: Object.fromEntries(global.connections.map((connection) => [connection.id, this.dependencies.credentials.has(connectionProvider(connection, 'credential'), connection.id)])),
      searchCredentials: { tavily: this.dependencies.searchCredentials.has('tavily'), exa: this.dependencies.searchCredentials.has('exa') },
    }
    if (!session || !entity || !scope) return { ...catalog,
      ...(session ? { selection: 'unavailable', unavailableSessionEntityId: session.entityId } as const : { selection: 'none', unavailableSessionEntityId: null } as const),
      session: null, currentEntity: null, sessionModel: null, sessionThinking: null, hasCredential: false, contextUsage: null, preview: null,
      generation: { regenerate: null, continue: null, retry: null, resume: null }, worldBookPreview: null, statusPanel: null, moduleIssues: {}, replyRegex: { rules: [], issue: null },
      illustrations: [], tools: [], toolCalls: [], toolGroups: [], toolGrants: [], toolConnectionKey: null, executions: [], runSteps: [], memoryBooks: [], memoryWriteMessageIds: [], tableWriteMessageIds: [],
    }
    const executions = this.store.executions(session.id), latest = executions.at(-1)
    const dismissedRunIds = this.store.dismissedRunIds(session.id)
    const relations = new ReplyRelations(session, executions)
    const running = active.find(run => run.sessionId === session.id)
    const selections = replySelections(relations, running, dismissedRunIds)
    const focus = new Map(selections.map(row => [row.replyId, row.focus]))
    const replacing = running?.result.kind === 'replace' && focus.get(running.replyId)?.kind === 'attempt'
      ? this.runs.panelInputs(session.id, running.runId) : undefined
    const publications = replyPublications(this.store, session.id, executions)
    const visible = publications.filter(resource => {
      const source = focus.get(resource.messageId)
      return source?.kind === 'saved' ? source.versionKey === resource.versionKey
        : source?.kind === 'execution' && source.runIds.includes(resource.versionKey)
    })
    const illustrations = new IllustrationStore(this.store.db), illustrationResources = illustrations.resources(session.id)
    const presentation = new SessionPresentation()
    const scopeMember = (member: Entity, view: Session, base: ModuleRegistry) => {
      const includes = resourceScope(member, view.context, view.messages)
      const result = sessionModules(this.memory, this.status, base, member, view, { tables: new DataTables(this.store.db), processing: new ProcessingStore(this.store.db), replies: publications.filter(includes), illustrations: illustrationResources, entities: () => entities, settling: this.runs.settling(view.id), replacing })
      for (const { view: panel } of result.panels) {
        panel.turns = panel.turns.filter(turn => {
          const source = focus.get(turn.messageId)
          return source?.kind === 'saved' && source.runId === turn.runId
        })
        if (panel.current && !panel.turns.includes(panel.current)) {
          const { state, issue } = panel.current
          panel.previousTurn = { state, issue }
          panel.current = null
          delete panel.replyActions
        }
      }
      if (!session.scene || session.scene.memberIds.includes(member.id)) {
        const receivers = new Map(result.panels.map(({ view }) => [view.instanceId, panelResourceReceiver(view)]))
        presentation.addMember(member, view.context, result.registry, includes, receivers)
      }
      return result
    }
    const { books, registry, shared, panels, dice } = scopeMember(entity, session, scoped)
    const statusPanels = panels.map(p => p.view)
    const options = session.scene?.options
    const environment = options?.instances ?? []
    // 本场情况属于整段会话。公共画面不读取下一位成员的私人覆盖。
    const sceneRegistry = session.scene && registry.withRuntimeContext({
      imageLibrary: options?.imageLibrary, entityAppearance: options?.appearance, publicField: undefined, tableValue: undefined,
      statusCurrent: new Map(environment.map(i => [i.instanceId, sceneStatus[session.scene!.id]?.[i.instanceId] ?? {}])),
    }).withEntityContent({ name: session.scene.name, sceneSituation: session.scene.situation, appearance: options?.appearance, imageLibrary: options?.imageLibrary, instances: environment })
    const visuals = sceneRegistry
      ? environment.filter(i => i.enabled).map(i => sceneRegistry.visuals(i)).find(Boolean)
      : entity.instances.filter(i => activeInstance(session.context, i)).map(i => registry.visuals(i)).find(Boolean)
    this.scenes.rules(session)
    const publicMessages = session.scene ? session.context.entries.filter(({ source }) => source.kind === 'message') : []
    const memberViews: ChatState['memberViews'] = session.scene && Object.fromEntries(Object.keys(session.scene.rulesBySpeaker ?? {}).filter(id => entities.some(e => e.id === id)).map(id => {
      const context = this.store.scenes.context(session.id, id)!
      const member = participatingEntity(entities.find(e => e.id === id)!, options, scoped, context)
      const memberSession = { ...session, entityId: id, context: { ...context, entries: [...context.entries, ...publicMessages] } }
      const scopedMember = id === session.entityId ? { panels, registry, dice }
        : scopeMember(member, memberSession, this.dependencies.registry.forSession(resolveSessionScope(global, speakerSettings(memberSession))))
      const look = member.instances.filter(i => !environment.includes(i) && activeInstance(context, i)).map(i => scopedMember.registry.visuals(i)).find(Boolean)?.look
      const views = scopedMember.panels.map(p => p.view)
      return [id, { dice: scopedMember.dice, entity: member, look, context, rules: session.scene!.rulesBySpeaker![id], panels: views, panel: views[0] ?? null }]
    }))
    const history = mode === 'workspace' ? this.tools.workspace(session.id) : null
    const savedGroups = history?.groups ?? this.tools.groups(session.id, session.scene && entity.id)
    const groups = versionToolGroups(session, relations, savedGroups)
    const { moduleIssues, replyRegex, tools, entries, messageEntries, preview } = await readSessionContext(entity, session, registry, shared, groups, global.operationTimeouts?.regex)
    const target = replacementTarget(session), continuation = continuationTarget(session)
    const toolCalls = history?.calls ?? this.tools.calls(session.id)
    const retained = latest && canRetry(latest) ? checkpoint(session, relations, latest,
      !history && session.scene && latest.speakerId !== entity.id ? this.tools.groups(session.id, latest.speakerId) : savedGroups, toolCalls, dismissedRunIds) : null
    let estimate = preview.ok ? estimateInput(preview.value, tools.filter((tool) => tool.enabled && !tool.issue && !tool.afterReply), resolved ? this.counter({
      modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
    }) : undefined) : null
    let pendingId: string | undefined
    if (estimate instanceof Promise) {
      if (deferUsage) {
        // 同一会话版本也可能切换词表或重新展开宏，结果只属于发起计数的那份快照。
        const id = randomUUID()
        pendingId = id
        void estimate.catch(() => null).then(result => this.dependencies.emit({ type: 'context.usage', sessionId: session.id, pendingId: id, estimate: result }))
        estimate = null
      } else estimate = await estimate
    }
    return { ...catalog, memberViews, selection: 'session', unavailableSessionEntityId: null, messageEntries,
      session: { ...session, context: { ...session.context, entries } }, currentEntity: { ...entity, instances: entity.instances.map(i => scoped.normalize(i)) },
      sessionModel: resolved?.model ?? null, hasCredential: !!resolved && this.dependencies.credentials.has(resolved.model.provider, resolved.connection.id),
      sessionThinking: resolved && { capability: modelThinking[resolved.profile.id], modelDefault: resolved.profile.thinkingLevel ?? null,
        sessionOverride: sessionThinkingOverride(speakerSettings(session)) ?? null, effective: resolved.model.thinkingLevel ?? null, issue: thinkingIssue(resolved.model) },
      preview, contextUsage: { ...(resolved ? resolveContextWindow(resolved.model) : { contextWindow: null, source: 'unknown' as const }), ...(pendingId && { pendingId }), estimatedInputTokens: estimate?.total ?? null, tokensBySource: estimate?.tokensBySource ?? {},
        toolGroupIds: preview.ok ? includedToolIds(preview.value) : [] },
      generation: { regenerate: target ? { messageId: target } : null, continue: continuation ? { messageId: continuation } : null,
        retry: latest && canRetry(latest) ? { runId: latest.id, result: latest.result, ...(latest.processing?.recovery === 'compression' ? { compressionFailed: true } : {}) } : null,
        resume: latest && retained ? { runId: latest.id, result: latest.result, issue: retained.issue } : null },
      worldBookPreview: preview.ok ? { ok: true, books: describeWorldBookActivity(preview.value, session, global.worldBooks ?? [], null) } : { ok: false, error: preview.error },
      dice, moduleIssues, replyRegex, tools, executions, dismissedRunIds, replySelections: selections, statusPanels, statusPanel: statusPanels[0] ?? null,
      tableWriteMessageIds: new DataTables(this.store.db).writeMessageIds(relations.saved),
      memoryWriteMessageIds: memoryWriteMessageIds(session, relations, toolCalls), memoryBooks: books.map(({ instanceId, scope, name, revision, entries, id }) => ({ instanceId, scope, name, revision, entries, lockedBy: this.runs.memoryOwner(id) })),
      ...(visuals && { visuals }), replyResources: publications, ...presentation.distribute(visible), illustrations: illustrations.list(session.id), toolCalls, toolGroups: groups,
      toolConnectionKey: resolved && toolConnectionKey(resolved.connection),
      toolGrants: [...this.runs.rules(session.id), ...this.tools.grants(session.id, session.scene ? undefined : entity.id)], runSteps: this.tools.steps(session.id),
    }
  }
  private async compileInputPreview(query: ChatInputPreviewQuery) {
    const session = this.scenes.input(this.session(query.sessionId, query.version),query)
    const entity = this.scenes.speaker(session)
    const input = prepareRunInput(this.store, this.dependencies.registry, entity, session, query, null)
    return { ...input, entity, session, draftId: input.user?.id ?? null, compiled: await input.compile() }
  }
  async previewDraft(query: ChatInputPreviewQuery): Promise<DraftPreview> {
    const { session, draftId, compiled, resolved, tools } = await this.compileInputPreview(query)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    const books = describeWorldBookActivity(compiled.value, session, resolved.scope.worldBooks ?? [], draftId)
    const { contextWindow } = resolveContextWindow(resolved.model)
    if (!contextWindow) return { ok: true, books }
    // 输入时的自动提醒只在本机计算，不把未发送的草稿交给服务分词端点。
    const enabled = tools().map(t => t.info)
    const { total } = await estimateInput(compiled.value, enabled, this.counter({ modelId: resolved.profile.modelId,
      connection: { ...resolved.connection, tokenizeWithService: false }, download: false }))
    return { ok: true, books, budget: contextBudget(resolved.model, contextWindow, total, enabled.length > 0) }
  }
  async previewInput(query: ChatInputPreviewQuery): Promise<ChatInputPreview> {
    const { session, operation, resolved, registry, entity, groups, draftId, compiled, tools: enabledTools, plan, retained, processingTrigger, global, settlements, panels } = await this.compileInputPreview(query)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    if (compiled.value.messages.some(hasImageInput)) {
      const reported = this.dependencies.reportedImageInput?.(resolved.connection.id, resolved.model.provider.modelId)
      if (!resolveChatModel(resolved.model, reported).model.input.includes('image')) return { ok: false, error: imageInputIssue }
    }
    const tools = enabledTools().map((tool) => tool.info)
    const window = resolveContextWindow(resolved.model)
    const description = await describeInput(compiled.value, session, entity, registry.list(), tools, groups, draftId, this.counter({
      modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
    }))
    if (this.store.sessionVersion(session.id) !== session.version || this.store.configs.global().revision !== global.revision
      || this.store.entity(entity.id).revision !== entity.revision) return { ok: false, error: '预览期间会话或设置已更新，请重新预览。' }
    const settings = session.context.compression?.settings
    const skipAutoCompression = query.type === 'retry' && query.skipAutoCompression === true
    return {
      ok: true,
      speakerId: entity.id,
      scope: draftId ? 'draft' : operation.result.kind === 'replace' ? 'replacement' : operation.result.kind === 'extend' ? 'continuation' : 'saved',
      processing: [...plan.map(p => retained && p.stage === 'before' ? `发送前 · ${p.name} · 不重新执行` : planLine(p, processingTrigger)),
        ...panels.flatMap(({ view }) => {
          const settlement = settlements.get(view.instanceId)
          return settlement ? [`面板更新 · 外部调用 · ${settlement.connection.name} · ${settlement.profile.name}${panels.length > 1 ? ` · ${view.label}` : ''}`] : []
        })],
      window, modelName: resolved.profile.name, ...description,
      budget: contextBudget(resolved.model, window.contextWindow, description.total, tools.length > 0),
      automatic: !skipAutoCompression && !retained && settings?.mode === 'auto' && window.contextWindow !== null && description.total >= window.contextWindow * settings.trigger / 100,
    }
  }
  // 模型查询必须绑定成员。当前场次的发言者不能借另一成员的视角读取不在场期间的消息。
  historyReader(sourceSessionId: string, sessionId: string, memberId?: string) {
    const session = this.settingsSession(sessionId, sourceSessionId === sessionId ? undefined : memberId)
    if (session.scene && memberId !== session.entityId) throw new ToolError('多人会话请指定成员 memberId。查询本场时只能使用当前发言者的视角。')
    if (!session.scene && memberId) throw new ToolError('查询单聊请省略 memberId。')
    return {
      version: session.version,
      messages: () => {
        const hidden = new Set(session.context.hiddenMessages)
        const roles = new Map(session.context.entries.flatMap(e => e.enabled && e.source.kind === 'message'
          ? [[e.source.messageId, e.mode.kind === 'system' ? 'system' : e.mode.role] as const] : []))
        return session.messages.flatMap(({ id, author, speaker, runId, createdAt, edited, text, images }, index) => {
          const role = roles.get(id)
          return role && !hidden.has(id) ? [{ number: index + 1, id, author, role, speaker, runId, createdAt, edited, text, imageCount: images?.length ?? 0 }] : []
        })
      },
      runs: (before: string | null) => {
        const { runs, next } = this.store.historyIndex(sessionId, before, memberId)
        return { next, runs: runs.map(({ id, speakerId, trigger, status, createdAt, outputMessageId, sequences }) =>
          ({ runId: id, speakerId, trigger, status, createdAt, outputMessageId, sequences })) }
      },
      request: (runId: string, sequence: number) => this.store.request(sessionId, runId, sequence, memberId),
      calls: (runId: string, callId?: string) => {
        if (!this.store.hasRun(sessionId, runId, memberId)) throw new ToolError('本会话或成员没有这次运行。', { code: 'target_not_found' })
        if (!callId) return { calls: this.tools.callIndex(sessionId, runId) }
        const { name, step, status, args, result } = this.tools.call(sessionId, runId, callId)
        return { callId, name, step, status, args, result }
      },
    }
  }
  historyIndex(sessionId: string, before: string | null) {
    this.store.sessionVersion(sessionId)
    return this.store.historyIndex(sessionId, before)
  }
  historyInput(sessionId: string, runId: string) { return this.store.inputJson(sessionId, runId) }
  historyRequest(sessionId: string, runId: string, sequence: number) { return this.store.request(sessionId, runId, sequence) }
  history(sessionId: string, before: string | null) {
    this.store.sessionVersion(sessionId)
    return this.store.history(sessionId, before)
  }
  settingsSession(id: string, memberId?: string): Session {
    const session = this.store.session(id, memberId ?? this.runs.list().find(run => run.sessionId === id)?.speakerId)
    if (memberId && !session.scene?.memberIds.includes(memberId)) throw new ToolError('指定成员不在这段多人会话中，请重新查询成员名单。')
    return session
  }
  session(id: string, version: number, memberId?: string): Session {
    const session = this.settingsSession(id, memberId)
    if (session.version !== version) throw new ToolError('会话已更新，请重新加载后操作', { code: 'version_conflict' })
    return session
  }
}
