import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ChatCommand, ChatEvent, ChatResult, ChatState, ContextPreview, Entity, MessageEntry, RunIntent, Session } from '../contracts/chat'
import type { ModelSettings, ProviderSettings } from '../contracts/model'
import { entriesFor, previewContext } from '../context/compile'
import { updateContext } from '../context/edit'
import type { AppPreset, ModuleRegistry } from '../modules/registry'
import { ChatStore } from '../storage/chat-store'
import { appendMessage, RunService, type PrepareModel } from './runs'
import { canRetry, replacementTarget, resolveOperation } from './operations'
import { initializeMessages } from './initialize'
import { ToolStore } from '../storage/tool-store'
import { resolveTools } from './tools'
import type { SearchProvider } from '../contracts/tools'

interface Dependencies {
  registry: ModuleRegistry; presets: AppPreset[]; defaults: ModelSettings
  catalog: { id: string; name: string }[]; prepare: PrepareModel
  validateModel: (settings: ModelSettings) => void
  credentials: { has: (provider: ProviderSettings) => boolean; save: (provider: ProviderSettings, key: string) => void }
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
  private readonly tools: ToolStore
  constructor(db: Database.Database, private readonly dependencies: Dependencies) {
    this.store = new ChatStore(db)
    this.tools = new ToolStore(db)
    this.runs = new RunService(this.store, dependencies.registry, dependencies.prepare, dependencies.emit, dependencies.onFatal)
  }
  load(sessionId: string | null): ChatState {
    const session = sessionId ? this.store.session(sessionId) : null
    const runs = session ? this.store.runs(session.id) : []
    const previewFor = (current: Session, intent: RunIntent): ContextPreview => {
      try {
        const operation = resolveOperation(current, intent, runs[0])
        return previewContext(this.store.entity(current.entityId), current, this.dependencies.registry, operation.result, this.tools.groups(current.id))
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '上下文编译失败', items: [], order: [], bindings: [], variableErrors: [] } }
    }
    const target = session ? replacementTarget(session) : null
    const latest = runs[0]
    const generation: ChatState['generation'] = {
      regenerate: session && target ? { messageId: target, preview: previewFor(session, { type: 'regenerate', messageId: target }) } : null,
      retry: session && canRetry(latest) ? { runId: latest.id, result: latest.result, preview: previewFor(session, { type: 'retry', runId: latest.id }) } : null,
    }
    const defaults = this.store.defaults() ?? this.dependencies.defaults
    return {
      entities: this.store.entities(), sessions: this.store.sessions(), session,
      defaults, models: this.dependencies.catalog, modules: this.dependencies.registry.list(),
      presets: this.dependencies.presets.map(({ id, name }) => ({ id, name })),
      hasCredential: session ? this.dependencies.credentials.has(session.model.provider) : false,
      defaultHasCredential: this.dependencies.credentials.has(defaults.provider),
      tools: session ? resolveTools(this.store.entity(session.entityId), session, this.dependencies.registry).map((item) => item.info) : [],
      toolCalls: session ? this.tools.calls(session.id) : [], toolGroups: session ? this.tools.groups(session.id) : [], toolGrants: session ? this.tools.grants(session.id) : [],
      searchCredentials: { tavily: this.dependencies.searchCredentials.has('tavily'), exa: this.dependencies.searchCredentials.has('exa') },
      runs, active: this.runs.list(), preview: session ? previewFor(session, { type: 'generate' }) : null, generation,
    }
  }
  private session(id: string, version: number): Session {
    const session = this.store.session(id)
    if (session.version !== version) throw new Error('会话已更新，请重新加载后操作')
    return session
  }
  private assertIdle(id: string): void { if (this.runs.isActive(id)) throw new Error('请先停止运行并等待结束，再删除会话或实体') }
  private messageEntry(session: Session, messageId: string): MessageEntry {
    const entry = session.context.entries.find((item) => item.source.kind === 'message' && item.source.messageId === messageId)
    if (!entry || entry.source.kind !== 'message') throw new Error('消息上下文引用不存在')
    return entry as MessageEntry
  }
  private saveEntity(command: Extract<ChatCommand, { type: 'entity.save' }>): void {
    const old = this.store.entity(command.id)
    if (old.revision !== command.revision) throw new Error('实体已更新，请重新加载后编辑')
    this.dependencies.registry.validate(command.instances)
    for (const instance of command.instances) {
      const previous = old.instances.find((item) => item.instanceId === instance.instanceId)
      if (previous && previous.moduleId !== instance.moduleId) throw new Error('不能改变既有实例的模块类型')
      if (this.store.entities().some((entity) => entity.id !== old.id && entity.instances.some((item) => item.instanceId === instance.instanceId))) throw new Error('实例 ID 属于其他实体')
    }
    const removed = old.instances.filter((item) => !command.instances.some((next) => next.instanceId === item.instanceId)).map((item) => item.instanceId)
    const affected = this.store.sessions().filter((session) => session.entityId === old.id)
    if (!sameIds(removed, command.confirmedRemovedIds)) throw new Error('请确认移除模块实例及其会话覆盖的影响范围')
    if (removed.length && !sameIds(affected.map((session) => session.id), command.confirmedSessionIds)) throw new Error('受影响会话已变化，请重新确认')
    if (removed.length) affected.forEach((session) => this.assertIdle(session.id))
    this.store.transaction(() => {
      this.store.saveEntity({ id: old.id, name: command.name, revision: old.revision, instances: command.instances })
      if (!removed.length) return
      for (const summary of affected) {
        const session = this.store.session(summary.id)
        session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'module' || !removed.includes(entry.source.instanceId))
        session.context.includedInstances = session.context.includedInstances.filter((id) => !removed.includes(id))
        for (const id of removed) {
          this.tools.revoke(session.id, id)
          delete session.context.instanceStates[id]
          delete session.context.variableOverrides[id]
        }
        this.store.saveSession(session)
      }
    })
  }
  command(command: ChatCommand): ChatResult {
    switch (command.type) {
      case 'entity.create': {
        const preset = this.dependencies.presets.find((preset) => preset.id === command.presetId)
        if (!preset) throw new Error('创建预设不存在')
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: preset.createInstances(command.name) }
        this.dependencies.registry.validate(entity.instances)
        this.store.insertEntity(entity)
        return { kind: 'entity', id: entity.id }
      }
      case 'entity.save': this.saveEntity(command); break
      case 'entity.delete': {
        const entity = this.store.entity(command.id)
        if (entity.revision !== command.revision) throw new Error('实体已更新，请重新确认删除')
        const sessions = this.store.sessions().filter((session) => session.entityId === entity.id)
        if (!sameIds(sessions.map((session) => session.id), command.confirmedSessionIds)) throw new Error('关联会话已变化，请重新确认删除')
        sessions.forEach((session) => this.assertIdle(session.id))
        this.store.deleteEntity(entity.id)
        break
      }
      case 'session.create': {
        const entity = this.store.entity(command.entityId)
        const session: Session = {
          id: randomUUID(), entityId: entity.id, title: command.title, version: 1,
          model: this.store.defaults() ?? structuredClone(this.dependencies.defaults),
          context: { includedInstances: entity.instances.map((instance) => instance.instanceId), disabledTools: [], entries: entity.instances.flatMap((instance) => entriesFor(instance, this.dependencies.registry)), instanceStates: {}, variableOverrides: {} }, messages: [],
        }
        this.store.transaction(() => {
          initializeMessages(entity, session, this.dependencies.registry)
          this.store.insertSession(session)
        })
        return { kind: 'session', id: session.id }
      }
      case 'session.delete': {
        this.session(command.sessionId, command.version); this.assertIdle(command.sessionId)
        this.store.deleteSession(command.sessionId); break
      }
      case 'model.save': {
        this.dependencies.validateModel(command.settings)
        this.store.transaction(() => {
          if (command.sessionId !== null) {
            if (command.version === null) throw new Error('保存会话模型需要版本')
            const session = this.session(command.sessionId, command.version)
            session.model = command.settings; this.store.saveSession(session)
          } else this.store.saveDefaults(command.settings)
          if (command.apiKey !== undefined) this.dependencies.credentials.save(command.settings.provider, command.apiKey)
        })
        break
      }
      case 'module.include': {
        const session = this.session(command.sessionId, command.version)
        const instance = this.store.entity(session.entityId).instances.find((item) => item.instanceId === command.instanceId)
        if (!instance) throw new Error('实例不属于当前实体')
        if (session.context.includedInstances.includes(instance.instanceId)) throw new Error('此实例已纳入')
        const entries = entriesFor(instance, this.dependencies.registry)
        if (command.mode) for (const entry of entries) entry.mode = structuredClone(command.mode)
        session.context.includedInstances.push(instance.instanceId)
        session.context.entries.push(...entries); this.store.saveSession(session); break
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
        if (!this.dependencies.registry.resolve(instance).variables.some((variable) => variable.name === command.name)) throw new Error('该实例不提供此名称变量')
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
      case 'entry.save':
      case 'entry.move':
      case 'entry.state':
      case 'entry.reset':
      case 'custom.create':
      case 'custom.save':
      case 'custom.delete': {
        const session = this.session(command.sessionId, command.version)
        updateContext(session, this.store.entity(session.entityId), this.dependencies.registry, command, (id) => this.runs.assertMessageEditable(session.id, id))
        this.store.saveSession(session); break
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
      case 'message.delete': {
        const session = this.session(command.sessionId, command.version)
        this.runs.assertMessageEditable(session.id, command.messageId)
        this.messageEntry(session, command.messageId)
        session.messages = session.messages.filter((message) => message.id !== command.messageId)
        session.context.entries = session.context.entries.filter((entry) => entry.source.kind !== 'message' || entry.source.messageId !== command.messageId)
        this.store.saveSession(session); break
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
      case 'send':
      case 'generate':
      case 'retry':
      case 'regenerate': {
        const session = this.session(command.sessionId, command.version)
        return { kind: 'run', id: this.runs.start(this.store.entity(session.entityId), session, command) }
      }
      case 'tool.approve': {
        this.store.session(command.sessionId)
        this.runs.approve(command.sessionId, command.runId, command.callId, command.allow, command.remember); break
      }
      case 'tool.state': {
        const session = this.session(command.sessionId, command.version)
        if (!resolveTools(this.store.entity(session.entityId), session, this.dependencies.registry).some((item) => item.info.key === command.key)) throw new Error('工具不属于当前有效模块')
        session.context.disabledTools = session.context.disabledTools.filter((key) => key !== command.key)
        if (!command.enabled) session.context.disabledTools.push(command.key)
        this.store.saveSession(session); break
      }
      case 'tool.revoke': {
        this.store.session(command.sessionId); this.tools.revoke(command.sessionId); this.runs.revoke(command.sessionId); break
      }
      case 'tool.group': {
        const session = this.session(command.sessionId, command.version)
        this.assertIdle(session.id)
        const group = this.tools.groups(session.id).find((item) => item.id === command.groupId)
        if (!group) throw new Error('工具历史不属于此会话')
        if (command.enabled && command.beforeMessageId !== null && !session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === command.beforeMessageId && entry.mode.kind === 'message')) throw new Error('位置需要是本会话普通消息之前')
        this.store.transaction(() => { this.tools.saveGroup(session.id, { ...group, enabled: command.enabled, beforeMessageId: command.beforeMessageId }); this.store.saveSession(session) }); break
      }
      case 'search.key': this.dependencies.searchCredentials.save(command.provider, command.key); break
      case 'stop': this.runs.stop(command.sessionId, command.runId); break
    }
    return { kind: 'done' }
  }
  shutdown(): Promise<void> { return this.runs.shutdown() }
}
