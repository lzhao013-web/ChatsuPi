import { isDeepStrictEqual } from 'node:util'
import { sceneMemberFields } from '../contracts/status-panel'
import { entriesFor } from '../context/compile'
import type { Scene } from '../contracts/chat'
import { resolveSessionScope, type GlobalConfiguration } from '../contracts/configuration'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { DataTables } from '../storage/data-tables'
import { MemoryStore } from '../storage/memory-store'
import { ToolStore } from '../storage/tool-store'
import { sceneInstances } from './scene-profile'

function owner(scene: Scene, instanceId: string) {
  return Object.entries(scene.options?.members ?? {}).find(([, m]) => m.instances?.some(i => i.instanceId === instanceId))?.[0]
}

export function validateSceneOptions(registry: ModuleRegistry, { memberIds, options }: Pick<Scene, 'memberIds' | 'options'>, global: GlobalConfiguration) {
  const modules = options?.instances ?? []
  const members = Object.entries(options?.members ?? {})
  const models = new Set(global.models.map(m => m.id))
  for (const id of [options?.modelProfileId, ...members.map(([, p]) => p.modelProfileId)]) {
    if (id && !models.has(id)) throw new ToolError('场景或成员引用的模型不存在')
  }
  for (const [id, profile] of members) {
    if (!memberIds.includes(id)) throw new ToolError('只能为场景名册中的成员设置覆盖')
    if (profile.instances) registry.validate(profile.instances)
  }
  registry.validate(modules, 'scene')
  if (options?.memberFields?.length && modules.filter(i => registry.statusPanel(i)).length > 1) {
    throw new ToolError('多块场景面板请在各实例的 config.memberFields 中分别指定按成员保存的字段。')
  }
  for (const instance of modules) {
    const fields = registry.statusPanel(instance)?.group.fields
    if (!fields) continue
    const personal = new Set(sceneMemberFields(instance, options))
    for (const key of personal) if (!fields.some(f => f.id === key)) throw new ToolError('请重新选择按成员保存的面板字段')
    for (const f of fields) if (f.kind === 'number' && f.maxFrom && personal.has(f.maxFrom) !== personal.has(f.id)) throw new ToolError('数值和它的动态上限需要使用相同的保存范围')
  }
}

/** 调用者已在同一事务内核对场景修订号并写入新配置。 */
export function configureScene(store: ChatStore, base: ModuleRegistry, global: GlobalConfiguration, scene: Scene, previous?: Scene) {
  const { options } = scene
  const registry = base.forGlobal(global)
  const modules = options?.instances ?? []
  store.library.assertScope(scene.memberIds, scene.id)
  for (const id of scene.memberIds) store.entity(id)
  validateSceneOptions(registry, scene, global)
  if (isDeepStrictEqual(previous?.options, options)) return
  const owned = sceneInstances(options), before = sceneInstances(previous?.options)
  if (new Set(owned.map(i => i.instanceId)).size !== owned.length) throw new Error('不能重复使用场景实例编号')
  const reserved = new Set(store.scenes.groups().filter(g => g.id !== scene.id).flatMap(g => sceneInstances(g.options)).map(i => i.instanceId))
  if (owned.length) for (const entity of store.entities()) for (const i of entity.instances) reserved.add(i.instanceId)
  const memory = new MemoryStore(store.db), tables = new DataTables(store.db)
  for (const i of owned) {
    if (reserved.has(i.instanceId)) throw new Error('实例编号已被其他实体或场景使用')
    const old = before.find(o => o.instanceId === i.instanceId)
    const member = owner(scene, i.instanceId)
    const book = registry.memoryConfig(i)
    if (old && (old.moduleId !== i.moduleId || owner(previous!, i.instanceId) !== member || book?.scope !== registry.memoryConfig(old)?.scope)) throw new Error('不能更换既有实例的归属、类型或记忆范围')
    const table = registry.tableConfig(i)
    if (table) {
      if (old) tables.configure(i.instanceId, registry.tableConfig(old)!, table)
      else if (table.scope === 'scene') tables.create(i.instanceId, { scene: scene.id }, table)
      else if (table.scope === 'entity') tables.create(i.instanceId, { entity: member }, table)
      if (table.scope === 'member') for (const entity of scene.memberIds) tables.create(i.instanceId, { scene: scene.id, entity }, table)
    }
    if (!old && book) {
      if (!member) memory.createScene(i.instanceId, scene.id, book.initial)
      else if (book.scope === 'entity') memory.create(i.instanceId, member, null, book.initial)
    }
  }
  if (!previous) return
  const removed = new Set(before.filter(i => !owned.some(o => o.instanceId === i.instanceId)).map(i => i.instanceId))
  for (const id of removed) {
    memory.removeInstance(id)
    tables.remove(id)
    store.db.prepare('DELETE FROM scene_status WHERE scene_id=? AND binding LIKE ?').run(scene.id, `${id}:%`)
  }
  const tools = new ToolStore(store.db)
  for (const sessionId of store.scenes.sessionIds(scene.id)) {
    for (const id of removed) tools.revoke(sessionId, id)
    for (const id of store.scenes.contextOwners(sessionId)) {
      const wasIndependent = previous.options?.members?.[id]?.instances !== undefined
      const independent = options?.members?.[id]?.instances !== undefined
      const { speech, ...context } = store.scenes.context(sessionId, id)!
      if (wasIndependent !== independent) tools.revokeActor(sessionId, id)
      context.entries = context.entries.filter(e => e.source.kind !== 'module' || !removed.has(e.source.instanceId))
      context.includedInstances = context.includedInstances.filter(i => !removed.has(i))
      for (const key of removed) {
        delete context.instanceStates[key]
        if (context.processingStates) delete context.processingStates[key]
        delete context.variableOverrides[key]
        if (context.resourceSelections) delete context.resourceSelections[key]
        if (context.readOnlyMemory) context.readOnlyMemory = context.readOnlyMemory.filter(id => id !== key)
        for (const records of [context.statusEdits, context.statusActions, context.statusActionJournal]) {
          if (records) for (const binding of Object.keys(records)) if (binding.startsWith(`${key}:`)) delete records[binding]
        }
      }
      const added = [...modules, ...options?.members?.[id]?.instances ?? []].filter(i => !context.includedInstances.includes(i.instanceId))
      if (!added.length && !removed.size) continue
      const scoped = base.forSession(resolveSessionScope(global, store.session(sessionId, id).settings))
      for (const i of added) {
        context.includedInstances.push(i.instanceId)
        context.entries.push(...entriesFor(i, scoped))
        const table = scoped.tableConfig(i)
        if (table?.scope === 'session') tables.create(i.instanceId, { entity: id, session: sessionId }, table)
        if (table?.scope === 'member') tables.create(i.instanceId, { entity: id, scene: scene.id }, table)
        const book = scoped.memoryConfig(i)
        if (book?.scope === 'session' && !modules.includes(i)) memory.create(i.instanceId, id, sessionId, book.initial)
      }
      store.scenes.saveContext(sessionId, id, context, speech)
    }
  }
}
