import { executeOnce } from '../pi/execute'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { describeInput, estimateInput } from '../context/input-preview'
import { builtinTextCounter, type SelectTokenCounter, type TokenCounterScope } from '../context/token-count'
import { resolveContextWindow } from '../pi/model-catalog'
import { resolveThinkingCapability, thinkingIssue } from '../pi/models'
import { isAbsolute, parse, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import type { ChatCommand, ChatEvent, ChatInputPreview, ChatInputPreviewQuery, ChatResult, ChatState, ContextPreview, Entity, MessageEntry, RunIntent, Session } from '../contracts/chat'
import type { ModelSettings, ProviderSettings } from '../contracts/model'
import { entriesFor, previewContext, resolveContext } from '../context/compile'
import { sceneDraftSources } from '../context/scene-draft'
import { sceneDraftSystemPrompt, type ImageTarget, type SceneDraft, type SceneDraftSources } from '../contracts/illustration'
import { projectReferences } from '../context/references'
import { describeWorldBookActivity } from '../context/world-book-activity'
import type { WorldBookPreview } from '../contracts/world-books'
import { updateContext } from '../context/edit'
import type { ModuleRegistry } from '../modules/registry'
import type { GlobalPreset } from '../contracts/presets'
import { instantiatePreset } from '../modules/presets'
import { PresetStore } from '../storage/preset-store'
import { IllustrationStore } from '../storage/illustrations'
import { ChatStore } from '../storage/chat-store'
import { SpeechStore } from '../storage/speech'
import { appendMessage, RunService, type PrepareModel } from './runs'
import { canRetry, continuationTarget, replacementTarget, resolveOperation } from './operations'
import { initializeMessages } from './initialize'
import { selectInitialGreeting, selectReplyVersion } from './reply-versions'
import { SessionTitles } from './session-titles'
import { MemoryStore, memoryBookId } from '../storage/memory-store'
import { sessionMemory } from './memory'
import { formatMemoryNotice, operationMemoryPlan, planMemorySync, runMemoryChanges } from './memory-sync'
import { ToolStore } from '../storage/tool-store'
import { resolveTools } from './tools'
import { toolPreferenceKey, type SearchProvider } from '../contracts/tools'
import { resolveSessionSettings, normalizeSessionSettings, connectionProvider, sessionThinkingOverride, type SessionSettings, type GlobalConfiguration } from '../contracts/configuration'
import type { ConfigFiles } from '../storage/config-files'

import { resolveRegexRules } from '../regex/rules'
import { StatusStore } from '../storage/status-store'
import { applyStatusChanges, statusStateKey, statusStyle, type StatusDesignRequest } from '../contracts/status-panel'
import { sessionStatus } from './status-panel'
import { designStatusPanel } from './status-design'
import { statusDesignCharacter } from './status-design-characters'

interface Dependencies {
  registry: ModuleRegistry; presets: GlobalPreset[]; configs: ConfigFiles
  catalog: { id: string; name: string }[]; prepare: PrepareModel
  validateModel: (settings: ModelSettings) => void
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

export class ChatService {
  private readonly store: ChatStore
  private readonly runs: RunService
  private readonly memory: MemoryStore
  private readonly titles: SessionTitles
  private readonly tools: ToolStore
  private readonly status: StatusStore
  private readonly statusDesigns = new Map<string, { controller: AbortController; done: Promise<import('../contracts/status-panel').StatusPanel> }>()
  private readonly presets: PresetStore
  constructor(db: Database.Database, private readonly dependencies: Dependencies) {
    this.memory = new MemoryStore(db)
    this.store = new ChatStore(db, dependencies.configs)
    this.presets = new PresetStore(this.store, dependencies.registry, db, dependencies.presets)
    this.tools = new ToolStore(db)
    this.status = new StatusStore(db)
    this.titles = new SessionTitles(this.store, dependencies.prepare, dependencies.emit, dependencies.onFatal)
    this.runs = new RunService(this.store, dependencies.registry, dependencies.prepare, dependencies.emit, dependencies.onFatal, (id) => this.titles.afterReply(id))
  }
  private counter(scope: TokenCounterScope): Parameters<typeof estimateInput>[2] {
    const select = this.dependencies.selectTokenCounter
    return select ? (input) => select(input, scope) : () => ({ countText: builtinTextCounter(scope.modelId) })
  }
  async load(sessionId: string | null): Promise<ChatState> {
    this.dependencies.configs.flush()
    const global = this.dependencies.configs.global()
    const presets = this.dependencies.configs.presets().presets.map((preset) => ({ ...preset, modules: preset.modules.map((item) => this.dependencies.registry.normalize(item)) }))
    const { entities, unavailableEntities } = this.store.entityCatalog()
    const requested = sessionId ? this.store.session(sessionId) : null
    const unavailableSessionEntityId = unavailableEntities.find(({ id }) => id === requested?.entityId)?.id ?? null
    const session = unavailableSessionEntityId ? null : requested
    const resolved = session ? resolveSessionSettings(global, session.settings) : null
    const entity = session ? entities.find(({ id }) => id === session.entityId) : null
    const scoped = resolved ? this.dependencies.registry.forSession(resolved.scope) : this.dependencies.registry.forGlobal(global)
    const panel = entity && session ? sessionStatus(this.status, scoped, entity, session, undefined, this.runs.settling(session.id)) : null
    const memory = entity && session && resolved ? sessionMemory(this.memory, this.dependencies.registry, { ...resolved.scope, ...panel?.scope }, entity, session) : null
    const registry = memory?.registry ?? scoped
    const moduleIssues: ChatState['moduleIssues'] = Object.fromEntries((entity?.instances ?? []).flatMap((instance) => {
      const issue = registry.configurationIssue(instance)
      return issue ? [[instance.instanceId, issue]] : []
    }))
    // 会话仍可检查和修复。只在运行用的编译路径阻止启用中的无效实例。
    const availableEntity = entity && { ...entity, instances: entity.instances.filter((instance) => !moduleIssues[instance.instanceId]) }
    const replyRegex: ChatState['replyRegex'] = { rules: [], issue: null }
    if (session && availableEntity) {
      try { replyRegex.rules = resolveRegexRules(availableEntity, session, registry) }
      catch (error) { replyRegex.issue = error instanceof Error ? error.message : '正则模块配置无效' }
    }
    const runs = session ? this.store.runs(session.id) : []
    const toolCalls = session ? this.tools.calls(session.id) : []
    const contextGroups = session ? this.tools.contextGroups(session.id) : []
    const previewFor = async (entity: Entity, current: Session, intent: RunIntent): Promise<ContextPreview> => {
      try {
        const operation = resolveOperation(current, intent, runs[0])
        const plan = resolved ? operationMemoryPlan(this.memory, toolCalls, entity, current, this.dependencies.registry, operation, runs[0]) : null
        const previewPanel = panel && operation.result.kind === 'replace'
          ? sessionStatus(this.status, scoped, entity, current, operation.result) : panel
        const previewRegistry = resolved && (plan?.nextEntries.size || previewPanel !== panel)
          ? sessionMemory(this.memory, this.dependencies.registry, { ...resolved.scope, ...previewPanel?.scope }, entity, current, plan?.nextEntries).registry : registry
        return await previewContext(entity, current, previewRegistry, operation.result, contextGroups, true, global.operationTimeouts?.regex)
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '上下文编译失败', items: [], order: [], bindings: [], variableErrors: [] } }
    }
    const projectedSession = session && entity ? { ...session, context: { ...session.context, entries: projectReferences(entity, session, registry).entries } } : null
    const tools = session && availableEntity ? resolveTools(availableEntity, session, registry, memory?.shared).map((item) => item.info) : []
    const target = session ? replacementTarget(session) : null
    const continueTarget = session ? continuationTarget(session) : null
    const latest = runs[0]
    const [preview, regenerate, continuation, retry] = session && entity ? await Promise.all([
      previewFor(entity, session, { type: 'generate' }),
      target ? previewFor(entity, session, { type: 'regenerate', messageId: target }) : null,
      continueTarget ? previewFor(entity, session, { type: 'continue', messageId: continueTarget }) : null,
      canRetry(latest) ? previewFor(entity, session, { type: 'retry', runId: latest.id }) : null,
    ]) : [null, null, null, null]
    const generation: ChatState['generation'] = {
      regenerate: target && regenerate ? { messageId: target, preview: regenerate } : null,
      continue: continueTarget && continuation ? { messageId: continueTarget, preview: continuation } : null,
      retry: latest && retry ? { runId: latest.id, result: latest.result, preview: retry } : null,
    }
    const estimatedInputTokens = preview?.ok && resolved ? estimateInput(preview.value, tools.filter((tool) => tool.enabled && !tool.issue), this.counter({
      modelId: resolved.model.provider.modelId, connection: resolved.connection, download: global.chatPreferences.downloadTokenizers !== false,
    })) : null
    const modelThinking = Object.fromEntries(global.models.map((item) => {
      const connection = global.connections.find((entry) => entry.id === item.connectionId)!
      return [item.id, resolveThinkingCapability({
        provider: connectionProvider(connection, item.modelId), maxTokens: item.maxTokens, temperature: item.temperature,
        ...(item.thinkingLevel === undefined ? {} : { thinkingLevel: item.thinkingLevel }),
        ...(item.capabilities ? { capabilities: item.capabilities } : {}),
      })]
    }))
    const sessionThinking = session && resolved ? {
      capability: modelThinking[resolved.profile.id] ?? resolveThinkingCapability(resolved.model),
      modelDefault: resolved.profile.thinkingLevel ?? null,
      sessionOverride: sessionThinkingOverride(session.settings) ?? null,
      effective: resolved.model.thinkingLevel ?? null,
      issue: thinkingIssue(resolved.model),
    } : null
    return {
      illustrations: session ? new IllustrationStore(this.store.db).list(session.id) : [],
      unavailableEntities, unavailableSessionEntityId,
      entities: entities.map((entity) => ({ ...entity, instances: entity.instances.map((item) => this.dependencies.registry.normalize(item)) })), pinnedEntityIds: this.store.pinnedEntityIds(), sessions: this.store.sessions(), session: projectedSession,
      global, sessionModel: resolved?.model ?? null, models: this.dependencies.catalog, modules: this.dependencies.registry.list(), moduleIssues,
      presets,
      presetIssues: Object.fromEntries(presets.map((preset) => [preset.id, registry.issues(instantiatePreset(preset))])),
      worldBookPreview: session && preview ? preview.ok
        ? { ok: true, books: describeWorldBookActivity(preview.value, session, global.worldBooks ?? [], null) }
        : { ok: false, error: preview.error }
        : null,
      hasCredential: resolved ? this.dependencies.credentials.has(resolved.model.provider, resolved.connection.id) : false,
      connectionCredentials: Object.fromEntries(global.connections.map((connection) => [connection.id, this.dependencies.credentials.has(connectionProvider(connection, 'credential'), connection.id)])),
      modelThinking, sessionThinking,
      tools,
      toolCalls, toolGroups: session ? this.tools.groups(session.id) : [], toolGrants: session ? this.tools.grants(session.id) : [],
      searchCredentials: { tavily: this.dependencies.searchCredentials.has('tavily'), exa: this.dependencies.searchCredentials.has('exa') },
      executions: session ? this.store.executions(session.id) : [], runSteps: session ? this.tools.steps(session.id) : [],
      memoryBooks: memory?.books.map(({ instanceId, scope, name, revision, entries, id }) => ({ instanceId, scope, name, revision, entries, lockedBy: this.runs.memoryOwner(id) })) ?? [],
      statusPanel: panel?.view ?? null,
      replyRegex, runs, active: this.runs.list(), generatingTitles: this.titles.generating(), preview, generation,
      contextUsage: resolved ? { ...resolveContextWindow(resolved.model), estimatedInputTokens } : null,
    }
  }
  private async compileInputPreview(query: ChatInputPreviewQuery) {
    const session = this.session(query.sessionId, query.version)
    const latest = query.type === 'retry' ? this.store.runs(session.id)[0] : undefined
    const operation = resolveOperation(session, query, latest)
    const global = this.dependencies.configs.global()
    const resolved = resolveSessionSettings(global, session.settings)
    const entity = this.store.entity(session.entityId)
    const plan = operationMemoryPlan(this.memory, this.tools.calls(session.id), entity, session, this.dependencies.registry, operation, latest)
    const panel = sessionStatus(this.status, this.dependencies.registry.forSession(resolved.scope), entity, session, operation.result)
    const { registry, shared } = sessionMemory(this.memory, this.dependencies.registry, { ...resolved.scope, ...panel?.scope }, entity, session, plan.nextEntries)
    const groups = this.tools.contextGroups(session.id)
    // session 是本次读取的独立对象，附上草稿后走与发送一样的编译，不保存。
    const draftId = query.type === 'send' ? appendMessage(session, query.text, 'user', 'user', null).id : null
    const allowTools = !('allowTools' in query) || query.allowTools !== false
    const compiled = await previewContext(entity, session, registry, operation.result, groups, allowTools, global.operationTimeouts?.regex)
    return { session, operation, resolved, registry, entity, groups, draftId, compiled, allowTools, shared, download: global.chatPreferences.downloadTokenizers !== false }
  }
  async sceneDraftSources(target: ImageTarget): Promise<SceneDraftSources> {
    const session = this.session(target.sessionId, target.version)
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
    const result = await executeOnce({ ...prepared, signal, budget: { requestMilliseconds: global.runBudget?.requestMilliseconds }, onText: () => {}, messages: [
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
  statusDesignCharacters() {
    this.dependencies.configs.flush()
    const global = this.dependencies.configs.global(), registry = this.dependencies.registry.forGlobal(global)
    return this.store.entityCatalog().entities.flatMap((entity) => entity.instances.flatMap((instance) => {
      const source = statusDesignCharacter(entity, instance, registry, global.revision)
      return source ? [source] : []
    }))
  }
  designStatusPanel(jobId: string, input: StatusDesignRequest) {
    if (this.statusDesigns.has(jobId)) throw new Error('此状态栏设计已启动。')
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
    const done = designStatusPanel(input, { ...request, signal, budget: { requestMilliseconds: global.runBudget?.requestMilliseconds } }, material)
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
    const { session, operation, resolved, registry, entity, groups, draftId, compiled, allowTools, shared, download } = await this.compileInputPreview(query)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    const tools = allowTools ? resolveTools(entity, session, registry, shared).map((tool) => tool.info).filter((tool) => tool.enabled && !tool.issue) : []
    return {
      ok: true,
      scope: draftId ? 'draft' : operation.result.kind === 'replace' ? 'replacement' : operation.result.kind === 'extend' ? 'continuation' : 'saved',
      window: resolveContextWindow(resolved.model), modelName: resolved.profile.name,
      ...describeInput(compiled.value, session, entity, registry.list(), tools, groups, draftId, this.counter({
        modelId: resolved.model.provider.modelId, connection: resolved.connection, download,
      })),
    }
  }
  history(sessionId: string, before: string | null) {
    this.store.session(sessionId)
    return this.store.history(sessionId, before)
  }
  private session(id: string, version: number): Session {
    const session = this.store.session(id)
    if (session.version !== version) throw new Error('会话已更新，请重新加载后操作')
    return session
  }
  private assertIdle(id: string): void { if (this.runs.isActive(id)) throw new Error('请先停止运行并等待结束，再删除会话或实体') }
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
    if (old.revision !== command.revision) throw new Error('实体已更新，请重新加载后编辑')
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
    const affected = this.store.sessions().filter((session) => session.entityId === old.id)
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
      for (const id of removed) this.memory.removeInstance(id)
      if (!removed.length) return
      for (const summary of affected) {
        const session = this.store.session(summary.id)
        session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'module' || !removed.includes(entry.source.instanceId))
        session.context.includedInstances = session.context.includedInstances.filter((id) => !removed.includes(id))
        if (session.context.readOnlyMemory) session.context.readOnlyMemory = session.context.readOnlyMemory.filter((id) => !removed.includes(id))
        for (const id of removed) {
          this.tools.revoke(session.id, id)
          delete session.context.instanceStates[id]
          delete session.context.variableOverrides[id]
          for (const key of Object.keys(session.context.statusEdits ?? {})) if (key.startsWith(`${id}:`)) delete session.context.statusEdits![key]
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
      if (id && !statusStyle(global.statusPanels ?? [], id)) throw new Error('不能绑定或删除正在引用的状态栏，请先调整实体或预设的选择。')
    }
  }
  private validateStatusLibrary(previous: GlobalConfiguration, next: GlobalConfiguration): void {
    const current = next.statusPanels ?? []
    if (isDeepStrictEqual(previous.statusPanels ?? [], current)) return
    let removed = false
    for (const group of previous.statusPanels ?? []) {
      const retained = current.find(({ id }) => id === group.id)
      if (retained && !isDeepStrictEqual(group.fields, retained.fields)) {
        throw new Error('已保存状态栏的字段不能在原组修改。可新建状态栏使用一套独立字段。')
      }
      for (const { id } of group.styles) {
        const found = statusStyle(current, id)
        if (!found) removed = true
        else if (found.group.id !== group.id) throw new Error('不能将已有样式移到其他字段组，请另建样式。')
      }
    }
    if (removed) {
      for (const entity of this.store.entities()) this.validateStatusBindings(entity.instances, next)
      for (const preset of this.store.configs.presets().presets) this.validateStatusBindings(preset.modules, next)
    }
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
      context: { includedInstances: entity.instances.map((instance) => instance.instanceId), disabledTools: [], entries: entity.instances.flatMap((instance) => entriesFor(instance, registry)), instanceStates: {}, variableOverrides: {} }, messages: [] }
    initializeMessages(entity, session, registry)
    return session
  }
  command(command: ChatCommand): ChatResult | Promise<ChatResult> {
    // 取消、拒绝和撤权不依赖配置文件可读或待发布写入成功。
    if (command.type === 'stop') { this.runs.stop(command.sessionId, command.runId); return { kind: 'done' } }
    if (command.type === 'tool.approve') {
      this.store.session(command.sessionId)
      this.runs.approve(command.sessionId, command.runId, command.callId, command.allow, command.remember, command.textEdits)
      return { kind: 'done' }
    }
    if (command.type === 'tool.revoke') {
      this.store.session(command.sessionId)
      if (command.grant) this.tools.revokeGrant(command.sessionId, command.grant.key, command.grant.scope)
      else { this.tools.revoke(command.sessionId); this.runs.revoke(command.sessionId) }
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
      case 'entity.start': {
        const preset = command.preset ? this.presets.get(command.preset.id, command.preset.revision) : null
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: preset ? instantiatePreset(preset) : [] }
        this.dependencies.registry.forGlobal(global).validate(entity.instances)
        this.validateStatusBindings(entity.instances, global)
        const session = this.newSession(entity, '对话 1', { modelProfileId: command.modelProfileId, userPersonaId: command.userPersonaId, workspaceDirectory: null }, global)
        this.store.transaction(() => { this.store.insertEntity(entity); this.seedMemory(entity.instances, entity.id, null); this.store.insertSession(session, true); this.seedMemory(entity.instances, entity.id, session.id) })
        return { kind: 'session', id: session.id }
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
        const sessions = this.store.sessions().filter((session) => session.entityId === entity.id)
        if (!sameIds(sessions.map((session) => session.id), command.confirmedSessionIds)) throw new Error('关联会话已变化，请重新确认删除')
        sessions.forEach((session) => this.assertIdle(session.id))
        this.store.deleteEntity(entity.id)
        sessions.forEach((session) => this.titles.cancel(session.id))
        break
      }
      case 'session.create': {
        const entity = this.store.entity(command.entityId)
        const session = this.newSession(entity, command.title ?? this.store.nextSessionTitle(entity.id), { modelProfileId: global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId, workspaceDirectory: null }, global)
        this.store.transaction(() => { this.store.insertSession(session, command.title === undefined); this.seedMemory(entity.instances, entity.id, session.id) })
        return { kind: 'session', id: session.id }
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
          if (removedBooks.length && Object.values(session.context.resourceSelections ?? {}).some((ids) => ids.some((id) => removedBookIds.has(id)))) throw new Error('世界书仍被会话引用，请先在会话设置中取消选择')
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
      case 'session.settings': {
        const session = this.session(command.sessionId, command.version)
        const { replyDisplayMode: previousMode, ...previousInputs } = session.settings
        const { replyDisplayMode, ...nextInputs } = command.settings
        if (replyDisplayMode !== previousMode && isDeepStrictEqual(previousInputs, nextInputs)) {
          session.settings = command.settings
          this.store.saveSession(session)
          break
        }
        if (this.runs.isActive(session.id)) throw new Error('生成期间只能修改回复展示，请等本次生成结束后再修改其他会话设置')
        const validModelIds = new Set(global.models.map((item) => item.id))
        const filteredLevels = command.settings.thinkingLevels
          ? Object.fromEntries(Object.entries(command.settings.thinkingLevels).filter(([modelId]) => validModelIds.has(modelId)))
          : undefined
        const nextSettings = normalizeSessionSettings({ ...command.settings, thinkingLevels: filteredLevels })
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
            for (const instance of this.store.entity(session.entityId).instances) {
              const oldKeys = before.tools(instance).map((tool) => tool.info.key)
              const newKeys = after.tools(instance).map((tool) => tool.info.key)
              if (!sameIds(oldKeys, newKeys)) this.tools.revoke(session.id, instance.instanceId)
            }
          }
          session.settings = nextSettings
          this.store.saveSession(session)
        })
        break
      }
      case 'module.include': {
        const session = this.session(command.sessionId, command.version)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance) throw new Error('实例不属于当前实体')
        if (session.context.includedInstances.includes(instance.instanceId)) throw new Error('此实例已纳入')
        const entries = entriesFor(instance, forSession(session))
        if (command.mode) for (const entry of entries) {
          if (JSON.stringify(entry.mode) !== JSON.stringify(command.mode)) delete entry.followPlacement
          entry.mode = structuredClone(command.mode)
        }
        session.context.includedInstances.push(instance.instanceId)
        session.context.entries.push(...entries)
        this.store.transaction(() => { this.store.saveSession(session); this.seedMemory([instance], session.entityId, session.id) }); break
      }
      case 'module.select-resources': {
        const session = this.session(command.sessionId, command.version)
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
        const session = this.session(command.sessionId, command.version)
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
        const session = this.session(command.sessionId, command.version)
        if (!session.context.includedInstances.includes(command.instanceId)) throw new Error('请先纳入该实例')
        if (command.state === 'default') delete session.context.instanceStates[command.instanceId]
        else session.context.instanceStates[command.instanceId] = command.state === 'enabled'
        this.store.saveSession(session); break
      }
      case 'variable.save': {
        const session = this.session(command.sessionId, command.version)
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
        const session = this.session(command.sessionId, command.version)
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
        const session = this.session(command.sessionId, command.version)
        return updateContext(session, this.store.entity(session.entityId), forSession(session), command, (id) => this.runs.assertMessageEditable(session.id, id), global.operationTimeouts?.regex)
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
        message.text = command.text; entry.enabled = command.enabled
        entry.mode = command.role === 'system' ? { kind: 'system' } : { kind: 'message', role: command.role }
        this.store.saveSession(session); break
      }
      case 'message.version': {
        const session = this.session(command.sessionId, command.version)
        if (this.runs.isActive(session.id)) throw new Error('生成结束后才能切换回复版本')
        this.messageEntry(session, command.messageId)
        const previousRunId = session.messages.find((item) => item.id === command.messageId)?.runId ?? null
        selectReplyVersion(session, command.messageId, command.runId, this.store.executions(session.id))
        if (previousRunId === command.runId) {
          this.store.saveSession(session); break
        }
        const entity = this.store.entity(session.entityId)
        const calls = this.tools.calls(session.id)
        const revertChanges = previousRunId ? runMemoryChanges(calls, previousRunId, entity, session.id, this.dependencies.registry) : []
        const applyChanges = runMemoryChanges(calls, command.runId, entity, session.id, this.dependencies.registry)
        const plan = planMemorySync(this.memory, revertChanges, applyChanges)
        this.assertMemoryIdle(plan.nextEntries.keys(), entity)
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
        if (this.runs.isActive(session.id)) throw new Error('生成结束后才能切换开场白')
        this.messageEntry(session, command.messageId)
        selectInitialGreeting(session, command.messageId, command.index, this.store.executions(session.id).length > 0)
        this.store.saveSession(session); break
      }
      case 'message.delete': {
        const session = this.session(command.sessionId, command.version)
        this.runs.assertMessageEditable(session.id, command.messageId)
        this.messageEntry(session, command.messageId)
        const target = session.messages.find((message) => message.id === command.messageId)
        const entity = this.store.entity(session.entityId)
        const changes = target?.runId ? runMemoryChanges(this.tools.calls(session.id), target.runId, entity, session.id, this.dependencies.registry) : []
        const plan = planMemorySync(this.memory, changes, [])
        this.assertMemoryIdle(plan.nextEntries.keys(), entity)
        this.store.transaction(() => {
          for (const [bookId, entries] of plan.nextEntries) this.memory.restore(bookId, entries)
          this.tools.excludeForMessage(session.id, command.messageId)
          new SpeechStore(this.store.db).removeMessage(session.id, command.messageId)
          for (const edits of Object.values(session.context.statusEdits ?? {})) delete edits[command.messageId]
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
      case 'status.edit': case 'status.retry': case 'status.skip': {
        const session = this.session(command.sessionId, command.version)
        if (this.runs.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
        const entity = this.store.entity(session.entityId)
        if (command.type === 'status.retry') { this.runs.retryStatus(entity, session, command.runId); break }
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
          const all = session.context.statusEdits ??= {}
          const edits = all[statusStateKey(view.instanceId, view.groupId)] ??= {}
          const anchor = frame.editAnchor
          edits[anchor] = applyStatusChanges(view.design.fields, edits[anchor] ?? {}, command.changes, () => true)
          this.store.saveSession(session)
        }
        break
      }
      case 'send':
      case 'generate':
      case 'retry':
      case 'regenerate':
      case 'continue': {
        const session = this.session(command.sessionId, command.version)
        return this.runs.start(this.store.entity(session.entityId), session, command).then((id) => ({ kind: 'run', id }))
      }
      case 'tool.state': {
        const session = this.session(command.sessionId, command.version)
        const entity = this.store.entity(session.entityId)
        const { registry, shared } = sessionMemory(this.memory, this.dependencies.registry, resolveSessionSettings(global, session.settings).scope, entity, session)
        const tool = resolveTools(entity, session, registry, shared).find((item) => item.info.key === command.key)
        if (!tool) throw new Error('工具不属于当前有效模块')
        const preference = toolPreferenceKey(tool.info)
        session.context.disabledTools = session.context.disabledTools.filter((key) => key !== preference)
        if (!command.enabled) session.context.disabledTools.push(preference)
        this.store.saveSession(session); break
      }
      case 'tool.group': {
        const session = this.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        const group = this.tools.groups(session.id).find((item) => item.id === command.groupId)
        if (!group) throw new Error('工具历史不属于此会话')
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
  async shutdown(): Promise<void> {
    this.titles.shutdown()
    const jobs = [...this.statusDesigns.values()]
    for (const job of jobs) job.controller.abort()
    await Promise.all([this.runs.shutdown(), Promise.allSettled(jobs.map(({ done }) => done))])
  }
}
