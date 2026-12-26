import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatMessage, ChatResult, Entity, Session, SessionContext } from '../contracts/chat'
import { checkInitialSessions, initialModuleIds, initialSessionSchema, type InitialSession } from '../contracts/initial-sessions'
import { resolveSessionSettings, type GlobalConfiguration, type SessionSettings } from '../contracts/configuration'
import { toolPreferenceKey } from '../contracts/tools'
import { referenceEntryId } from '../context/references'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { savedSheet } from './dice'
import { checkSummary } from '../contracts/dice'
import { initializeMessages } from './initialize'

function snapshot(store: ChatStore, session: Session, title: string): InitialSession {
  const { scene, settings } = session
  const { replyDisplayMode, readingLayout, toolHistoryMode, sceneSpeakerMode, allowHandoff, autoHandoff, autoReplyLimit } = settings
  if (session.messages.some(m => m.status !== 'complete')) throw new Error('请先处理未完成的消息，再转为初始会话。')
  const members = (scene?.memberIds ?? [session.entityId]).map(id => {
    const context = id === session.entityId ? session.context : store.session(session.id, id).context
    const { entries, includedInstances, instanceStates, readOnlyMemory, variableOverrides, resourceSelections, customMacros, hiddenMessages } = context
    const included = new Set(includedInstances)
    const disabledTools = context.disabledTools.flatMap(key => {
      // 旧版无法识别的工具键没有可迁移的实例身份。
      if (!key.startsWith('[')) return []
      const tuple: unknown = JSON.parse(key)
      return Array.isArray(tuple) && tuple.length === 3 && included.has(tuple[1]) ? [tuple] : []
    })
    const sheets = includedInstances.flatMap(key => {
      const sheet = savedSheet(context, session.messages, key)
      return sheet ? [[key, sheet] as const] : []
    })
    return { ...(sheets.length && { diceSheets: Object.fromEntries(sheets) }), memberId: scene && id, processingStates: context.processingStates, entries, includedInstances, instanceStates, readOnlyMemory, variableOverrides, resourceSelections, customMacros, hiddenMessages, disabledTools }
  })
  const messages = session.messages.map(m => ({ id: m.id, text: m.dice ? `${m.text}\n${checkSummary(m.dice)}` : m.text, author: m.author === 'initial' ? 'model' : m.author,
    speakerId: scene && m.speaker?.id, images: m.images?.map(image => image.assetId) }))
  return initialSessionSchema.parse({ title, members, messages, settings: { replyDisplayMode, readingLayout, toolHistoryMode, sceneSpeakerMode, allowHandoff, autoHandoff, autoReplyLimit },
    scene: scene && { situation: scene.situation, nextSpeakerId: scene.nextSpeakerId, speakerPinned: scene.speakerPinned } })
}

