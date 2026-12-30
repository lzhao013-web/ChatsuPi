import { sceneInstances } from './scene-profile'
import { memberContext } from './scenes'
import { randomUUID } from 'node:crypto'
import type { ModuleInstance, ModuleMode, ChatCommand, ChatResult, Entity, Session } from '../contracts/chat'
import { entriesFor } from '../context/compile'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import type { ModuleTemplate } from '../contracts/presets'
import { remapInitialSessions, unpackEntityImages } from '../contracts/exchange'
import type { InitialSessions } from './initial-sessions'
import { restoreResources } from './resource-import'
import { assemblyIds, instantiatePreset, templatesFromInstances } from '../modules/presets'
import { PresetStore } from '../storage/preset-store'
import type { ChatStore } from '../storage/chat-store'
import { initializeMessages } from './initialize'
import { DataTables } from '../storage/data-tables'
import { MemoryStore } from '../storage/memory-store'
import { ToolStore } from '../storage/tool-store'
import { resolveSessionScope, type SessionSettings, type GlobalConfiguration } from '../contracts/configuration'
import { moduleRemovalImpact, sameIds } from '../contracts/configuration-impact'
import type { ChatDependencies } from './chat-dependencies'

type EntityCommand = Extract<ChatCommand, { type: `entity.${string}` | `preset.${string}` | 'guide.open' | 'guide.reset' | 'session.create' }>
type SceneTarget = { sceneId: string; revision: number }

export class EntityManagement {
  private readonly memory: MemoryStore
  private readonly tools: ToolStore
  private readonly presets: PresetStore
  constructor(private readonly store: ChatStore,
    private readonly dependencies: Pick<ChatDependencies, 'registry' | 'guideModules' | 'restoreEntityImages' | 'presets'>,
    private readonly initial: InitialSessions,
    private readonly assertIdle: (id: string) => void, private readonly cancelTitle: (id: string) => void) {
    this.memory = new MemoryStore(store.db)
    this.tools = new ToolStore(store.db)
    this.presets = new PresetStore(store, dependencies.registry, store.db, dependencies.presets)
    store.transaction(() => { if (!store.guide()) this.createGuide(store.configs.global()) })
  }

