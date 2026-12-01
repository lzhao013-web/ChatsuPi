import { z } from 'zod'
import type { ModuleEditor } from './presets'

export const characterConfigSchema = z.strictObject({
  name: z.string().max(120), description: z.string(), personality: z.string(),
  background: z.string(), opening: z.string(), alternateOpenings: z.array(z.string()).max(20).optional(),
})
export const characterProfileSchema = z.strictObject({ id: z.uuid(), config: characterConfigSchema })
export type CharacterProfile = z.infer<typeof characterProfileSchema>
export type CharacterConfig = z.infer<typeof characterConfigSchema>
const reference = z.strictObject({ profileId: z.uuid() })

export function characterProfileId(descriptor: Pick<ModuleEditor, 'configLibrary'> | undefined, config: Record<string, unknown>): string | undefined {
  return descriptor?.configLibrary === 'characterProfiles' && 'profileId' in config ? reference.safeParse(config).data?.profileId : undefined
}

/** 内嵌配置直接使用。引用缺失时保留原 ID，让编辑器能显示并修复。 */
export function moduleFieldValues(descriptor: Pick<ModuleEditor, 'configLibrary'> | undefined, config: Record<string, unknown>, profiles?: CharacterProfile[]): Record<string, unknown> | undefined {
  const id = characterProfileId(descriptor, config)
  return id ? profiles?.find((item) => item.id === id)?.config : config
}
