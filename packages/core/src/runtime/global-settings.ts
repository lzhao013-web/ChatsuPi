import { sceneInstances } from './scene-profile'
import { isDeepStrictEqual } from 'node:util'
import type { ModuleInstance, ChatCommand, Entity, Session } from '../contracts/chat'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { resolveSessionSettings, connectionProvider, type GlobalConfiguration } from '../contracts/configuration'
import { statusFieldEvolution, statusStyleEntry, inspectStatusStyle, statusValidationMessage, type StatusPanelGroup } from '../contracts/status-panel'
import { modelRemovalImpact, sameIds } from '../contracts/configuration-impact'
import type { ChatDependencies } from './chat-dependencies'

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

export class GlobalSettings {
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry,
    private readonly validateModel: ChatDependencies['validateModel']) {}

  save(global: GlobalConfiguration, command: Extract<ChatCommand, { type: 'global.save' }>) {
    if (command.config.revision !== global.revision) throw new Error('全局配置已更新，请重新加载')
    for (const model of command.config.models) this.validateModel({
      provider: connectionProvider(command.config.connections.find((connection) => connection.id === model.connectionId)!, model.modelId),
      maxTokens: model.maxTokens, temperature: model.temperature, requestMode: model.requestMode,
      ...(model.thinkingLevel === undefined ? {} : { thinkingLevel: model.thinkingLevel }),
      capabilities: model.capabilities,
    })
    const sceneOwners = this.store.scenes.groups().map(scene => {
      const references = [scene.options?.modelProfileId, ...Object.values(scene.options?.members ?? {}).map(m => m.modelProfileId)]
      if (references.some(id => id && !command.config.models.some(m => m.id === id))) throw new Error(`请先更换场景「${scene.name}」或其成员使用的模型`)
      return { label: `场景「${scene.name}」`, items: sceneInstances(scene.options) }
    })
    const retainedProfiles = new Set(command.config.characterProfiles?.map(({ id }) => id))
    const removedProfiles = new Set(global.characterProfiles?.map(({ id }) => id).filter((id) => !retainedProfiles.has(id)))
    if (removedProfiles.size) {
      const owners = [...sceneOwners,
        ...this.store.entities().map(({ name, instances }) => ({ label: `实体「${name}」`, items: instances })),
        ...this.store.configs.presets().presets.map(({ name, modules }) => ({ label: `预设「${name}」`, items: modules })),
      ].filter(({ items }) => items.some((item) => {
        const id = this.registry.characterProfileId(item)
        return id !== undefined && removedProfiles.has(id)
      }))
      if (owners.length) throw new Error(`角色设定仍被${owners.map(({ label }) => label).join('、')}使用，请先更换设定或复制到本地。`)
    }
    this.validateStatusLibrary(global, command.config)
    const removedBooks = (global.worldBooks ?? []).filter((book) => !command.config.worldBooks?.some((next) => next.id === book.id))
    if (removedBooks.length) {
      const removed = new Set(removedBooks.map(book => book.id))
      for (const item of this.store.initial.contents()) {
        if (item.members.some(m => Object.values(m.resourceSelections ?? {}).some(ids => ids.some(id => removed.has(id))))) throw new Error(`初始会话「${item.title}」仍在使用待删除的世界书，请先更新初始会话。`)
      }
      for (const owner of sceneOwners) this.registry.validateBookBindings(owner.items, command.config.worldBooks ?? [])
      for (const entity of this.store.entities()) this.registry.validateBookBindings(entity.instances, command.config.worldBooks ?? [])
      for (const preset of this.store.configs.presets().presets) this.registry.validateBookBindings(preset.modules, command.config.worldBooks ?? [])
    }
    const removedBookIds = new Set(removedBooks.map((book) => book.id))
    const sessions = this.store.sessions()
    const { remaining: modelIds, affected: affectedSessions } = modelRemovalImpact(command.config.models, sessions)
    const affected = affectedSessions.map(session => session.id)
    const reassignment = command.modelReassignment
    if (!reassignment && affected.length) throw new Error('待删除的模型仍被会话使用，请选择替代模型')
    if (reassignment && (!modelIds.has(reassignment.modelProfileId) || !sameIds(affected, reassignment.sessionIds))) throw new ToolError('受影响的会话或替代模型已变化，请重新确认删除', { code: 'version_conflict' })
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
      this.store.configs.saveGlobal({ ...command.config, appearance: command.config.appearance ?? global.appearance, revision: global.revision + 1 })
    })
  }

  private validateStatusBindings(items: Pick<Entity['instances'][number], 'moduleId' | 'configVersion' | 'config'>[], global: GlobalConfiguration): void {
    for (const item of items) {
      const id = this.registry.statusStyleId(item)
      if (id && !statusStyleEntry(global.statusPanels ?? [], id)) throw new Error('不能绑定或删除正在引用的状态面板，请先调整实体或预设的选择。')
    }
  }
  validateStatusLibrary(previous: GlobalConfiguration, next: GlobalConfiguration, replacement?: Entity): void {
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
    const registry = this.registry.forGlobal(next)
    const validate = (owner: string, items: Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>[]) => {
      if (removed) this.validateStatusBindings(items, next)
      for (const item of items) {
        const styleId = registry.statusStyleId(item)
        if (!styleId || !evolved.has(styleId)) continue
        const issue = registry.configurationIssue(item)
        if (issue) throw new ToolError(`「${owner}」的状态面板：${issue}`)
      }
    }
    for (const scene of this.store.scenes.groups()) validate(scene.name, sceneInstances(scene.options))
    for (const entry of this.store.entities()) {
      const entity = replacement?.id === entry.id ? replacement : entry
      validate(entity.name, entity.instances)
    }
    for (const preset of this.store.configs.presets().presets) validate(preset.name, preset.modules)
  }
}
