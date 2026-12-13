import { sceneMember, type Entity, type ModuleInstance, type SceneOptions, type Session, type SessionContext } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'

export function sceneInstances(options?: SceneOptions) {
  return [...options?.instances ?? [], ...Object.values(options?.members ?? {}).flatMap(m => m.instances ?? [])]
}

/** 只改变发言视角。配置文件和会话内暂时被接管的条目仍保留原来的实例标识。 */
export function participatingEntity(entity: Entity, options: SceneOptions | undefined, registry: ModuleRegistry, context: SessionContext): Entity {
  if (!options) return entity
  const member = sceneMember(entity, options)
  const shared = options.instances ?? []
  const replaced = new Set(shared.filter(i => registry.scenePolicy(i) === 'replace' && activeInstance(context, i)).map(i => i.moduleId))
  return { ...member, instances: [...shared, ...member.instances.filter(i => !replaced.has(i.moduleId))] }
}

export function activeInstance(context: SessionContext, instance: ModuleInstance) {
  return context.includedInstances.includes(instance.instanceId) && (context.instanceStates[instance.instanceId] ?? instance.enabled)
}

export function speaker(store: ChatStore, registry: ModuleRegistry, session: Session) {
  return participatingEntity(store.entity(session.entityId), session.scene?.options, registry, session.context)
}

export function speakerSettings(session: Session) {
  const modelProfileId = session.scene?.options?.members?.[session.entityId]?.modelProfileId
  return modelProfileId ? { ...session.settings, modelProfileId } : session.settings
}
