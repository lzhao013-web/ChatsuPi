import { appearanceImageIds } from '@chatsupi/core/appearance'
import type { Entity, ModuleInstance, Scene } from '@chatsupi/core/chat-contracts'
import type { CharacterProfile } from '@chatsupi/core/character'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { entityFileLimit, portableModules, sceneBookReferences, sceneFileSchema, sceneImageIds, type SceneFile, type EntityFile } from '@chatsupi/core/exchange'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { templatesFromInstances } from '@chatsupi/core/presets'
import type { ImageAssets } from './image-assets'

export function exportEntityFile(entity: Entity, modules: ModuleDescriptor[], profiles: CharacterProfile[], assets: ImageAssets): EntityFile {
  const { name, imageLibrary, replyDisplayMode } = entity
  const appearance = entity.appearance && { ...entity.appearance, cover: null }
  const images = readImages(new Set([...appearanceImageIds(appearance), ...(imageLibrary ?? []).map(item => item.id)]), assets)
  return { format: 'chatsupi.entity', version: 1, content: {
    name, modules: portableModules(templatesFromInstances(entity.instances), modules, profiles), images,
    ...(appearance && { appearance }), ...(imageLibrary && { imageLibrary }), ...(replyDisplayMode && { replyDisplayMode }),
  } }
}

function readImages(ids: Set<string>, assets: ImageAssets) {
  const images: Record<string, string> = {}
  let encodedSize = 0
  for (const id of ids) {
    assets.assertExists(id)
    const bytes = assets.read(id)
    encodedSize += 4 * Math.ceil(bytes.length / 3)
    if (encodedSize > entityFileLimit) throw new Error('图片素材超过 128 MiB，请减少图片素材后再导出。')
    images[id] = bytes.toString('base64')
  }
  return images
}

export function exportSceneFile(scene: Scene, entity: (id: string) => Entity, modules: ModuleDescriptor[], global: Pick<GlobalConfiguration, 'characterProfiles' | 'worldBooks'>, assets: ImageAssets): SceneFile {
  const portable = (instances: ModuleInstance[]) => portableModules(instances, modules, global.characterProfiles ?? [])
  const options = { ...scene.options }
  delete options.modelProfileId
  delete options.members
  if (options.instances) options.instances = portable(options.instances)
  const members = scene.memberIds.map(id => {
    const { name, instances, appearance, imageLibrary, replyDisplayMode } = entity(id)
    const override = scene.options?.members?.[id]
    const profile = override && { ...override }
    if (profile) {
      delete profile.modelProfileId
      if (profile.instances) profile.instances = portable(profile.instances)
    }
    return { id, name, instances: portable(instances), appearance, imageLibrary, replyDisplayMode, profile }
  })
  const content = { name: scene.name, background: scene.background, members, options }
  const { ids } = sceneBookReferences(content, modules)
  const worldBooks = (global.worldBooks ?? []).filter(book => ids.has(book.id))
  if (worldBooks.length !== ids.size) throw new Error('场景或成员选中的世界书已不存在，请重新选书后导出。')
  const images = readImages(sceneImageIds(content), assets)
  return sceneFileSchema.parse({ format: 'chatsupi.scene', version: 1, content: { ...content, images, ...(worldBooks.length && { worldBooks }) } })
}