  command(command: EntityCommand, global: GlobalConfiguration): ChatResult {
    switch (command.type) {
      case 'preset.save': case 'preset.copy': case 'preset.delete': case 'preset.from-entity': {
        const id = this.presets.command(command)
        return id === null ? { kind: 'done' } : { kind: 'preset', id }
      }
      case 'guide.open': return { kind: 'session', id: this.openGuide(global, command) }
      case 'guide.reset': return this.store.transaction<ChatResult>(() => {
        const previous = this.store.guide()?.entityId ?? null
        if (previous !== command.guideEntityId) throw new Error('AI 向导已变化，请重新确认重置。')
        if (previous) this.store.detachGuide(previous)
        return { kind: 'entity', id: this.createGuide(global).id }
      })
      case 'entity.scene': case 'entity.import': case 'entity.start': return this.store.transaction<ChatResult>(() => {
        const input = command.type === 'entity.scene' ? command.source : command
        const file = 'file' in input ? structuredClone(input.file.content) : null
        const source = 'preset' in input ? input.preset && this.presets.get(input.preset.id, input.preset.revision) : file
        const assets = file && unpackEntityImages(file)
        const next = file ? restoreResources(file, this.dependencies.registry.list(), global, this.store) : global
        const ids = assemblyIds(source?.modules ?? [])
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: source ? instantiatePreset(source, assets?.ids, ids) : [], ...assets?.settings,
          ...(file?.replyDisplayMode && { replyDisplayMode: file.replyDisplayMode }),
        }
        const items = file?.initialSessions?.length ? remapInitialSessions(file.initialSessions, ids, assets!.ids) : []
        if (command.type === 'entity.scene') {
          this.createSceneEntity(entity, command, next, assets?.images)
          if (items.length) {
            this.store.scenes.direct(entity.id)
            for (const item of items) this.store.initial.add(entity.id, item, null)
          }
          return { kind: 'entity', id: entity.id }
        }
        const settings = { modelProfileId: command.modelProfileId, userPersonaId: command.userPersonaId, workspaceDirectory: null }
        if (items.length) {
          this.createEntity(entity, next)
          const result = this.initial.install(entity.id, items, next, settings)
          this.dependencies.restoreEntityImages(assets!.images)
          return result
        }
        return { kind: 'session', id: this.startEntity(entity, settings, next, assets?.images) }
      })
      case 'entity.create': {
        const preset = command.presetId === null ? null : this.presets.get(command.presetId)
        const entity: Entity = { id: randomUUID(), name: command.name, revision: 1, instances: preset ? instantiatePreset(preset) : [] }
        this.createEntity(entity, global)
        return { kind: 'entity', id: entity.id }
      }
      case 'entity.save': this.saveEntity(command); break
      case 'entity.organize':
        this.store.transaction(() => {
          for (const id of command.ids) this.store.entity(id)
          const { ids, action } = command
          if (action.kind === 'makeExclusive') {
            const { scene, issue } = this.store.exclusiveTarget(ids, action.sceneId)
            if (!scene) throw new Error(issue)
            if (scene.revision !== action.revision) throw new Error('场景已变化，请重新选择。')
            const added = ids.filter(id => !scene.memberIds.includes(id))
            if (added.length) {
              this.store.scenes.sessionIds(scene.id).forEach(this.assertIdle)
              this.store.scenes.update({ ...scene, memberIds: [...scene.memberIds, ...added] })
            }
          }
          this.store.library.organize(ids, action)
        })
        break
      case 'entity.pin':
        this.store.library.assertScope([command.id])
        this.store.pinEntity(command.id, command.pinned)
        break
      case 'entity.delete': {
        const entity = this.store.entity(command.id)
        if (entity.revision !== command.revision) throw new Error('实体已更新，请重新确认删除')
        if (this.store.scenes.groups().some(s=>s.memberIds.includes(entity.id)) || this.store.sessions().some(s=>s.sceneId!==entity.id && s.memberIds.includes(entity.id))) throw new Error('此实体仍被多人场景或会话使用，请先移除成员引用')
        const sessions = this.store.sessions().filter((session) => session.sceneId === entity.id)
        if (!sameIds(sessions.map((session) => session.id), command.confirmedSessionIds)) throw new Error('关联会话已变化，请重新确认删除')
        sessions.forEach((session) => this.assertIdle(session.id))
        this.store.deleteEntity(entity.id)
        sessions.forEach((session) => this.cancelTitle(session.id))
        break
      }
      case 'session.create': {
        this.store.library.assertScope([command.entityId])
        const entity = this.store.entity(command.entityId)
        return { kind: 'session', id: this.startDirectSession(entity, { modelProfileId: command.modelProfileId ?? global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId, workspaceDirectory: null }, global, command.title) }
      }
    }
    return { kind: 'done' }
  }

  saveSceneMember(sceneId: string, sourceId: string, entity: Entity) {
    if (this.store.library.entries()[entity.id]?.sceneId !== sceneId) throw new ToolError('只能修改本场景专属实体。')
    const { removed, affected } = moduleRemovalImpact(this.store.entity(entity.id), entity.instances, this.store.sessions())
    if (affected.some(s => s.sceneId !== sceneId)) throw new ToolError('卸载会影响本场景以外的会话，请在实体设置中操作。')
    this.saveEntity({ ...entity, type: 'entity.save', confirmedRemovedIds: removed.map(i => i.instanceId), confirmedSessionIds: affected.map(s => s.id) }, sourceId)
  }

  private saveEntity(command: Extract<ChatCommand, { type: 'entity.save' }>, finishedSessionId?: string): void {
    const old = this.store.entity(command.id)
    if (old.revision !== command.revision) throw new ToolError('实体已更新，请重新加载后编辑', { code: 'version_conflict' })
    const global = this.store.configs.global()
    this.dependencies.registry.forGlobal(global).validate(command.instances)
    if (command.instances.length) {
      const { entities, unavailableEntities } = this.store.entityCatalog()
      const ids = new Set(command.instances.map((item) => item.instanceId))
      if (this.store.scenes.groups().some(scene => sceneInstances(scene.options).some(i => ids.has(i.instanceId)))) throw new Error('实例 ID 属于场景')
      if (entities.some((entity) => entity.id !== old.id && entity.instances.some((item) => ids.has(item.instanceId)))) throw new Error('实例 ID 属于其他实体')
      if (unavailableEntities.length && command.instances.some((item) => !old.instances.some((prior) => prior.instanceId === item.instanceId))) {
        throw new Error(`无法核实新增实例的 ID，请先修复实体「${unavailableEntities[0].name}」的配置。`)
      }
    }
    for (const instance of command.instances) {
      const previous = old.instances.find((item) => item.instanceId === instance.instanceId)
      if (previous && this.dependencies.registry.memoryConfig(instance)?.scope !== this.dependencies.registry.memoryConfig(previous)?.scope) throw new Error('不能改变既有记忆本的作用域，请添加新的记忆本')
      if (previous && previous.moduleId !== instance.moduleId) throw new Error('不能改变既有实例的模块类型')
    }
    const impact = moduleRemovalImpact(old, command.instances, this.store.sessions())
    const removed = impact.removed.map(item => item.instanceId), affected = impact.affected
    if (!sameIds(removed, command.confirmedRemovedIds)) throw new Error('请确认移除模块实例及其会话覆盖的影响范围')
    if (removed.length && !sameIds(affected.map((session) => session.id), command.confirmedSessionIds)) throw new ToolError('受影响会话已变化，请重新确认', { code: 'version_conflict' })
    this.initial.assertRemovable(removed)
    if (removed.length) for (const session of affected) if (session.id !== finishedSessionId) this.assertIdle(session.id)
    this.store.transaction(() => {
      for (const item of command.instances) {
        const previous = old.instances.find(i => i.instanceId === item.instanceId)
        const config = this.dependencies.registry.tableConfig(item)
        if (config && previous) new DataTables(this.store.db).configure(item.instanceId, this.dependencies.registry.tableConfig(previous)!, config)
      }
      this.store.saveEntity({ ...old, name: command.name, instances: command.instances,
        ...(command.imageLibrary === undefined ? {} : { imageLibrary: command.imageLibrary }),
        ...(command.appearance === undefined ? {} : { appearance: command.appearance }),
        ...(command.replyDisplayMode === undefined ? {} : { replyDisplayMode: command.replyDisplayMode }),
      })
      this.seedModuleData(command.instances.filter((item) => !old.instances.some((prior) => prior.instanceId === item.instanceId)), old.id, null)
      for (const id of removed) {
        this.memory.removeInstance(id)
        new DataTables(this.store.db).remove(id)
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
          delete session.context.diceSheets?.[id]
          delete session.context.diceEdits?.[id]
          if (session.context.processingStates) delete session.context.processingStates[id]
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

  seedModuleData(instances: Entity['instances'], entityId: string, sessionId: string | null): void {
    for (const instance of instances) {
      const table = this.dependencies.registry.tableConfig(instance)
      if (table && (table.scope === 'session') === (sessionId !== null)) new DataTables(this.store.db).create(instance.instanceId, { entity: entityId, session: sessionId ?? undefined }, table)
      const config = this.dependencies.registry.memoryConfig(instance)
      if (config && (config.scope === 'session') === (sessionId !== null)) this.memory.create(instance.instanceId, entityId, sessionId, config.initial)
    }
  }
  private newSession(entity: Entity, title: string, settings: SessionSettings, global: GlobalConfiguration): Session {
    const registry = this.dependencies.registry.forSession(resolveSessionScope(global, settings))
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
      this.seedModuleData(entity.instances, entity.id, session.id)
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
    if (this.store.entity(entity.id).revision !== entity.revision) throw new ToolError('实体已更新，请重新确认另存的内容。', { code: 'version_conflict' })
    return this.presets.command({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name, description: '' })!
  }
  configurationPreset(presetId: string) {
    const { id, revision, name, modules } = this.presets.get(presetId)
    return { id, revision, name, moduleIds: modules.map(m => m.moduleId), modules: modules.map(m => `${m.name}（${m.moduleId}${m.enabled ? '' : '，停用'}）`) }
  }
  configurationScene(sceneId: string) {
    const scene = this.store.scenes.groups().find(s => s.id === sceneId)
    if (!scene) throw new ToolError('目标场景不存在，请核对 catalog / scene 中的场景 ID。', { code: 'target_not_found' })
    return { sceneId, name: scene.name || '未命名场景', revision: scene.revision }
  }
  createConfiguredEntity(name: string, modules: ModuleTemplate[], scene?: SceneTarget, base?: { id: string; revision: number }, sourceSessionId?: string) {
    const instances = base ? instantiatePreset(this.presets.get(base.id, base.revision)) : []
    const entity: Entity = { id: randomUUID(), revision: 1, name, instances: [...instances, ...instantiatePreset({ modules })] }
    const instanceIds = entity.instances.map(i => i.instanceId)
    const global = this.store.configs.global()
    if (scene) {
      this.createSceneEntity(entity, scene, global, undefined, sourceSessionId)
      return { entityId: entity.id, sceneId: scene.sceneId, instanceIds }
    }
    this.createEntity(entity, global)
    return { entityId: entity.id, instanceIds }
  }
  private createEntity(entity: Entity, global: GlobalConfiguration) {
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    this.store.transaction(() => { this.store.insertEntity(entity); this.seedModuleData(entity.instances, entity.id, null) })
  }
  copySceneMember(member: Entity, name: string, target: SceneTarget, sourceSessionId: string) {
    const instances = instantiatePreset({ modules: templatesFromInstances(member.instances) })
    const copy = { ...member, id: randomUUID(), revision: 1, name, instances }
    this.createSceneEntity(copy, target, this.store.configs.global(), undefined, sourceSessionId)
    return { entityId: copy.id, sceneId: target.sceneId, instanceIds: instances.map(i => i.instanceId) }
  }
  private createSceneEntity(entity: Entity, target: SceneTarget, global: GlobalConfiguration, images?: Record<string, string>, sourceSessionId?: string) {
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    this.store.transaction(() => {
      const scene = this.store.scenes.group(target.sceneId)
      if (scene.revision !== target.revision) throw new ToolError('场景已变化，请重新确认。', { code: 'version_conflict' })
      // 专属实体只追加到默认名册。工具可以立即取得新 ID，本场登场仍需单独邀请。
      for (const id of this.store.scenes.sessionIds(scene.id)) if (id !== sourceSessionId) this.assertIdle(id)
      this.store.scenes.update({ ...scene, memberIds: [...scene.memberIds, entity.id] })
      this.store.insertEntity(entity)
      this.store.library.addExclusive(entity.id, scene.id)
      this.seedModuleData(entity.instances, entity.id, null)
      if (images) this.dependencies.restoreEntityImages(images)
    })
  }
  private startEntity(entity: Entity, settings: SessionSettings, global: GlobalConfiguration, images?: Record<string, string>): string {
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    const session = this.newSession(entity, '对话 1', settings, global)
    this.store.transaction(() => {
      this.store.insertEntity(entity); this.seedModuleData(entity.instances, entity.id, null)
      this.store.insertSession(session, true); this.seedModuleData(entity.instances, entity.id, session.id)
      if (images) this.dependencies.restoreEntityImages(images)
    })
    return session.id
  }
  private createGuide(global: GlobalConfiguration): Entity {
    const entity: Entity = { id: randomUUID(), revision: 1, name: 'ChatsuPi 向导', instances: instantiatePreset({ modules: this.dependencies.guideModules() }) }
    this.dependencies.registry.forGlobal(global).validate(entity.instances)
    this.store.insertEntity(entity)
    this.seedModuleData(entity.instances, entity.id, null)
    this.store.registerGuide(entity.id)
    this.store.pinEntity(entity.id, true)
    return entity
  }
  private openGuide(global: GlobalConfiguration, { resumeSessionId: requested, fresh, modelProfileId }: Extract<EntityCommand, { type: 'guide.open' }>): string {
    return this.store.transaction(() => {
      const existing = this.store.guide()
      if (requested && !existing) throw new Error('内置向导已删除，请重新打开')
      // 首次接入指定了本次模型，另开单聊，不改动之前离线查看指引的会话。
      if (existing && !modelProfileId) {
        const sessionId = this.store.resumeGuideSession(existing.entityId, existing.sessionId, requested)
        if (sessionId && (!fresh || (this.store.session(sessionId).messages.length === 0 && this.store.executions(sessionId).length === 0))) {
          return sessionId
        }
      }
      const settings = { modelProfileId: modelProfileId ?? global.defaultModelProfileId, userPersonaId: null, workspaceDirectory: null }
      const entity = existing ? this.store.entity(existing.entityId) : this.createGuide(global)
      return this.startDirectSession(entity, settings, global)
    })
  }
  configurationTarget(id: string) {
    const session = this.store.configurationSummary(id)
    if (!session) throw new ToolError('指定的单聊已删除或变为多人会话，请重新选择调整目标。', { code: 'target_not_found' })
    const entity = this.store.entity(session.entityId)
    return { id, entityId: entity.id, version: session.version, revision: entity.revision, label: `${entity.name} / ${session.title}`,
      modules: entity.instances.map(i => ({ name: i.name, included: session.included.includes(i.instanceId), enabled: session.states[i.instanceId] ?? i.enabled })) }
  }

  attachSessionModule(session: Session, revision: number, module: ModuleTemplate) {
    const entity = this.store.entity(session.entityId)
    const [instance] = instantiatePreset({ modules: [module] })
    const registry = this.dependencies.registry.forSession(resolveSessionScope(this.store.configs.global(), session.settings))
    this.store.transaction(() => {
      this.saveEntity({ type: 'entity.save', id: entity.id, revision, name: entity.name, instances: [...entity.instances, instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
      this.includeModule(session, instance, registry)
    })
    return instance.instanceId
  }
  includeModule(session: Session, instance: ModuleInstance, registry: ModuleRegistry, mode?: ModuleMode) {
    if (session.context.includedInstances.includes(instance.instanceId)) throw new Error('此实例已纳入')
    const entries = entriesFor(instance, registry)
    if (mode) for (const entry of entries) {
      if (JSON.stringify(entry.mode) !== JSON.stringify(mode)) delete entry.followPlacement
      entry.mode = structuredClone(mode)
    }
    session.context.includedInstances.push(instance.instanceId)
    session.context.entries.push(...entries)
    this.store.transaction(() => { this.store.saveSession(session); this.seedModuleData([instance], session.entityId, session.id) })
  }
}
