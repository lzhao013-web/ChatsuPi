import { sceneMember, type HistoryAccess } from '../contracts/chat'
import { unpackScene } from './scene-import'
import type { InitialSessions } from './initial-sessions'
import type { InitialSession } from '../contracts/initial-sessions'
import { restoreResources } from './resource-import'
import { configureScene } from './scene-configuration'
import { sceneInstances, speaker } from './scene-profile'
import { DataTables } from '../storage/data-tables'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatInputPreviewQuery, Entity, Scene, Session, SessionContext } from '../contracts/chat'
import { resolveSessionScope, type GlobalConfiguration } from '../contracts/configuration'
import { entriesFor } from '../context/compile'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import { resolveRegexRules } from '../regex/rules'
import { ToolStore } from '../storage/tool-store'
import type { ChatStore } from '../storage/chat-store'

export function memberContext(entity: Entity, registry: ModuleRegistry): SessionContext {
  return { includedInstances: entity.instances.map(i => i.instanceId), disabledTools: [], entries: entity.instances.flatMap(i => entriesFor(i, registry)), instanceStates: {}, variableOverrides: {} }
}

export function sceneSessionMemberIds(scene: Scene, requested?: string[]) {
  if (!requested) return scene.memberIds
  if (requested.some(id => !scene.memberIds.includes(id))) throw new ToolError('请从场景名册中选择新会话成员。')
  return requested
}

