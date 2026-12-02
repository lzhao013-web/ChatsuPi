import { randomUUID } from 'node:crypto'
import type { ModuleInstance } from '../contracts/chat'
import type { GlobalPreset, ModuleTemplate } from '../contracts/presets'

/** 模板只在创建时复制，之后与实体没有配置继承关系。 */
export function instantiatePreset(preset: Pick<GlobalPreset, 'modules'>): ModuleInstance[] {
  return preset.modules.map(({ moduleId, name, configVersion, config, enabled }) => ({ instanceId: randomUUID(), moduleId, name, configVersion, enabled, config: structuredClone(config) }))
}
export function templatesFromInstances(instances: ModuleInstance[]): ModuleTemplate[] {
  return instances.map(({ moduleId, name, configVersion, config, enabled }) => ({ templateId: randomUUID(), moduleId, name, configVersion, enabled, config: structuredClone(config) }))
}
export function clonePreset(preset: GlobalPreset, name: string): GlobalPreset {
  return { ...structuredClone(preset), id: randomUUID(), name, revision: 1,
    modules: preset.modules.map((item) => ({ ...structuredClone(item), templateId: randomUUID() })) }
}
