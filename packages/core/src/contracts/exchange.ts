import { z } from 'zod'
import { characterConfigSchema, moduleFieldValues, type CharacterProfile } from './character'
import { presetContentSchema, type GlobalPreset, type ModuleDescriptor } from './presets'

const version = z.literal(1)
export const nativeFileSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('chatsupi.character'), version, content: characterConfigSchema }),
  z.strictObject({ format: z.literal('chatsupi.preset'), version, content: presetContentSchema }),
])
export type NativeFile = z.infer<typeof nativeFileSchema>

export function portablePreset(preset: GlobalPreset, catalog: ModuleDescriptor[], profiles: CharacterProfile[]): NativeFile {
  const { name, description, modules, importSource } = preset
  return { format: 'chatsupi.preset', version: 1, content: { name, description, ...(importSource && { importSource }), modules: modules.map((item) => {
    const descriptor = catalog.find((entry) => entry.moduleId === item.moduleId && entry.configVersion === item.configVersion)
    const config = moduleFieldValues(descriptor, item.config, profiles)
    if (!config) throw new Error(`「${item.name}」引用的角色设定不存在，请修正后导出。`)
    return { ...item, config }
  }) } }
}
