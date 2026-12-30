import { DataTables } from '../storage/data-tables'
import { manageTable, sessionTables } from './data-table'
import { appendMessage } from './run-input'
import { resolveCheck, saveSheet, sessionDice } from './dice'
import type { Check, DiceView } from '../contracts/dice'
import { speakerSettings } from './scene-profile'
import { visualAssets } from '../contracts/visuals'
import { ProcessingStore } from '../storage/processing-store'
import { configSchemaFor, type FlowTrial, type FlowTrialProgress, type ProcessingAttempt, type ProcessingDetail, type ProcessingTrial } from '../contracts/processing'
import { trialStep, type ProcessingIO } from './processing'
import { trialFlow } from './processing-trial'
import { Scenes } from './scenes'
import { InitialSessions } from './initial-sessions'
import { SceneMemberActions } from './scene-member-actions'
import { SceneTurns, shouldChooseSpeaker } from './scene-turns'
import { executeOnce } from '../pi/execute'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { thinkingIssue } from '../pi/models'
import { isAbsolute, parse, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import { isRunCommand, type ChatCommand, type ChatInputPreviewQuery, type ChatResult, type Entity, type Session } from '../contracts/chat'
import { resolveContext } from '../context/compile'
import { sceneDraftSources } from '../context/scene-draft'
import { sceneDraftSystemPrompt, type ImageTarget, type SceneDraft, type SceneDraftSources } from '../contracts/illustration'
import { updateContext } from '../context/edit'
import { ToolError } from '../modules/registry'
import type { ModuleTemplate } from '../contracts/presets'
import { ChatStore } from '../storage/chat-store'
import { RunService } from './runs'
import { SessionTitles } from './session-titles'
import { forkSession } from './session-fork'
import { memoryTarget } from './memory'
import { MemoryStore } from '../storage/memory-store'
import { sessionModules } from './session-modules'
import { ToolStore } from '../storage/tool-store'
import { resolveTools } from '../context/tools'
import { toolPreferenceKey } from '../contracts/tools'
import { resolveSessionScope, resolveSessionSettings, normalizeSessionSettings, nonDisplaySettings, connectionProvider, withSessionThinkingOverride, sessionThinkingOverride } from '../contracts/configuration'
import { StatusStore } from '../storage/status-store'
import { actionStartsReply, applyStatusChanges, evaluateStatusAction, statusActionEffect, statusActionEvent, statusStateKey, type StatusDesignRequest, type RenderStatusPreview } from '../contracts/status-panel'
import { archiveStatusIssue, sessionStatus } from './status-panel'
import { designStatusPanel } from './status-design'
import { statusDesignCharacter } from './status-design-characters'
import { sameIds, sceneDeletionImpact } from '../contracts/configuration-impact'
import type { ChatDependencies } from './chat-dependencies'
import { EntityManagement } from './entity-management'
import { GlobalSettings } from './global-settings'
import { StatusAssemblyService } from './status-assembly'
import { MessageOperations } from './message-operations'
import { SessionQuery } from './session-query'
import { CompressionCommands } from './compression-commands'

export { validateStatusPanelDesigns } from './global-settings'
export { validateSceneOptions } from './scene-configuration'
export { sceneSessionMemberIds } from './scenes'
export type { SceneMemberActions, MemberSource, MemberScope } from './scene-member-actions'

function onlyDisplayChanged(before: Session['settings'], after: Session['settings']) {
  return !isDeepStrictEqual(before, after) && isDeepStrictEqual(nonDisplaySettings(before), nonDisplaySettings(after))
}

export class ChatService {
  private readonly scenes: Scenes
  private readonly initial: InitialSessions
  private readonly sceneTurns: SceneTurns
  private readonly store: ChatStore
  private readonly runs: RunService
  private readonly memory: MemoryStore
  private readonly titles: SessionTitles
  private readonly tools: ToolStore
  private readonly status: StatusStore
  private readonly trials = new Map<string, { controller: AbortController; done: Promise<ProcessingAttempt | ProcessingDetail> }>()
  private readonly statusDesigns = new Map<string, { controller: AbortController; done: Promise<import('../contracts/status-panel').StatusPanel> }>()
  readonly query: SessionQuery
  readonly entities: EntityManagement
  readonly memberActions: SceneMemberActions
  readonly panels: StatusAssemblyService
  private readonly messages: MessageOperations
  private readonly compression: CompressionCommands
  private readonly settings: GlobalSettings
  constructor(db: Database.Database, private readonly dependencies: ChatDependencies) {
    this.memory = new MemoryStore(db)
    this.store = new ChatStore(db, dependencies.configs)
    const seed = (e: Entity, id: string | null) => this.entities.seedModuleData(e.instances, e.id, id)
    this.initial = new InitialSessions(this.store, dependencies.registry, seed)
    this.scenes = new Scenes(this.store, dependencies.registry, seed, this.initial)
    this.tools = new ToolStore(db)
    this.status = new StatusStore(db)
    this.titles = new SessionTitles(this.store, dependencies.prepare, dependencies.emit, dependencies.onFatal)
    this.entities = new EntityManagement(this.store, dependencies, this.initial, id => this.assertIdle(id), id => this.titles.cancel(id))
    this.memberActions = new SceneMemberActions(this.store, this.scenes, this.entities, dependencies.registry, id => this.isActive(id),
      this.titles, (id, version) => this.deleteSession(id, version))
    this.runs = new RunService(this.store, dependencies.registry, dependencies.prepare, dependencies.emit, dependencies.onFatal, (id, handoff) => {
      if (handoff) this.sceneTurns.handoff(id, handoff)
      this.titles.afterReply(id)
    }, this.memberActions, dependencies.readMessageImage, dependencies.fetchImage, dependencies.selectTokenCounter)
    this.compression = new CompressionCommands(this.store, this.scenes, dependencies, id => {
      if (this.isActive(id)) throw new Error('请等待生成结束后再压缩上下文')
    })
    this.sceneTurns = new SceneTurns(this.store, this.scenes, this.runs, dependencies.prepare, dependencies.emit)
    this.query = new SessionQuery(this.store, this.scenes, this.runs, this.sceneTurns, this.titles, dependencies)
    this.settings = new GlobalSettings(this.store, dependencies.registry, dependencies.validateModel)
    this.panels = new StatusAssemblyService(this.store, dependencies.registry, this.settings, this.entities, (id, version) => this.configurationSession(id, version))
    this.messages = new MessageOperations(this.store, dependencies.registry, this.runs, id => this.isActive(id), dependencies.emit)
  }
  load(sessionId: string | null) { return this.query.load(sessionId) }
  previewInput(input: ChatInputPreviewQuery) { return this.query.previewInput(input) }
  async sceneDraftSources(target: ImageTarget): Promise<SceneDraftSources> {
    const session = this.store.forMessage(this.query.session(target.sessionId, target.version),target.messageId)
    this.scenes.rules(session)
    const entity = this.scenes.speaker(session), global = this.store.configs.global()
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
    const session = this.query.session(target.sessionId, target.version), global = this.store.configs.global()
    const { modelProfileId, draftPrompt } = options
    if (modelProfileId && !global.models.some(p => p.id === modelProfileId)) throw new Error('所选画面描述模型已不存在，请重新选择。')
    const { model, connection, profile } = resolveSessionSettings(global, { ...session.settings, modelProfileId: modelProfileId ?? session.settings.modelProfileId })
    const prepared = this.dependencies.prepare(model, connection, session.id)
    const { references, sendReferenceImages, ...scene } = input
    const payload = JSON.stringify({ ...scene, references: references.map(({ name }, index) => ({ number: index + 1, name })) })
    let content: UserMessage['content'] = payload
    if (sendReferenceImages && references.length) {
      if (!prepared.model.input.includes('image')) {
        // 用户在拟写时主动勾选了发送参考图，允许这些接口仅在本次请求中尝试图片输入。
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
  private trial<T extends ProcessingAttempt | ProcessingDetail>(jobId: string, budget: ProcessingIO['budget'], run: (io: ProcessingIO) => Promise<T>) {
    if (this.trials.has(jobId)) throw new Error('试跑已开始')
    const controller = new AbortController()
    const done = run({ sessionId: jobId, prepare: this.dependencies.prepare, signal: controller.signal, budget,
      startedAt: performance.now(), usage: { requests: 0, calls: 0, milliseconds: 0 }, changed: () => {} }).finally(() => this.trials.delete(jobId))
    this.trials.set(jobId, { controller, done })
    return done
  }
  trialFlow(jobId: string, request: FlowTrial, progress?: (update: FlowTrialProgress) => void) {
    const global = this.store.configs.global()
    return this.trial(jobId, global.runBudget, io => trialFlow(request, global, io, progress))
  }
  trialProcessor(jobId: string, request: ProcessingTrial) {
    const { step } = configSchemaFor(request.stage).parse({ step: request.step }), global = this.store.configs.global()
    const { model, profile, connection } = resolveSessionSettings(global, { modelProfileId: step.model ?? request.modelId, userPersonaId: null, workspaceDirectory: null })
    const p = { step, id: jobId, name: '试跑此步', stage: request.stage, profileId: profile.id, modelName: `${profile.name} · ${profile.modelId}`, connectionName: connection.name, model, connection }
    return this.trial(jobId, global.runBudget, io => trialStep(p, request.sample, io))
  }
  cancelProcessorTrial(id: string) { this.trials.get(id)?.controller.abort() }
  panelDraftOwner(sessionId: string): string {
    // 重试时本次发言者可能不是下一位成员。只取运行身份，不加载对话或会话状态。
    const run = this.runs.list().find(item => item.sessionId === sessionId)
    if (!run) throw new ToolError('本次发言已结束，无法访问面板草稿。')
    return run.speakerId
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
  private selectBooks(session: Session, command: { instanceId: string; resourceIds: string[] | null }) {
    const global = this.dependencies.configs.global()
    const instance = this.scenes.speaker(session).instances.find((item) => item.instanceId === command.instanceId)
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
  }
  private isActive(id: string): boolean { return this.runs.isActive(id) || this.sceneTurns.activity(id) !== null }
  private assertIdle(id: string): void { if (this.isActive(id)) throw new Error('请先停止运行并等待结束，再删除') }
  private deleteSession(id: string, version: number) {
    this.query.session(id, version)
    this.assertIdle(id)
    this.store.deleteSession(id)
    this.titles.cancel(id)
    this.dependencies.emit({ type: 'session.deleted', sessionId: id })
  }
  private configurationSession(id: string, version: number) {
    const session = this.query.session(id, version)
    if (session.scene || this.isActive(id)) throw new ToolError('目标已变为多人会话或正在生成，不能应用修改。', { code: 'unavailable' })
    return session
  }
  async addSessionInstruction(id: string, version: number, name: string, text: string) {
    this.configurationSession(id, version)
    const result = await this.command({ type: 'custom.create', sessionId: id, version, name, text, template: false, enabled: true, mode: { kind: 'system' } })
    return result.kind === 'done' ? result.entryId : undefined
  }
  attachSessionModule(id: string, version: number, revision: number, module: ModuleTemplate) {
    return this.entities.attachSessionModule(this.configurationSession(id, version), revision, module)
  }
  command(command: ChatCommand): ChatResult | Promise<ChatResult> {
    if (command.type === 'session.visit') { this.store.recordVisit(command.sessionId); return { kind: 'done' } }
    // 取消、拒绝和撤权不依赖配置文件可读或待发布写入成功。
    if (command.type === 'compression.cancel') { this.compression.cancel(command.jobId); return { kind: 'done' } }
    if (command.type === 'stop') { this.runs.stop(command.sessionId, command.runId); return { kind: 'done' } }
    if (command.type === 'scene.stop-turn') { this.sceneTurns.stop(command.sessionId, command.activityId); return { kind: 'done' } }
    if (command.type === 'tool.approve') {
      this.store.session(command.sessionId)
      this.runs.approve(command)
      return { kind: 'done' }
    }
    if (command.type === 'tool.revoke') {
      const session = this.store.session(command.sessionId)
      if (command.grantId) {
        if (!this.runs.revokeRule(session.id, command.grantId) && !this.tools.revokeGrant(session.id, command.grantId, session.scene ? undefined : session.entityId)) throw new Error('授权已失效或不属于此会话')
      } else { this.tools.revoke(command.sessionId); this.runs.revoke(command.sessionId); this.sceneTurns.stop(command.sessionId) }
      return { kind: 'done' }
    }
    this.dependencies.configs.flush()
    if (command.type === 'session.generate-title') return this.titles.generate(this.store.session(command.sessionId)).then(() => ({ kind: 'done' }))
    const global = this.dependencies.configs.global()
    const forSession = (session: Session) => this.dependencies.registry.forSession({ ...resolveSessionScope(global, speakerSettings(session)), sessionId: session.id })
    if (isRunCommand(command)) {
      const session = this.query.session(command.sessionId, command.version)
      if (this.isActive(session.id)) throw new Error('本会话已有活动发言或状态结算')
      if ((command.type === 'send' || command.type === 'generate') && shouldChooseSpeaker(session)) {
        return this.sceneTurns.start(session, command).then((id) => id ? { kind: 'run', id } : { kind: 'done' })
      }
      const view = this.scenes.input(session, command)
      return this.runs.start(this.scenes.speaker(view), view, command).then((id) => ({ kind: 'run', id }))
    }
    switch (command.type) {
      case 'preset.save': case 'preset.copy': case 'preset.delete': case 'preset.from-entity':
      case 'guide.open': case 'guide.reset': case 'entity.import': case 'entity.start': case 'entity.create': case 'entity.save':
      case 'entity.organize': case 'entity.scene':
      case 'entity.pin': case 'entity.delete': return this.entities.command(command, global)
      case 'session.create': case 'scene.session': {
        const create = () => command.type === 'session.create' ? this.entities.command(command, global) : this.scenes.create(command, global)
        if (!command.asInitial) return create()
        return this.store.transaction(() => {
          const result = create()
          if (result.kind !== 'session') throw new Error('创建初始会话失败。')
          const session = this.store.session(result.id)
          const initialId = this.initial.save(session, {})
          return { ...result, initialId }
        })
      }
      case 'scene.import': return this.scenes.importFile(command, global, this.dependencies.restoreEntityImages)
      case 'scene.create': return this.scenes.create(command,global)
      case 'scene.pin': this.store.pinOwner('scene', command.id, command.pinned); break
      case 'scene.delete': {
        const removed = this.store.transaction(() => {
          const scene = this.store.scenes.group(command.id)
          if (scene.revision !== command.revision) throw new Error('场景已更新，请重新打开设置并确认删除')
          const { sessions, exclusiveIds, conflict } = sceneDeletionImpact(scene.id, this.store.library.entries(), this.store.sessions())
          const ids = sessions.map(s => s.id)
          if (!sameIds(ids, command.confirmedSessionIds ?? [])) throw new Error('场景中的会话已变化，请重新确认删除')
          if (!sameIds(exclusiveIds, Object.keys(command.confirmedExclusiveRevisions))) throw new Error('场景专属实体已变化，请重新确认删除')
          if (!command.keepExclusiveEntities) {
            if (conflict) throw new Error(conflict)
            for (const id of exclusiveIds) {
              if (this.store.entity(id).revision !== command.confirmedExclusiveRevisions[id]) throw new Error('场景专属实体已更新，请重新确认删除')
            }
          }
          ids.forEach(id => this.assertIdle(id))
          ids.forEach(id => this.store.deleteSession(id))
          for (const profile of Object.values(scene.options?.members ?? {})) {
            for (const instance of profile.instances ?? []) {
              this.memory.removeInstance(instance.instanceId)
              new DataTables(this.store.db).remove(instance.instanceId)
            }
          }
          if (!command.keepExclusiveEntities) for (const id of exclusiveIds) this.store.deleteEntity(id)
          this.store.scenes.deleteGroup(scene.id)
          return ids
        })
        removed.forEach(id => this.titles.cancel(id))
        break
      }
      case 'scene.save': this.scenes.save(command, global, id => this.assertIdle(id)); break
      case 'session.members': case 'session.speaker': {
        const session = this.query.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('请等待本次发言结束后再调整本场设置或发言者')
        if (command.type === 'session.speaker') this.scenes.chooseSpeaker(session, command.speakerId)
        else this.scenes.members(session, command.memberIds, global, command.situation, command.history)
        break
      }
      case 'session.initial': {
        const session = this.query.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        return { kind: 'done', initialId: this.store.transaction(() => this.initial.save(session, command)) }
      }
      case 'initial.manage': return this.store.transaction(() => this.initial.manage(command, global))
      case 'session.fork': {
        const fork = this.store.transaction(() => {
          const session = this.query.session(command.sessionId, command.version)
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
      case 'session.delete': this.deleteSession(command.sessionId, command.version); break
      case 'character-profile.add': {
        const characterProfiles = [...global.characterProfiles ?? [], command.profile]
        this.store.transaction(() => this.dependencies.configs.saveGlobal({ ...global, characterProfiles, revision: global.revision + 1 }))
        break
      }
      case 'global.save': this.settings.save(global, command); break
      case 'connection.chatgpt': throw new Error('ChatGPT 订阅登录由桌面主进程处理')
      case 'connection.key': {
        const connection = global.connections.find((item) => item.id === command.connectionId)
        if (!connection) throw new Error('全局连接不存在')
        this.dependencies.credentials.save(connectionProvider(connection, 'credential'), command.key, connection.id)
        break
      }
      case 'session.display': {
        const session = this.query.session(command.sessionId, command.version)
        session.settings = normalizeSessionSettings({
          ...session.settings, replyDisplayMode: command.mode ?? undefined,
          ...(command.readingLayout !== undefined && { readingLayout: command.readingLayout ?? undefined }),
        })
        this.store.saveSession(session)
        break
      }
      case 'session.model': case 'session.thinking': case 'session.settings': {
        const session = this.query.session(command.sessionId, command.version)
        const sceneEdit = command.type === 'session.settings' ? command.scene : undefined
        if (command.type === 'session.settings' && !session.scene && (command.settings.sceneSpeakerMode !== undefined || command.settings.autoReplyLimit !== undefined || command.settings.allowHandoff !== undefined || command.settings.autoHandoff !== undefined)) throw new Error('发言方式和自动接话上限仅适用于多人会话')
        if (sceneEdit && !session.scene) throw new Error('请先邀请成员，再调整本场设置')
        if (command.type === 'session.settings' && command.settings.visualPins && !isDeepStrictEqual(command.settings.visualPins, session.settings.visualPins)) {
          if (session.scene) throw new Error('场景会话只能单独设置背景图，不能应用单聊固定项')
          const assets = visualAssets(this.scenes.speaker(session).imageLibrary ?? [])
          for (const key of ['portrait', 'background'] as const) {
            const image = command.settings.visualPins[key]
            if (image && !assets.some(a => a.id === image.$image)) throw new Error('请重新选择此实体可用于视觉联动的素材')
          }
        }
        const member = command.type === 'session.settings' ? command.member : undefined
        if (member && member.id !== session.entityId) throw new Error('当前成员已变化，请重新打开会话设置。')
        if (command.type === 'session.settings' && !member && !sceneEdit && onlyDisplayChanged(session.settings, command.settings)) {
          session.settings = command.settings
          this.store.saveSession(session)
          break
        }
        if (this.isActive(session.id)) throw new Error('生成期间只能修改回复展示、阅读布局和会话画面，请等本次生成结束后再修改其他会话设置')
        const validModelIds = new Set(global.models.map((item) => item.id))
        if (command.type === 'session.thinking' && command.modelProfileId !== session.settings.modelProfileId && command.modelProfileId !== session.scene?.options?.members?.[session.entityId]?.modelProfileId) throw new Error('会话选择的模型已改变，请重新选择思考强度')
        const settings = command.type === 'session.model' ? { ...session.settings, modelProfileId: command.modelProfileId }
          : command.type === 'session.thinking' ? withSessionThinkingOverride(session.settings, command.level ?? undefined, command.modelProfileId) : command.settings
        const filteredLevels = settings.thinkingLevels
          ? Object.fromEntries(Object.entries(settings.thinkingLevels).filter(([modelId]) => validModelIds.has(modelId)))
          : undefined
        const nextSettings = normalizeSessionSettings({ ...settings, thinkingLevels: filteredLevels })
        const subject = command.type === 'session.thinking' ? { ...nextSettings, modelProfileId: command.modelProfileId } : nextSettings
        resolveSessionScope(global, subject)
        const prevOverride = sessionThinkingOverride(session.settings, subject.modelProfileId)
        const nextOverride = sessionThinkingOverride(subject)
        const changedThinking = nextOverride !== prevOverride
        const sameModel = nextSettings.modelProfileId === session.settings.modelProfileId
        if ((sameModel || changedThinking) && nextOverride !== undefined) {
          const issue = thinkingIssue(resolveSessionSettings(global, subject).model)
          if (issue) throw new Error(issue)
        }
        const directory = nextSettings.workspaceDirectory
        if (directory && directory !== session.settings.workspaceDirectory && (!isAbsolute(directory) || resolve(directory) === parse(resolve(directory)).root)) throw new Error('会话工作目录必须是本机绝对目录，不能授权整个磁盘')
        this.store.transaction(() => {
          if (member?.books) this.selectBooks(session, member.books)
          if (member?.customMacros) session.context.customMacros = member.customMacros
          if (session.settings.workspaceDirectory !== nextSettings.workspaceDirectory) {
            const before = forSession(session), after = forSession({ ...session, settings: nextSettings })
            for (const instance of (session.scene?.memberIds ?? [session.entityId]).flatMap(id => this.scenes.speaker(this.store.session(session.id, id)).instances)) {
              const oldKeys = before.tools(instance).map((tool) => tool.info.key)
              const newKeys = after.tools(instance).map((tool) => tool.info.key)
              if (!sameIds(oldKeys, newKeys)) this.tools.revoke(session.id, instance.instanceId)
            }
          }
          session.settings = nextSettings
          if (session.scene && (nextSettings.sceneSpeakerMode !== 'model' || (sceneEdit && !sceneEdit.memberIds.includes(session.scene.nextSpeakerId)))) delete session.scene.speakerPinned
          this.store.saveSession(session)
          if (sceneEdit) this.scenes.members(session, sceneEdit.memberIds, global, sceneEdit.situation, sceneEdit.history)
        })
        if (command.type !== 'session.settings') return { kind: 'settings', version: session.version + 1 }
        break
      }
      case 'module.include': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        const instance = this.scenes.speaker(session).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance) throw new Error('实例不属于当前实体')
        this.entities.includeModule(session, instance, forSession(session), command.mode); break
      }
      case 'module.select-resources': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        this.selectBooks(session, command)
        this.store.saveSession(session)
        break
      }
      case 'table.preview': return { kind: 'table.preview', views: new DataTables(this.store.db).preview(command.config) }
      case 'table.page': case 'table.save': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        if (command.type === 'table.save') this.assertIdle(session.id)
        return manageTable(new DataTables(this.store.db), this.dependencies.registry, this.scenes.speaker(session), session, command)
      }
      case 'memory.save': case 'memory.delete': case 'memory.read-only': {
        const session = this.query.session(command.sessionId, command.version, 'memberId' in command ? command.memberId : undefined)
        const instance = this.scenes.speaker(session).instances.find((item) => item.instanceId === command.instanceId)
        const config = instance && this.dependencies.registry.memoryConfig(instance)
        if (!config || !session.context.includedInstances.includes(command.instanceId)) throw new Error('记忆本不属于当前会话')
        if (command.type === 'memory.read-only') {
          const rest = (session.context.readOnlyMemory ?? []).filter((id) => id !== command.instanceId)
          session.context.readOnlyMemory = command.readOnly ? [...rest, command.instanceId] : rest
          this.store.saveSession(session); break
        }
        const id = memoryTarget(session, command.instanceId, config).id
        if (this.runs.memoryOwner(id)) throw new Error('记忆本正在使用，请等待运行结束后再编辑')
        if (command.type === 'memory.save' && !!this.memory.entry(id, command.entry.key) === command.create) throw new Error(command.create ? '条目标识已存在' : '条目已不存在，请重新打开记忆本')
        this.memory.change(id, command.type === 'memory.delete' ? command.key : command.entry, command.revision); break
      }
      case 'module.state': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        if (!session.context.includedInstances.includes(command.instanceId)) throw new Error('请先纳入该实例')
        const shared = session.scene?.options?.instances?.find(i => i.instanceId === command.instanceId)
        if (shared && this.dependencies.registry.scenePolicy(shared) === 'separate') throw new Error('公共画面请在场景设置中调整')
        if (command.stepId) {
          const instance = this.scenes.speaker(session).instances.find(i => i.instanceId === command.instanceId)
          if (!instance || !forSession(session).processors(instance).some(n => n.id === command.stepId)) throw new Error('处理步骤不存在，请重新加载')
          const overrides = (session.context.processingStates ??= {})[command.instanceId] ??= {}
          if (command.state === 'default') delete overrides[command.stepId]
          else overrides[command.stepId] = command.state === 'enabled'
        } else if (command.state === 'default') delete session.context.instanceStates[command.instanceId]
        else session.context.instanceStates[command.instanceId] = command.state === 'enabled'
        this.store.saveSession(session); break
      }
      case 'variable.save': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        const instance = this.scenes.speaker(session).instances.find((item) => item.instanceId === command.instanceId)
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
        const session = this.query.session(command.sessionId, command.version, command.memberId)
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
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        return updateContext(session, this.scenes.speaker(session), forSession(session), command, (id) => {
          if (command.memberId) throw new ToolError('公共消息不能按成员修改，请在聊天区操作。')
          this.runs.assertMessageEditable(session.id, id)
        }, global.operationTimeouts?.regex)
          .then(entryId => {
            if ('customMacros' in command && command.customMacros) session.context.customMacros = command.customMacros
            this.store.saveSession(session); return { kind: 'done', ...(entryId && { entryId }) }
          })
      }
      case 'compression.cleanTools': {
        const session = this.query.session(command.sessionId, command.version)
        return this.compression.cleanTools(session, this.query.contextGroups(session), command.groupIds)
      }
      case 'compression.configure': case 'compression.generate': case 'compression.apply': case 'compression.edit':
        return this.compression.command(this.query.session(command.sessionId, command.version), command)
      case 'context.participation': {
        const session = this.query.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('请等待生成结束后再整理上下文')
        const pending = new Set(command.messageIds)
        const anchors = new Set<string>()
        for (const entry of session.context.entries) {
          if (entry.source.kind !== 'message') continue
          if (entry.mode.kind === 'message') anchors.add(entry.source.messageId)
          if (pending.delete(entry.source.messageId)) entry.enabled = command.enabled
        }
        if (pending.size) throw new Error('所选消息不属于当前会话或已删除')
        if (command.groupIds.length) {
          const groups = new Set(command.groupIds)
          for (const group of this.tools.selectedGroups(session.id, command.groupIds, session.scene && session.entityId)) {
            groups.delete(group.id)
            if (command.enabled && group.beforeMessageId !== null && !anchors.has(group.beforeMessageId)) {
              throw new Error('工具历史的位置失效，请先在「工具与授权」中重新定位')
            }
          }
          if (groups.size) throw new Error('所选工具历史不属于当前会话或成员，或已删除')
        }
        this.store.transaction(() => {
          if (command.groupIds.length) this.tools.setGroupParticipation(session.id, command.groupIds, command.enabled)
          this.store.saveSession(session)
        })
        break
      }
      case 'execution.dismiss': this.messages.apply(this.store.session(command.sessionId), command); break
      case 'message.insert': case 'message.save': case 'message.version': case 'message.greeting':
      case 'message.delete': case 'message.deleteAfter': case 'message.move': this.messages.apply(this.query.session(command.sessionId, command.version), command); break
      case 'processing.recover': {
        const session = this.query.session(command.sessionId, command.version)
        if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
        this.runs.recoverProcessing(session, command.runId, command.action); break
      }
      case 'dice.edit': case 'dice.roll': {
        const session = this.query.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        const entity = this.scenes.speaker(session), registry = forSession(session)
        const dice = sessionDice(registry, entity, session)
        if (!dice || dice.instanceId !== command.instanceId || command.entityRevision !== entity.revision) throw new Error('角色卡已变更，请重新打开。')
        if (command.type === 'dice.roll') {
          if (sessionStatus(this.status, registry, entity, session).panels.some(p => p.view.current?.state === 'failed')) throw new Error('请先处理上一轮未完成的状态结算。')
          return this.roll(session, dice, command.check, `我尝试${command.check.goal}`)
        }
        saveSheet(session, dice.instanceId, command.sheet)
        this.store.saveSession(session)
        break
      }
      case 'status.action': case 'status.edit': case 'status.retry': case 'status.skip': {
        const session = this.query.session(command.sessionId, command.version)
        if (session.scene) {
          const owner = command.type === 'status.action' || command.type === 'status.edit'
            ? command.memberId ?? (session.scene.options?.instances?.some(i => i.instanceId === command.instanceId)
              ? session.entityId : session.scene.memberIds.find(id => this.store.scenes.context(session.id, id)?.includedInstances.includes(command.instanceId)))
            : this.store.executions(session.id).find(r => r.id === command.runId)?.speakerId
          if (owner && !session.scene.memberIds.includes(owner)) throw new Error('状态面板所属成员不在场')
          if (owner && owner !== session.entityId) Object.assign(session,this.store.session(session.id,owner))
        }
        if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
        if (command.type === 'status.retry') { this.runs.retryStatus(session, command.runId, command.instanceId); break }
        const entity = this.scenes.speaker(session)
        const base = forSession(session)
        const { tableValue } = sessionTables(new DataTables(this.store.db), base, entity, session)
        const { panels, scope } = sessionStatus(this.status, base.withRuntimeContext({ tableValue, tableMemberId: session.entityId }), entity, session)
        const frame = panels.find(p => command.instanceId ? p.view.instanceId === command.instanceId : panels.length === 1)
        if (!frame) throw new Error('请指定当前会话已启用的状态面板')
        const { view } = frame
        if (command.type === 'status.skip') {
          if (view.current?.runId !== command.runId || view.current.state !== 'failed') throw new Error('只能跳过当前回复未完成的结算')
          const turn = this.status.selected([command.runId]).get(command.runId)!.find(t => t.instanceId === view.instanceId)!
          this.status.save(command.runId, { ...turn, ...archiveStatusIssue(view.current), state: 'skipped', material: null })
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
            const result = evaluateStatusAction(view.design.fields, view.values, action, !!command.runId, view.content)
            if (!result.ok) throw new Error(result.reason)
            const effect = statusActionEffect(action)
            if (effect.kind === 'chat.send' && effect.check) {
              if (!scope.dice || command.diceId !== scope.dice.instanceId) throw new Error('请启用「骰子与检定」并确认掷骰。')
              if (panels.some(p => p.view.current?.state === 'failed')) throw new Error('请先处理上一轮未完成的状态结算。')
              return this.roll(session, scope.dice, effect.check, effect.text)
            }
            if (command.diceId) throw new Error('行动已改变，请重新选择。')
            if (effect.kind === 'chat.draft') return { kind: 'draft', text: effect.text }
            if (effect.kind === 'chat.send') {
              const intent = { type: 'send', text: effect.text, sessionId: session.id, version: session.version, speakerId: entity.id } as const
              return this.runs.start(entity, this.scenes.input(session, intent), intent).then(id => ({ kind: 'run', id }))
            }
            const startsReply = actionStartsReply(effect)
            const next = applyStatusChanges(view.design.fields, view.values, result.changes, () => true)
            const journal = (session.context.statusActionJournal ??= {})[key] ??= []
            journal.push({ id: randomUUID(), afterMessageId: session.messages.at(-1)?.id ?? null, label: action.label,
              event: statusActionEvent(action), changes: result.changes,
              ...(startsReply && { startsReply: true as const }), ...(command.runId && { replyAction: { runId: command.runId, id: action.id } }),
            })
            const previousEdit = session.context.statusEdits?.[key]?.[anchor]
            if (previousEdit) for (const { field } of result.changes) delete previousEdit[field]
            this.store.transaction(() => {
              if (!this.status.saveSceneValues(session, view.instanceId, view.groupId, view.values, next)) throw new Error('场景状态已变化，请刷新后再试')
              this.store.saveSession(session)
            })
            if (startsReply) return this.generateForStatusAction(session.id, entity.id)
          } else {
            const next = applyStatusChanges(view.design.fields, view.values, command.changes, () => true)
            const edits = (session.context.statusEdits ??= {})[key] ??= {}
            const current = edits[anchor] ??= {}
            for (const { field } of command.changes) current[field] = next[field]
            this.store.transaction(() => {
              if (!this.status.saveSceneValues(session, view.instanceId, view.groupId, view.values, next)) throw new Error('场景状态已变化，请刷新后再试')
              this.store.saveSession(session)
            })
          }
        }
        break
      }
      case 'scene.auto-reply': {
        this.sceneTurns.autoReply(this.query.session(command.sessionId, command.version))
        break
      }
      case 'tool.state': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        const entity = this.scenes.speaker(session)
        const { registry, shared } = sessionModules(this.memory, this.status, forSession(session).forInstances(entity.instances), entity, session, { tables: new DataTables(this.store.db), processing: new ProcessingStore(this.store.db) })
        const tool = resolveTools(entity, session, registry, shared).find((item) => item.info.key === command.key)
        if (!tool) throw new Error('工具不属于当前有效模块')
        if (tool.info.moduleManaged) throw new ToolError('此工具随所属模块启用，无需单独设置。')
        const preference = toolPreferenceKey(tool.info)
        session.context.disabledTools = session.context.disabledTools.filter((key) => key !== preference)
        if (!command.enabled) session.context.disabledTools.push(preference)
        this.store.saveSession(session); break
      }
      case 'tool.group': {
        const session = this.query.session(command.sessionId, command.version, command.memberId)
        this.assertIdle(session.id)
        const [group] = this.tools.selectedGroups(session.id, [command.groupId], command.memberId)
        if (!group) throw new ToolError(command.memberId ? '工具历史不属于选定成员' : '工具历史不属于此会话')
        if (command.enabled && command.beforeMessageId !== null && !session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === command.beforeMessageId && entry.mode.kind === 'message')) throw new Error('位置需要是本会话普通消息之前')
        this.store.transaction(() => { this.tools.saveGroup(session.id, { ...group, enabled: command.enabled, beforeMessageId: command.beforeMessageId }); this.store.saveSession(session) }); break
      }
      case 'tool.group.delete': {
        const session = this.query.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        this.store.transaction(() => { this.tools.deleteGroup(session.id, command.groupId); this.store.saveSession(session) }); break
      }
      case 'search.key': this.dependencies.searchCredentials.save(command.provider, command.key); break
    }
    return { kind: 'done' }
  }
  private async roll(session: Session, dice: DiceView, check: Check, text: string): Promise<ChatResult> {
    const { record, next } = resolveCheck(dice, check)
    // 骰点和资源变化先随同一条行动落盘。生成未启动或中断时也不再次掷骰。
    appendMessage(session, text, 'user', 'user', null).dice = record
    saveSheet(session, dice.instanceId, next)
    this.store.saveSession(session)
    const result = await this.generateForStatusAction(session.id, session.entityId)
    return { kind: 'dice', record, ...(result.kind === 'status-action' && { replyIssue: result.replyIssue }) }
  }
  private async generateForStatusAction(sessionId: string, speakerId: string): Promise<ChatResult> {
    try {
      // 面板动作已经提交。使用该成员的新状态直接生成，不提交草稿，也不再选人。
      const session = this.store.session(sessionId, speakerId)
      const intent = { type: 'generate', sessionId, version: session.version, speakerId } as const
      const view = this.scenes.input(session, intent)
      const id = await this.runs.start(this.scenes.speaker(view), view, intent)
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
    await Promise.all([this.compression.shutdown(), this.sceneTurns.shutdown(), this.runs.shutdown(), Promise.allSettled(jobs.map(({ done }) => done))])
  }
}
