import { z } from 'zod'
import { appearanceImageIds, entityAppearanceSchema } from './appearance'
import { characterConfigSchema, moduleFieldValues, type CharacterProfile } from './character'
import { replyDisplayModeSchema } from './configuration'
import { imageLibrarySchema } from './illustration'
import { presetContentSchema, type GlobalPreset, type ModuleDescriptor, type ModuleTemplate } from './presets'

const version = z.literal(1)
export const nativeFileSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('chatsupi.character'), version, content: characterConfigSchema }),
  z.strictObject({ format: z.literal('chatsupi.preset'), version, content: presetContentSchema }),
])
export type NativeFile = z.infer<typeof nativeFileSchema>

export const entityFileLimit = 128 * 1024 * 1024
export const entityFileSchema = z.strictObject({
  format: z.literal('chatsupi.entity'), version,
  content: presetContentSchema.pick({ name: true, modules: true }).extend({
    replyDisplayMode: replyDisplayModeSchema.optional(), appearance: entityAppearanceSchema.extend({ cover: z.null() }).optional(),
    imageLibrary: imageLibrarySchema.optional(), images: z.record(z.uuid(), z.string().min(1)),
  }),
}).superRefine(({ content }, ctx) => {
  const refs = new Set([...appearanceImageIds(content.appearance), ...(content.imageLibrary ?? []).map(({ id }) => id)])
  const images = Object.entries(content.images)
  if (images.length !== refs.size || images.some(([id]) => !refs.has(id))) ctx.addIssue({ code: 'custom', message: '图片素材与实体引用不一致。' })
  if (images.reduce((size, [, data]) => size + data.length, 0) > entityFileLimit) ctx.addIssue({ code: 'custom', message: '实体文件不能超过 128 MiB。' })
  if (new Set(content.modules.map(item => item.templateId)).size !== content.modules.length) ctx.addIssue({ code: 'custom', message: '文件中的模块条目 ID 重复。' })
})
export type EntityFile = z.infer<typeof entityFileSchema>
export function unpackEntityImages({ appearance, imageLibrary, images }: EntityFile['content']) {
  const ids = new Map(Object.keys(images).map(id => [id, crypto.randomUUID()]))
  const remap = (id: string | null) => id === null ? null : ids.get(id)!
  return {
    ids,
    settings: {
      ...(appearance && { appearance: { ...appearance, avatar: remap(appearance.avatar),
        ...(appearance.portrait && { portrait: remap(appearance.portrait) }), ...(appearance.background && { background: remap(appearance.background) }),
      } }),
      ...(imageLibrary && { imageLibrary: imageLibrary.map(item => ({ ...item, id: ids.get(item.id)! })) }),
    },
    images: Object.fromEntries([...ids].map(([oldId, newId]) => [newId, images[oldId]])),
  }
}
export const entityExportRequestSchema = z.strictObject({ format: z.literal('chatsupi.entity'), entityId: z.uuid() })
export const entityBatchExportSchema = z.strictObject({ format: z.literal('chatsupi.entities'), entityIds: z.array(z.uuid()).min(1).refine(ids => new Set(ids).size === ids.length) })
export type NativeExportRequest = NativeFile | z.infer<typeof entityExportRequestSchema> | z.infer<typeof entityBatchExportSchema>

export function portableModules(modules: ModuleTemplate[], catalog: ModuleDescriptor[], profiles: CharacterProfile[]): ModuleTemplate[] {
  return modules.map((item) => {
    const descriptor = catalog.find((entry) => entry.moduleId === item.moduleId && entry.configVersion === item.configVersion)
    const config = moduleFieldValues(descriptor, item.config, profiles)
    if (!config) throw new Error(`「${item.name}」引用的角色设定不存在，请修正后导出。`)
    return { ...item, config }
  })
}

export function portablePreset(preset: GlobalPreset, catalog: ModuleDescriptor[], profiles: CharacterProfile[]): NativeFile {
  const { name, description, modules, importSource } = preset
  return { format: 'chatsupi.preset', version: 1, content: { name, description, ...(importSource && { importSource }), modules: portableModules(modules, catalog, profiles) } }
}
