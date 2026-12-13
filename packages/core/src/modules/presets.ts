import type { ModuleInstance } from '../contracts/chat'
import type { GlobalPreset, ModuleTemplate } from '../contracts/presets'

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
  remap(config)
}
export function instantiatePreset(preset: Pick<GlobalPreset, 'modules'>, images?: ReadonlyMap<string, string>): ModuleInstance[] {
  const ids = new Map(preset.modules.map(item => [item.templateId, crypto.randomUUID()]))
  return preset.modules.map(({ templateId, config, ...rest }) => ({ ...rest, instanceId: ids.get(templateId)!, config: copyConfig(config, ids, images) }))
}
export function templatesFromInstances(instances: ModuleInstance[]): ModuleTemplate[] {
  const ids = new Map(instances.map(item => [item.instanceId, crypto.randomUUID()]))
  return instances.map(({ instanceId, config, ...rest }) => ({ ...rest, templateId: ids.get(instanceId)!, config: copyConfig(config, ids) }))
}
export function cloneTemplates(modules: GlobalPreset['modules']) {
  const ids = new Map(modules.map(item => [item.templateId, crypto.randomUUID()]))
  return modules.map(({ templateId, config, ...rest }) => ({ ...rest, templateId: ids.get(templateId)!, config: copyConfig(config, ids) }))
}
export function clonePreset(preset: GlobalPreset, name: string): GlobalPreset {
  return { ...structuredClone(preset), id: crypto.randomUUID(), name, revision: 1, modules: cloneTemplates(preset.modules) }
}
