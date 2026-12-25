import type { ChatState, ModuleInstance } from '@chatsupi/core/chat-contracts'

type Module = Pick<ModuleInstance, 'moduleId' | 'config'>
export function drawingPresetIds(items: readonly Module[]) {
  return items.flatMap(({ moduleId, config }) => moduleId === 'illustration' && typeof config.presetId === 'string' && config.presetId ? [config.presetId] : [])
}

export function drawingPresetUsers({ entities, presets, scenes }: Pick<ChatState, 'entities' | 'presets' | 'scenes'>, id: string) {
  const owners: string[] = []
  const add = (name: string, modules?: Module[]) => {
    if (modules && drawingPresetIds(modules).includes(id)) owners.push(name)
  }
  for (const entity of entities) add(`实体「${entity.name}」`, entity.instances)
  for (const preset of presets) add(`预设「${preset.name}」`, preset.modules)
  for (const scene of scenes) {
    const title = `场景「${scene.name || scene.id}」`
    add(title, scene.options?.instances)
    for (const [memberId, member] of Object.entries(scene.options?.members ?? {})) {
      const name = member.name || entities.find(e => e.id === memberId)?.name || memberId
      add(`${title}的成员「${name}」`, member.instances)
    }
  }
  return owners
}
