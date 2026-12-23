import { configuredSteps, flowNodes, processingFlowSchema, type ProcessingFlow } from '../contracts/processing'
import type { ModuleInstance } from '../contracts/chat'
import type { GlobalPreset, ModuleTemplate } from '../contracts/presets'

export function assemblyIds(items: (ModuleInstance | ModuleTemplate)[]) {
  const ids = new Map<string, string>()
  for (const item of items) {
    ids.set('templateId' in item ? item.templateId : item.instanceId, crypto.randomUUID())
    for (const n of configuredSteps(item.config)) ids.set(n.id, crypto.randomUUID())
  }
  return ids
}

export function copyFlow(flow: ProcessingFlow) {
  const ids = new Map(flowNodes(flow).map(n => [n.id, crypto.randomUUID()]))
  return copyConfig({ flow }, ids).flow as ProcessingFlow
}

/** 装配副本换用新 ID。配置中形如 { $instance: UUID } 的显式引用随目标复制，普通字符串不变。 */
function copyConfig(config: Record<string, unknown>, ids: Map<string, string>, images?: ReadonlyMap<string, string>) {
  const copy = structuredClone(config)
  remapConfig(copy, id => ids.get(id) ?? id, id => images?.get(id) ?? id)
  return copy
}

export function remapConfig(config: Record<string, unknown>, instance: (id: string) => string, image: (id: string) => string) {
  function remap(value: unknown): void {
    if (!value || typeof value !== 'object') return
    if ('$instance' in value && typeof value.$instance === 'string' && Object.keys(value).length === 1) {
      value.$instance = instance(value.$instance)
    } else if ('$image' in value && typeof value.$image === 'string' && Object.keys(value).length === 1) {
      value.$image = image(value.$image)
    } else Object.values(value).forEach(remap)
  }
  const flow = config.flow ? processingFlowSchema.safeParse(config.flow).data : undefined
  if (flow) {
    config.flow = flow
    for (const n of [...flow.before, ...flow.after]) n.id = instance(n.id)
  }
  remap(config)
}
export function instantiatePreset(preset: Pick<GlobalPreset, 'modules'>, images?: ReadonlyMap<string, string>, ids = assemblyIds(preset.modules)): ModuleInstance[] {
  return preset.modules.map(({ templateId, config, ...rest }) => ({ ...rest, instanceId: ids.get(templateId)!, config: copyConfig(config, ids, images) }))
}
export function templatesFromInstances(instances: ModuleInstance[], ids = assemblyIds(instances)): ModuleTemplate[] {
  return instances.map(({ instanceId, config, ...rest }) => ({ ...rest, templateId: ids.get(instanceId)!, config: copyConfig(config, ids) }))
}
export function cloneTemplates(modules: GlobalPreset['modules']) {
  const ids = assemblyIds(modules)
  return modules.map(({ templateId, config, ...rest }) => ({ ...rest, templateId: ids.get(templateId)!, config: copyConfig(config, ids) }))
}
export function clonePreset(preset: GlobalPreset, name: string): GlobalPreset {
  return { ...structuredClone(preset), id: crypto.randomUUID(), name, revision: 1, modules: cloneTemplates(preset.modules) }
}
