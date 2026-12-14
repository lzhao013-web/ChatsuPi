import { instanceSchema, memberProfileSchema, sceneOptionsSchema } from './conversation'
import { z } from 'zod'
import { appearanceImageIds, entityAppearanceSchema } from './appearance'
import { characterConfigSchema, moduleFieldValues, type CharacterProfile } from './character'
import { replyDisplayModeSchema } from './configuration'
import { imageLibrarySchema } from './illustration'
import { worldBookIds, worldBookSchema, type WorldBook } from './world-books'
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
const sharedMemberSchema = z.strictObject({
  id: z.uuid(), name: z.string().trim().min(1).max(120), instances: z.array(instanceSchema),
  appearance: entityAppearanceSchema.optional(), imageLibrary: imageLibrarySchema.optional(), replyDisplayMode: replyDisplayModeSchema.optional(),
  profile: memberProfileSchema.omit({ modelProfileId: true }).optional(),
})
const sceneContentSchema = z.strictObject({
  name: z.string().trim().max(120), background: z.string(), members: z.array(sharedMemberSchema).min(1),
  options: sceneOptionsSchema.omit({ members: true, modelProfileId: true }), images: z.record(z.uuid(), z.string().min(1)),
  worldBooks: z.array(worldBookSchema).optional(),
})
type SceneContent = z.infer<typeof sceneContentSchema>
export function sceneImageIds({ members, options }: Omit<SceneContent, 'images'>) {
  const ids = new Set<string>()
  for (const owner of [options, ...members]) {
    for (const id of appearanceImageIds(owner.appearance)) ids.add(id)
    for (const asset of owner.imageLibrary ?? []) ids.add(asset.id)
  }
  for (const { profile } of members) {
    if (profile?.avatar) ids.add(profile.avatar)
    if (profile?.portrait) ids.add(profile.portrait)
  }
  return ids
}
function sceneAssemblies({ members, options }: Pick<SceneContent, 'members' | 'options'>) {
  return [{ label: '场景装配', instances: options.instances ?? [] }, ...members.flatMap(member => {
    const name = member.profile?.name ?? member.name
    return [
      { label: `「${name}」的原实体`, instances: member.instances },
      { label: `「${name}」的独立装配`, instances: member.profile?.instances ?? [] },
    ]
  })]
}
export function sceneFileInstances(content: SceneContent) {
  return sceneAssemblies(content).flatMap(owner => owner.instances)
}
export function sceneBookReferences(content: Pick<SceneContent, 'members' | 'options'>, catalog: ModuleDescriptor[]) {
  const bindings = sceneAssemblies(content).flatMap(({ label, instances }) => instances.flatMap(instance => {
    const binding = catalog.find(m => m.moduleId === instance.moduleId && m.configVersion === instance.configVersion)?.resourceBinding
    if (!binding) return []
    const ids = worldBookIds.safeParse(instance.config[binding.field])
    if (!ids.success) throw new Error(`${label}中「${instance.name}」的世界书选择无效。`)
    return [{ label, instance, field: binding.field, ids: ids.data }]
  }))
  return { bindings, ids: new Set(bindings.flatMap(binding => binding.ids)) }
}
export function sceneBookImport(content: SceneContent, catalog: ModuleDescriptor[], library: WorldBook[] = []) {
  const { bindings, ids: missing } = sceneBookReferences(content, catalog)
  for (const book of content.worldBooks ?? []) {
    if (!missing.delete(book.id)) throw new Error(`场景文件包含未引用的世界书「${book.name}」。`)
  }
  for (const book of library) missing.delete(book.id)
  const affected = bindings.filter(binding => binding.ids.some(id => missing.has(id))).map(binding => binding.label)
  return { bindings, missingIds: [...missing], affected }
}
export const sceneFileSchema = z.strictObject({ format: z.literal('chatsupi.scene'), version, content: sceneContentSchema }).superRefine(({ content }, ctx) => {
  const refs = sceneImageIds(content), images = Object.entries(content.images)
  if (images.length !== refs.size || images.some(([id]) => !refs.has(id))) ctx.addIssue({ code: 'custom', message: '图片素材与场景引用不一致。' })
  if (images.reduce((size, [, data]) => size + data.length, 0) > entityFileLimit) ctx.addIssue({ code: 'custom', message: '场景文件不能超过 128 MiB。' })
  const books = content.worldBooks ?? []
  if (new Set(books.map(book => book.id)).size !== books.length) ctx.addIssue({ code: 'custom', message: '场景文件中的世界书 ID 重复。' })
  const instances = sceneFileInstances(content)
  if (new Set(instances.map(i => i.instanceId)).size !== instances.length) ctx.addIssue({ code: 'custom', message: '场景文件中的模块实例 ID 重复。' })
  if (new Set(content.members.map(m => m.id)).size !== content.members.length) ctx.addIssue({ code: 'custom', message: '场景成员不能重复。' })
})
export type SceneFile = z.infer<typeof sceneFileSchema>
export const sceneExportRequestSchema = z.strictObject({ format: z.literal('chatsupi.scene'), sceneId: z.uuid() })
export const entityExportRequestSchema = z.strictObject({ format: z.literal('chatsupi.entity'), entityId: z.uuid() })
export const entityBatchExportSchema = z.strictObject({ format: z.literal('chatsupi.entities'), entityIds: z.array(z.uuid()).min(1).refine(ids => new Set(ids).size === ids.length) })
export type NativeExportRequest = NativeFile | z.infer<typeof sceneExportRequestSchema> | z.infer<typeof entityExportRequestSchema> | z.infer<typeof entityBatchExportSchema>

export function portableModules<T extends Omit<ModuleTemplate, 'templateId'>>(modules: T[], catalog: ModuleDescriptor[], profiles: CharacterProfile[]): T[] {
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
