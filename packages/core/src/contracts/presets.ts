import { z } from 'zod'
import { entityAppearanceSchema } from './appearance'

const name = z.string().trim().min(1).max(120)
export const presetIdSchema = z.string().min(1).max(80)
export const moduleTemplateSchema = z.object({
  templateId: z.uuid(), moduleId: z.string().min(1).max(80), name,
  configVersion: z.number().int().positive(), config: z.record(z.string(), z.unknown()), enabled: z.boolean(),
}).strict()
export type ModuleTemplate = z.infer<typeof moduleTemplateSchema>
export const presetContentSchema = z.object({ name, description: z.string().max(2000), modules: z.array(moduleTemplateSchema) }).strict()
const globalPresetSchema = presetContentSchema.extend({ id: presetIdSchema, revision: z.number().int().positive() }).strict()
export type GlobalPreset = z.infer<typeof globalPresetSchema>

// 旧预设文件仍可读取，外观字段不进入应用状态或后续写入。
const storedPresetSchema = globalPresetSchema.extend({ appearance: entityAppearanceSchema.optional() }).transform((preset): GlobalPreset => {
  delete preset.appearance
  return preset
})
export const presetLibrarySchema = z.object({ schemaVersion: z.literal(1), revision: z.number().int().positive(), presets: z.array(storedPresetSchema) }).strict().superRefine((value, ctx) => {
  if (new Set(value.presets.map((item) => item.id)).size !== value.presets.length) ctx.addIssue({ code: 'custom', message: '预设 ID 重复' })
  for (const preset of value.presets) if (new Set(preset.modules.map((item) => item.templateId)).size !== preset.modules.length) ctx.addIssue({ code: 'custom', message: `预设 ${preset.name} 的模板条目 ID 重复` })
})
export type PresetLibrary = z.infer<typeof presetLibrarySchema>

export type ModuleField = { key: string; label: string } & (
  { kind: 'text' | 'textarea'; maxLength?: number; template: boolean | 'initial-message' } |
  { kind: 'textarea-list'; itemLabel: string; addLabel: string; maxItems?: number; maxLength?: number; template: boolean | 'initial-message' } |
  { kind: 'boolean' } | { kind: 'select'; options: { value: string; label: string }[] } |
  { kind: 'world-book-picker' } | { kind: 'number'; min: number } | { kind: 'message-list' } | { kind: 'regex-rules' }
)
export interface ModuleEditor {
  description: string; category: 'content' | 'tools'; fields: ModuleField[]; hints: string[]
  variables: { name: 'char' | 'user'; source: { kind: 'config'; field: string } | { kind: 'persona-name' } }[]
}
export interface ModuleGlobalSettings {
  editor: string; label: string; description: string; saveMode: 'global' | 'independent'
}
export interface ModuleDescriptor extends ModuleEditor {
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean; toolModule: boolean
  defaultConfig: Record<string, unknown>
  globalSettings?: ModuleGlobalSettings
}
