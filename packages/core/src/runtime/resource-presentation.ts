import { configuredSteps, stepEnabled } from '../contracts/processing'
import type { ModuleRegistry } from '../modules/registry'
import { automaticResourceKind, automaticResourceSources, currentResources, resourceVersion, type AutomaticResource, type ContentKind, type ResourceSource, type ResourceSurface, type ReplyResource } from '../contracts/entity-content'
import type { ChatMessage, Entity, SessionContext } from '../contracts/chat'

export function resourceScope(entity: Entity, context: SessionContext, messages: readonly ChatMessage[]) {
  const active = new Set(entity.instances.filter(i => context.includedInstances.includes(i.instanceId) && (context.instanceStates[i.instanceId] ?? i.enabled)).map(i => i.instanceId))
  for (const i of entity.instances) {
    if (!active.has(i.instanceId)) continue
    for (const n of configuredSteps(i.config)) if (stepEnabled(context.processingStates, i.instanceId, n)) active.add(n.id)
  }
  const hidden = new Set(context.hiddenMessages)
  const versions = new Map(messages.filter(m => !hidden.has(m.id)).map(m => [m.id, resourceVersion(m)]))
  return (r: ReplyResource) => r.owner?.entityId === entity.id && active.has(r.owner.instanceId) && versions.get(r.messageId) === r.versionKey
}

type DeliverResource = (resource: ReplyResource, slot?: string) => boolean | void
/** 指定位置可因状态条件拒收。收起整个面板不影响投递。 */
export type ResourceReceiver = (granted: readonly AutomaticResource[]) => DeliverResource
interface ResourceOutlet {
  automatic: ReadonlySet<ContentKind>
  slots: ReadonlyMap<string, ContentKind>
  instanceId: string
  includes: (r: ReplyResource) => boolean
  deliver: DeliverResource
}
function routeResources(resources: readonly ReplyResource[], outlets: readonly ResourceOutlet[]) {
  return resources.filter(resource => {
    const { placement, content: { kind } } = resource
    if (placement) {
      const target = outlets.find(outlet => outlet.instanceId === placement.instanceId &&
        outlet.slots.get(placement.slot) === kind && outlet.includes(resource))
      if (target && target.deliver(resource, placement.slot) !== false) return false
    }
    const outlet = outlets.find(target => target.automatic.has(kind) && target.includes(resource))
    if (!outlet) return true
    outlet.deliver(resource)
    return false
  })
}

/** 每次加载会话重新装配。缺省展示器只接收没有被任何区域接管的结果。 */
export class SessionPresentation {
  private outlets: ResourceOutlet[] = []
  private surfaces: ResourceSurface[] = []

  addMember(entity: Entity, context: SessionContext, registry: ModuleRegistry, includes: ResourceOutlet['includes'], receivers: ReadonlyMap<string, ResourceReceiver> = new Map()) {
    const claimed = new Map<ContentKind, Set<ResourceSource>>()
    const reader = registry.contentFor(entity, context)
    for (const instance of entity.instances) {
      if (!context.includedInstances.includes(instance.instanceId) || !(context.instanceStates[instance.instanceId] ?? instance.enabled)) continue
      const presentation = registry.presentation(instance)
      if (!presentation) continue
      const { instanceId } = instance
      const granted = presentation.automatic.flatMap((selection): AutomaticResource[] => {
        const kind = automaticResourceKind(selection)
        const prior = claimed.get(kind) ?? new Set<ResourceSource>()
        const requested = automaticResourceSources(selection)
        const sources = requested.filter(source => !prior.has(source))
        if (!sources.length) return []
        sources.forEach(source => prior.add(source))
        claimed.set(kind, prior)
        return [sources.length === requested.length ? selection : { kind, sources }]
      })
      const automatic = new Set(granted.filter(selection => automaticResourceSources(selection).includes('reply')).map(automaticResourceKind))
      const receive = receivers.get(instanceId)
      if (receive) {
        const slots = new Map(presentation.slots.map(({ slot, type }) => [slot, type]))
        this.outlets.push({ includes, automatic, slots, instanceId, deliver: receive(granted) })
      } else if (granted.length) {
        const surface = { instanceId, label: `${entity.name} · ${instance.name}`, resources: currentResources(reader, granted) }
        this.surfaces.push(surface)
        this.outlets.push({ includes, automatic, slots: new Map(), instanceId, deliver: r => { surface.resources.push(r) } })
      }
    }
  }
  distribute(resources: readonly ReplyResource[]) {
    return { inlineResourceIds: routeResources(resources, this.outlets).map(r => r.id), resourceSurfaces: this.surfaces }
  }
}
