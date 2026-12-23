import { instanceSchema, memberProfileSchema, sceneOptionsSchema } from './conversation'
import { z } from 'zod'
import { mergeProcessing, migrateParticipation, type FlowMigration } from './processing-migration'
import { appearanceImageIds, entityAppearanceSchema } from './appearance'
import { characterConfigSchema, moduleFieldValues, type CharacterProfile } from './character'
import { replyDisplayModeSchema } from './configuration'
import { imageLibrarySchema, imagePresetSchema } from './illustration'
import { randomSourcesSchema } from './random-sources'
import { worldBookSchema } from './world-books'
import { statusPanelLibrarySchema } from './status-panel'
import { speechReferenceLimit, speechPresetSchema, voicePresetSchema } from './speech'
import { presetContentSchema, type GlobalPreset, type ModuleDescriptor, type ModuleTemplate } from './presets'
import { sceneFileInstances } from './share-resources'
import { checkInitialSessions, initialImageIds, initialSessionSchema } from './initial-sessions'
export { initialImageIds, remapInitialSessions, type InitialSession } from './initial-sessions'
export { portableImagePreset, sceneFileInstances, shareImport, shareReferences, shareSummary, shareRandomSources } from './share-resources'

const version = z.literal(1)
export const nativeFileSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('chatsupi.character'), version, content: characterConfigSchema }),
  z.strictObject({ format: z.literal('chatsupi.preset'), version, content: presetContentSchema.overwrite(content => ({ ...content, modules: mergeProcessing(content.modules) })) }),
])
export type NativeFile = z.infer<typeof nativeFileSchema>

export const entityFileLimit = 128 * 1024 * 1024
const resources = z.strictObject({
  initialSessions: z.array(initialSessionSchema).optional(),
  randomSources: randomSourcesSchema.optional(),
  worldBooks: z.array(worldBookSchema).optional(), statusPanels: statusPanelLibrarySchema.optional(),
  imagePresets: z.array(imagePresetSchema.refine(preset => !preset.draftModelProfileId, '绘图预设不能指定本机描述模型。')).optional(),
  speechPresets: z.array(speechPresetSchema).optional(),
  voiceLibrary: z.array(voicePresetSchema).optional(),
  recordings: z.record(z.uuid(), z.string().min(1).max(4 * Math.ceil(speechReferenceLimit / 3))).optional(),
})
export type ShareResources = z.infer<typeof resources>
function checkAssets(content: ShareResources & { images: Record<string, string> }, refs: Set<string>, ctx: z.RefinementCtx) {
  for (const items of [content.worldBooks, content.imagePresets, content.speechPresets, content.voiceLibrary]) {
    if (items && new Set(items.map(item => item.id)).size !== items.length) ctx.addIssue({ code: 'custom', message: '文件中的资源 ID 重复。' })
  }
  for (const id of initialImageIds(content)) refs.add(id)
  const recordings = new Set(content.voiceLibrary?.flatMap(v => v.reference ? [v.reference.id] : []))
  let size = 0
  for (const [ids, data, name] of [[refs, content.images, '图片'], [recordings, content.recordings ?? {}, '参考录音']] as const) {
    const entries = Object.entries(data)
    if (entries.length !== ids.size || entries.some(([id]) => !ids.has(id))) ctx.addIssue({ code: 'custom', message: `${name}素材与文件引用不一致。` })
    for (const [, encoded] of entries) size += encoded.length
  }
  if (size > entityFileLimit) ctx.addIssue({ code: 'custom', message: '分享文件不能超过 128 MiB。' })
}
export const entityFileSchema = z.strictObject({
  format: z.literal('chatsupi.entity'), version,
  content: presetContentSchema.pick({ name: true, modules: true }).extend({
    ...resources.shape, replyDisplayMode: replyDisplayModeSchema.optional(), appearance: entityAppearanceSchema.extend({ cover: z.null() }).optional(),
    imageLibrary: imageLibrarySchema.optional(), images: z.record(z.uuid(), z.string().min(1)),
  }),
}).superRefine(({ content }, ctx) => {
  checkAssets(content, new Set([...appearanceImageIds(content.appearance), ...(content.imageLibrary ?? []).map(({ id }) => id)]), ctx)
  try { checkInitialSessions(content.initialSessions ?? [], new Map([[undefined, new Set(content.modules.map(m => m.templateId))]]), false) }
  catch (error) { ctx.addIssue({ code: 'custom', message: String(error) }) }
  if (new Set(content.modules.map(item => item.templateId)).size !== content.modules.length) ctx.addIssue({ code: 'custom', message: '文件中的模块条目 ID 重复。' })
}).overwrite(file => {
  const migrations: FlowMigration[] = []
  file.content.modules = mergeProcessing(file.content.modules, migrations)
  for (const session of file.content.initialSessions ?? []) for (const member of session.members) migrateParticipation(member, migrations)
  return file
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
  ...resources.shape, name: z.string().trim().max(120), background: z.string(), members: z.array(sharedMemberSchema).min(1),
  options: sceneOptionsSchema.omit({ members: true, modelProfileId: true }), images: z.record(z.uuid(), z.string().min(1)),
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
    if (profile?.background) ids.add(profile.background)
    for (const asset of profile?.imageLibrary ?? []) ids.add(asset.id)
  }
  return ids
}
export const sceneFileSchema = z.strictObject({ format: z.literal('chatsupi.scene'), version, content: sceneContentSchema }).superRefine(({ content }, ctx) => {
  checkAssets(content, sceneImageIds(content), ctx)
  const allowed = new Map(content.members.map(m => [m.id, new Set([...content.options.instances ?? [], ...m.instances, ...m.profile?.instances ?? []].map(i => i.instanceId))]))
  try { checkInitialSessions(content.initialSessions ?? [], allowed, true) }
  catch (error) { ctx.addIssue({ code: 'custom', message: String(error) }) }
  const instances = sceneFileInstances(content)
  if (new Set(instances.map(i => i.instanceId)).size !== instances.length) ctx.addIssue({ code: 'custom', message: '场景文件中的模块实例 ID 重复。' })
  if (new Set(content.members.map(m => m.id)).size !== content.members.length) ctx.addIssue({ code: 'custom', message: '场景成员不能重复。' })
}).overwrite(file => {
  const migrations: FlowMigration[] = []
  for (const member of file.content.members) {
    member.instances = mergeProcessing(member.instances, migrations)
    if (member.profile?.instances) member.profile.instances = mergeProcessing(member.profile.instances, migrations)
  }
  for (const session of file.content.initialSessions ?? []) for (const member of session.members) migrateParticipation(member, migrations)
  return file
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
