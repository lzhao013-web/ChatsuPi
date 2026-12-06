import type { ModuleRegistry } from '../modules/registry'
import { currentResources, resourceVersion, type ContentKind, type ResourceSurface, type ReplyResource } from '../contracts/entity-content'
import type { ChatMessage, Entity, SessionContext } from '../contracts/chat'

export function resourceScope(entity: Entity, context: SessionContext, messages: readonly ChatMessage[]) {
  const active = new Set(entity.instances.filter(i => context.includedInstances.includes(i.instanceId) && (context.instanceStates[i.instanceId] ?? i.enabled)).map(i => i.instanceId))
  const versions = new Map(messages.map(m => [m.id, resourceVersion(m)]))
  return (r: ReplyResource) => r.owner?.entityId === entity.id && active.has(r.owner.instanceId) && versions.get(r.messageId) === r.versionKey
}

/** 宿主把每个结果交给一个展示位置。折叠、可见性和提供者的实现不参与匹配。 */
export type ResourceReceiver = (granted: readonly ContentKind[]) => (resource: ReplyResource) => void
export interface ResourceOutlet {
  accepts: readonly ContentKind[]
  includes: (r: ReplyResource) => boolean
  deliver: (r: ReplyResource) => void
}
export function routeResources(resources: readonly ReplyResource[], outlets: readonly ResourceOutlet[]) {
  return resources.filter(r => {
    const outlet = outlets.find(o => o.accepts.includes(r.content.kind) && o.includes(r))
    if (!outlet) return true
    outlet.deliver(r)
    return false
  })
}

/** 每次加载会话重新装配。缺省展示器只接收没有被任何区域接管的结果。 */
export class SessionPresentation {
  private outlets: ResourceOutlet[] = []
  private surfaces: ResourceSurface[] = []

  addMember(entity: Entity, context: SessionContext, registry: ModuleRegistry, includes: ResourceOutlet['includes'], receivers: ReadonlyMap<string, ResourceReceiver> = new Map()) {
    const claimed = new Set<ContentKind>()
    const reader = registry.contentFor(entity, context)
    for (const instance of entity.instances) {
      if (!context.includedInstances.includes(instance.instanceId) || !(context.instanceStates[instance.instanceId] ?? instance.enabled)) continue
      const accepts = [...new Set(registry.presentation(instance))].filter(kind => !claimed.has(kind))
      accepts.forEach(kind => claimed.add(kind))
      const receive = receivers.get(instance.instanceId)
      if (receive) {
        this.outlets.push({ includes, accepts, deliver: receive(accepts) })
      } else if (accepts.length) {
        const surface = { instanceId: instance.instanceId, label: `${entity.name} · ${instance.name}`, resources: currentResources(reader, accepts) }
        this.surfaces.push(surface)
        this.outlets.push({ includes, accepts, deliver: r => { surface.resources.push(r) } })
      }
    }
  }
  distribute(resources: readonly ReplyResource[]) {
    return { replyResources: resources, inlineResourceIds: routeResources(resources, this.outlets).map(r => r.id), resourceSurfaces: this.surfaces }
  }
}