export class Scenes {
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry, private readonly seed: (entity: Entity, sessionId: string | null) => void, private readonly initial: InitialSessions) {}

  speaker(session: Session) { return speaker(this.store, this.registry, session) }

  save(command: Extract<ChatCommand, { type: 'scene.save' }>, global: GlobalConfiguration, assertIdle: (id: string) => void) {
    this.store.transaction(() => {
      const previous = this.store.scenes.group(command.id)
      const scene = { ...command, options: command.options ?? previous.options }
      this.store.scenes.sessionIds(scene.id).forEach(assertIdle)
      this.store.scenes.update(scene)
      const retained = new Set(sceneInstances(scene.options).map(i => i.instanceId))
      const removed = sceneInstances(previous.options).map(i => i.instanceId).filter(id => !retained.has(id))
      this.initial.assertRemovable(removed, scene.id, previous.memberIds.filter(id => !scene.memberIds.includes(id)))
      configureScene(this.store, this.registry, global, scene, previous)
    })
  }

  private initialContext(entity: Entity, scene: Scene, registry: ModuleRegistry) {
    const instances = [...scene.options?.instances ?? [], ...scene.options?.members?.[entity.id]?.instances ?? [], ...entity.instances]
    return memberContext({ ...entity, instances }, registry)
  }

  private seedMember(entity: Entity, scene: Scene, sessionId: string) {
    for (const instance of scene.options?.instances ?? []) {
      const table = this.registry.tableConfig(instance)
      if (table?.scope === 'member') new DataTables(this.store.db).create(instance.instanceId, { scene: scene.id, entity: entity.id }, table)
    }
    this.seed({ ...entity, instances: [...entity.instances, ...scene.options?.members?.[entity.id]?.instances ?? []] }, sessionId)
  }

  private install(session: Session, scene: Scene, ids: string[], next: string, global: GlobalConfiguration, situation: string, history = scene.options?.history, staged?: ReadonlyMap<string, Entity>) {
    // 归属变更不妨碍已有会话调整顺序或移除成员，只校验新加入的成员。
    this.store.library.assertScope(ids.filter(id => !session.scene?.memberIds.includes(id)), scene.id)
    const previous = session.scene?.memberIds ?? [session.entityId]
    const registry = this.registry.forSession(resolveSessionScope(global, session.settings))
    if (!session.scene) {
      const entity = this.store.entity(session.entityId)
      for (const message of session.messages) {
        if (!message.speaker && (message.author === 'initial' || message.author === 'model')) message.speaker = { id: entity.id, name: entity.name }
      }
      session.scene = { id: scene.id, name: scene.name, background: scene.background, situation, memberIds: ids, nextSpeakerId: next, names: {} }
      this.store.saveSession(session)
    }
    for (const id of ids) {
      if (previous.includes(id)) continue
      // 同一事务中修改的原件尚未发布到文件，首次入场要用本轮已批准的装配。
      const entity = staged?.get(id) ?? this.store.entity(id)
      const saved = this.store.scenes.context(session.id, id)
      const context = saved ?? this.initialContext(entity, scene, registry)
      if (history === 'present') {
        const known = new Set(context.knownAtDeparture)
        context.hiddenMessages = session.messages.map(m => m.id).filter(mid => !known.has(mid))
      } else delete context.hiddenMessages
      delete context.knownAtDeparture
      this.store.scenes.saveContext(session.id, id, context, saved?.speech)
      if (!saved) this.seedMember(entity, scene, session.id)
    }
    this.store.scenes.roster(session.id, scene.id, ids, next, situation)
  }

  importFile(command: Extract<ChatCommand, { type: 'scene.import' }>, global: GlobalConfiguration, restoreImages: (assets: Record<string, string>) => void) {
    return this.store.transaction(() => {
      const content = structuredClone(command.file.content)
      const next = restoreResources(content, this.registry.list(), global, this.store, command.confirmedMissingBookIds)
      const { entities, scene, images, initialSessions } = unpackScene(content)
      const registry = this.registry.forGlobal(next)
      const members = new Map(content.members.map((member, index) => [member.id, entities[index].id]))
      for (const instance of scene.options.instances ?? []) {
        const table = registry.tableConfig(instance)
        if (!table) continue
        for (const item of [...table.views, ...table.actions]) {
          // 保留空名单，不让已离场的成员引用变成对所有人开放。
          if (item.members) item.members = item.members.flatMap(id => members.get(id) ?? [])
        }
        instance.config = table
      }
      for (const entity of entities) {
        registry.validate(entity.instances)
        this.store.insertEntity(entity)
        this.seed(entity, null)
      }
      const result = this.create({ type: 'scene.create', ...scene }, next, initialSessions, command.modelProfileId)
      for (const id of scene.memberIds) this.store.library.addExclusive(id, result.sceneId)
      restoreImages(images)
      return result
    })
  }

  create(command: Extract<ChatCommand, { type: 'scene.create' | 'scene.session' }>, global: GlobalConfiguration, items?: InitialSession[], modelProfileId?: string) {
    return this.store.transaction(() => {
      const scene: Scene = command.type === 'scene.session' ? this.store.scenes.group(command.sceneId)
        : { id: randomUUID(), revision: 1, name: command.name, background: command.background, memberIds: command.memberIds, options: command.options }
      const settings = { modelProfileId: modelProfileId ?? scene.options?.modelProfileId ?? global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId, workspaceDirectory: null }
      if (command.type === 'scene.create') {
        this.store.scenes.create(scene)
        configureScene(this.store, this.registry, global, scene)
        if (items?.length) return { ...this.initial.install(scene.id, items, global, settings), sceneId: scene.id }
      }
      const initial = command.type === 'scene.session' ? command : undefined
      const ids = sceneSessionMemberIds(scene, initial?.memberIds)
      const entity = this.store.entity(ids[0])
      const context = this.initialContext(entity, scene, this.registry.forSession(resolveSessionScope(global, settings)))
      const session: Session = { id: randomUUID(), entityId: entity.id, title: initial?.title ?? this.store.nextSessionTitle(scene.id), version: 1, settings, messages: [], context }
      this.store.insertSession(session, initial?.title === undefined)
      this.seedMember(entity, scene, session.id)
      this.install(session, scene, ids, entity.id, global, initial?.situation ?? '')
      return { kind: 'session' as const, id: session.id, sceneId: scene.id }
    })
  }

  members(session: Session, ids: string[], global: GlobalConfiguration, situation = session.scene?.situation ?? '', history?: HistoryAccess, staged?: ReadonlyMap<string, Entity>) {
    this.store.transaction(() => {
      let scene: Scene, next: string
      if (session.scene) {
        scene = this.store.scenes.group(session.scene.id)
        const leaving = session.scene.memberIds.filter(id => !ids.includes(id))
        if (leaving.length) {
          this.rules(session)
          for (const id of leaving) {
            if (session.scene.ruleIssues?.[id]) throw new Error(session.scene.ruleIssues[id])
            const { speech, ...context } = this.store.scenes.context(session.id, id)!
            const hidden = new Set(context.hiddenMessages)
            context.knownAtDeparture = session.messages.map(m => m.id).filter(mid => !hidden.has(mid))
            this.store.scenes.saveContext(session.id, id, context, speech)
            this.store.scenes.retire(session.id, id, session.scene.rulesBySpeaker![id])
            new ToolStore(this.store.db).revokeActor(session.id, id)
          }
        }
        next = ids.includes(session.scene.nextSpeakerId) ? session.scene.nextSpeakerId : ids[0]
      } else {
        if (!ids.includes(session.entityId) || ids.length < 2) throw new Error('邀请时需要保留原成员并选择新成员')
        scene = { id: randomUUID(), revision: 1, memberIds: ids, name: '', background: '' }
        this.store.scenes.create(scene)
        next = ids.find(id => id !== session.entityId)!
      }
      if (session.scene?.speakerPinned && next !== session.scene.nextSpeakerId) {
        delete session.scene.speakerPinned
        this.store.saveSession(session)
      }
      this.install(session, scene, ids, next, global, situation, history, staged)
    })
  }

  chooseSpeaker(session: Session, id: string | null) {
    const scene = session.scene
    if (!scene || (id !== null && !scene.memberIds.includes(id))) throw new Error('只能点名本场会话中的成员')
    if (id !== null) this.store.entity(id)
    if (session.settings.sceneSpeakerMode !== 'model') {
      if (id === null) throw new Error('请先启用模型选择发言')
      this.store.scenes.chooseSpeaker(session.id, id)
      return
    }
    if (id === null) delete scene.speakerPinned
    else scene.speakerPinned = true
    this.store.transaction(() => {
      if (id !== null) this.store.scenes.advance(session.id, id)
      this.store.saveSession(session)
    })
  }

  input(session: Session, intent: ChatInputPreviewQuery): Session {
    if (!session.scene) {
      if ('speakerId' in intent && intent.speakerId && intent.speakerId !== session.entityId) throw new Error('发言者不属于本场会话')
      return session
    }
    const id = (intent.type === 'retry' || intent.type === 'resume') ? this.store.latestRun(session.id)?.speakerId
      : 'messageId' in intent ? session.messages.find(m => m.id === intent.messageId)?.speaker?.id
      : 'speakerId' in intent ? intent.speakerId : undefined
    if (id && !session.scene.memberIds.includes(id)) throw new Error('发言者不在本场会话，请先邀请该成员')
    const view = id && id !== session.entityId ? this.store.session(session.id, id) : session
    this.rules(view)
    return view
  }

  /** 公开回复按作者的规则处理，不把其他成员的模块正文或工具交给发言者。 */
  rules(session: Session) {
    const scene = session.scene
    if (!scene) return
    const ids = new Set([...scene.memberIds, ...session.messages.flatMap(m => m.speaker ? [m.speaker.id] : [])])
    const registry = this.registry.forSession(resolveSessionScope(this.store.configs.global(), session.settings))
    scene.rulesBySpeaker = {}; scene.ruleIssues = {}
    for (const id of ids) {
      if (!scene.memberIds.includes(id)) {
        scene.rulesBySpeaker[id] = this.store.scenes.retiredRules(session.id, id) ?? []
        continue
      }
      const entity = this.store.configs.readEntity(id)
      if ('issue' in entity) { scene.ruleIssues[id] = entity.issue; continue }
      const context = id === session.entityId ? session.context : this.store.scenes.context(session.id, id)!
      try { scene.rulesBySpeaker[id] = resolveRegexRules(sceneMember(entity, scene.options), { ...session, entityId: id, context }, registry) }
      catch (error) { scene.ruleIssues[id] = error instanceof Error ? error.message : '无法解析此成员的正则规则' }
    }
  }
}
