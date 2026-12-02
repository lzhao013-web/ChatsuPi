import { appearanceImageIds } from '@chatsupi/core/appearance'
import type { Entity } from '@chatsupi/core/chat-contracts'
import type { CharacterProfile } from '@chatsupi/core/character'
import { entityFileLimit, portableModules, type EntityFile } from '@chatsupi/core/exchange'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { templatesFromInstances } from '@chatsupi/core/presets'
import type { ImageAssets } from './image-assets'

export function exportEntityFile(entity: Entity, modules: ModuleDescriptor[], profiles: CharacterProfile[], assets: ImageAssets): EntityFile {
  const { name, imageLibrary, replyDisplayMode } = entity
  const appearance = entity.appearance && { ...entity.appearance, cover: null }
  const images: Record<string, string> = {}
  let encodedSize = 0
  for (const id of new Set([...appearanceImageIds(appearance), ...(imageLibrary ?? []).map(item => item.id)])) {
    assets.assertExists(id)
    const bytes = assets.read(id)
    encodedSize += 4 * Math.ceil(bytes.length / 3)
    if (encodedSize > entityFileLimit) throw new Error('实体文件超过 128 MiB，请减少图片素材后再导出。')
    images[id] = bytes.toString('base64')
  }
  return { format: 'chatsupi.entity', version: 1, content: {
    name, modules: portableModules(templatesFromInstances(entity.instances), modules, profiles), images,
    ...(appearance && { appearance }), ...(imageLibrary && { imageLibrary }), ...(replyDisplayMode && { replyDisplayMode }),
  } }
}
