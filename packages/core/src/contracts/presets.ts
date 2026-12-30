import { z } from 'zod'
import { entityAppearanceSchema } from './appearance'

const name = z.string().trim().min(1).max(120)
export const presetIdSchema = z.string().min(1).max(80)
export const moduleTemplateSchema = z.object({
  templateId: z.uuid(), moduleId: z.string().min(1).max(80), name,
  configVersion: z.number().int().positive(), config: z.record(z.string(), z.unknown()), enabled: z.boolean(),
}).strict()
export type ModuleTemplate = z.infer<typeof moduleTemplateSchema>
export const presetImportDestinationSchema = z.enum(['context', 'dispatch', 'tool-description', 'parameter-description', 'context-prefix', 'context-suffix', 'message-prefix', 'message-suffix'])
export type PresetImportDestination = z.infer<typeof presetImportDestinationSchema>
export const presetImportOptionsSchema = z.object({ destinations: z.record(z.string(), presetImportDestinationSchema) }).strict()
export type PresetImportOptions = z.infer<typeof presetImportOptionsSchema>
export const presetImportSourceSchema = z.object({
  filename: z.string().max(260), text: z.string().max(16 * 1024 * 1024), options: presetImportOptionsSchema,
}).strict()
export const presetContentSchema = z.object({ name, description: z.string().max(2000), modules: z.array(moduleTemplateSchema), importSource: presetImportSourceSchema.optional() }).strict()
const globalPresetSchema = presetContentSchema.extend({ id: presetIdSchema, revision: z.number().int().positive() }).strict()
export type GlobalPreset = z.infer<typeof globalPresetSchema>

export const presetImportLimit = 16 * 1024 * 1024
export interface PresetImportReview {
  notes: string[]
  rows: { identifier: string; name: string; destination: PresetImportDestination; status: 'enabled' | 'disabled' | 'preserved'; detail: string }[]
}
export interface PresetImportPreview {
  content: z.infer<typeof presetContentSchema>
  review: PresetImportReview
}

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

export type ModuleField = { key: string; label: string; visibleWhen?: { field: string; values: string[] }[] } & (
  { kind: 'text' | 'textarea'; size?: 'short' | 'long'; maxLength?: number; template: boolean | 'initial-message' | { field: string } } |
  { kind: 'textarea-list'; itemLabel: string; addLabel: string; maxItems?: number; maxLength?: number; template: boolean | 'initial-message' } |
  { kind: 'boolean'; offLabel?: string } | { kind: 'select'; fixedAfterInstall?: true; options: { value: string; label: string }[] } |
  { kind: 'image-preset'; modelField: string; catalogField: string; ratioField: string; sizeField: string; tierField: string; paramsField: string } | { kind: 'speech-preset' } | { kind: 'speech-voice'; presetField: string } | { kind: 'speech-cast'; presetField: string } | { kind: 'world-book-picker' } | { kind: 'number'; min: number } | { kind: 'message-list' } | { kind: 'memory-entries' } | { kind: 'data-table'; additionalKeys: (keyof import('./data-table').TableConfig)[]; members?: { id: string; name: string }[] } | { kind: 'regex-rules' } | { kind: 'processor'; templates: Record<'before' | 'after', { name: string; step: import('./processing').ProcessingStep }[]>; flows: { name: string; flow: import('./processing').ProcessingFlow }[] } | { kind: 'status-style' } | { kind: 'status-update' } | { kind: 'visual-design' }
)
export interface ModuleStart { name: string; config: Record<string, unknown> }
export interface ModuleEditor {
  configLibrary?: 'characterProfiles'
  starts?: ModuleStart[]
  groups?: { label: string; fields: string[]; inline?: boolean; hint?: string }[]
  description: string; category: 'content' | 'tools'; fields: ModuleField[]; hints: string[]
  variables: { name: 'char' | 'user'; source: { kind: 'config'; field: string } | { kind: 'persona-name' } }[]
}
export interface ModuleGlobalSettings {
  editor: string; label: string; description: string; saveMode: 'global' | 'independent'
}
export type ShareBinding = 'panel' | 'drawing' | 'speech' | 'voice' | 'cast' | 'processor' | 'template-switch'
export interface WorldBookBinding { kind: 'world-books'; field: string }
export interface ModuleDescriptor extends ModuleEditor {
  scenePolicy?: 'combine' | 'replace' | 'separate' | 'only'
  moduleId: string; name: string; version: string; configVersion: number; repeatable: boolean
  hasContextEntries: boolean; hasTools: boolean; memoryBook?: true; usesWorkspaceDirectory?: true; resourceBinding?: WorldBookBinding
  shareBindings?: Partial<Record<string, ShareBinding>>
  defaultConfig: Record<string, unknown>
  sceneDefaultConfig?: Record<string, unknown>
  globalSettings?: ModuleGlobalSettings
  experimental?: true
}