export class InitialSessions {
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry,
    private readonly seed: (entity: Entity, sessionId: string | null) => void) {}

  assertRemovable(modules: string[], sceneId?: string, members: string[] = []) {
    if (!modules.length && !members.length) return
    const removed = new Set(modules), leaving = new Set(members)
    for (const item of this.store.initial.contents(sceneId)) {
      const inUse = item.members.some(m => m.memberId && leaving.has(m.memberId)) || item.messages.some(m => m.speakerId && leaving.has(m.speakerId))
      if (inUse || item.members.some(m => initialModuleIds(m).some(id => removed.has(id)))) {
        throw new Error(`初始会话「${item.title}」仍在使用要移除的${inUse ? '成员' : '模块'}。请先将它转为普通会话或删除起点。`)
      }
    }
  }

  private check(ownerId: string, item: InitialSession) {
    const scene = item.scene && this.store.scenes.group(ownerId)
    const instances = new Map((scene?.memberIds ?? [ownerId]).map(id => {
      const all = [...this.store.entity(id).instances, ...scene?.options?.instances ?? [], ...scene?.options?.members?.[id]?.instances ?? []]
      return [scene && id, new Set(all.map(i => i.instanceId))]
    }))
    checkInitialSessions([item], instances, !!scene)
    return scene
  }

  save(session: Session, { title, replace }: Pick<Extract<ChatCommand, { type: 'session.initial' }>, 'title' | 'replace'>) {
    const ownerId = session.scene?.id ?? session.entityId
    const old = replace && this.store.initial.get(ownerId, replace)
    if (this.store.initial.summaries(ownerId).some(s => s.sourceId === session.id && s.id !== replace?.id)) throw new Error('这段会话已经是初始会话，请选择更新或复制。')
    const item = snapshot(this.store, session, title ?? old?.item.title ?? session.title)
    this.check(ownerId, item)
    if (!replace) return this.store.initial.add(ownerId, item, session.id)
    this.store.initial.update(replace.id, item, session.id)
    return replace.id
  }

  manage(command: Extract<ChatCommand, { type: 'initial.manage' }>, global: GlobalConfiguration): ChatResult {
    const { ownerId, action, id } = command
    const { item, sourceId } = this.store.initial.get(ownerId, command)
    switch (action.kind) {
      case 'rename': this.store.initial.update(id, { ...item, title: action.title }, sourceId); break
      case 'copy': return { kind: 'done', initialId: this.store.initial.add(ownerId, { ...item, title: action.title }, null) }
      case 'move': this.store.initial.move(ownerId, id, action.direction); break
      case 'append': {
        for (const { role, text, speakerId } of action.messages) {
          if (speakerId && (role !== 'assistant' || !item.scene || !item.members.some(m => m.memberId === speakerId))) throw new Error('只能为助手消息指定在场的发言成员。')
          const messageId = randomUUID(), entryId = randomUUID()
          item.messages.push({ id: messageId, author: role === 'user' ? 'user' : 'model', text, speakerId })
          for (const member of item.members) member.entries.push({ id: entryId, source: { kind: 'message', messageId }, enabled: true, mode: { kind: 'message', role } })
        }
        // 追加只改起点，不改原会话。解除关联后转回普通会话时保留新写的内容。
        this.store.initial.update(id, item, null)
        break
      }
      case 'delete': this.store.initial.remove(id); break
      case 'convert':
        this.store.initial.remove(id)
        if (sourceId) return { kind: 'session', id: sourceId }
        return this.start(ownerId, item, global)
      case 'start': return this.start(ownerId, { ...item, title: action.title ?? item.title }, global)
    }
    return { kind: 'done' }
  }

  install(ownerId: string, items: InitialSession[], global: GlobalConfiguration, settings?: SessionSettings) {
    const sessions = items.map(item => {
      const result = this.start(ownerId, item, global, settings)
      this.store.initial.add(ownerId, item, result.id)
      return result
    })
    return sessions[0]
  }

  private start(ownerId: string, item: InitialSession, global: GlobalConfiguration, defaults?: SessionSettings) {
    const scene = this.check(ownerId, item)
    const ids = item.members.map(m => m.memberId ?? ownerId)
    this.store.library.assertScope(ids, scene?.id)
    const settings: SessionSettings = { modelProfileId: scene?.options?.modelProfileId ?? global.defaultModelProfileId,
      userPersonaId: global.defaultUserPersonaId, workspaceDirectory: null, ...defaults, ...item.settings }
    const registry = this.registry.forSession(resolveSessionSettings(global, settings).scope)
    const sessionId = randomUUID(), next = item.scene?.nextSpeakerId ?? ownerId
    const names = new Map<string, string>()
    const name = (id: string) => {
      if (!names.has(id)) names.set(id, scene?.options?.members?.[id]?.name ?? this.store.entity(id).name)
      return names.get(id)!
    }
    const messageIds = new Map(item.messages.map(m => [m.id, randomUUID()]))
    const messages: ChatMessage[] = item.messages.map(m => {
      const speaker = m.speakerId ?? (!scene && m.author === 'model' ? ownerId : undefined)
      return { id: messageIds.get(m.id)!, text: m.text, author: m.author, edited: false, runId: null, status: 'complete', createdAt: new Date().toISOString(),
        ...(speaker && { speaker: { id: speaker, name: name(speaker) } }),
        ...(m.images && { images: m.images.map(assetId => ({ assetId, resourceId: randomUUID() })) }) }
    })
    const entryIds = new Map<string, string>()
    const contexts = new Map<string, SessionContext>()
    for (const { memberId, disabledTools, ...context } of structuredClone(item.members)) {
      const entity = this.store.entity(memberId ?? ownerId)
      const instances = [...entity.instances, ...scene?.options?.instances ?? [], ...scene?.options?.members?.[entity.id]?.instances ?? []]
      const resources = new Set(instances.filter(i => registry.resourceField(i)).map(i => i.instanceId))
      for (const entry of context.entries) {
        const source = entry.source
        if (source.kind === 'message') source.messageId = messageIds.get(source.messageId)!
        const position = entry.mode.kind === 'history' && entry.mode.position
        if (typeof position === 'object' && position.kind === 'anchor') position.messageId = messageIds.get(position.messageId)!
        if (source.kind === 'module' && resources.has(source.instanceId)) entry.id = referenceEntryId(sessionId, source.instanceId, source.contributionId)
        else {
          if (!entryIds.has(entry.id)) entryIds.set(entry.id, randomUUID())
          entry.id = entryIds.get(entry.id)!
        }
      }
      if (context.hiddenMessages) context.hiddenMessages = context.hiddenMessages.map(id => messageIds.get(id)!)
      contexts.set(entity.id, { ...context, disabledTools: disabledTools.map(([moduleId, instanceId, toolId]) => toolPreferenceKey({ moduleId, instanceId, toolId })) })
    }
    const session: Session = { id: sessionId, title: item.title, version: 1, entityId: next, messages, settings, context: contexts.get(next)! }
    if (scene && item.scene) session.scene = { id: scene.id, name: scene.name, background: scene.background, memberIds: ids, names: {}, ...item.scene }
    else if (!messages.length) {
      const entity = this.store.entity(ownerId)
      initializeMessages(entity, session, registry)
      for (const message of messages) message.speaker = { id: ownerId, name: entity.name }
    }
    this.store.insertSession(session, false)
    for (const [id, context] of contexts) {
      if (scene) this.store.scenes.saveContext(sessionId, id, context)
      const entity = this.store.entity(id)
      this.seed({ ...entity, instances: [...entity.instances, ...scene?.options?.members?.[id]?.instances ?? []] }, sessionId)
    }
    if (!scene) this.store.rememberGuideSession(ownerId, sessionId)
    return { kind: 'session' as const, id: sessionId, ...(scene && { sceneId: scene.id }) }
  }
}
