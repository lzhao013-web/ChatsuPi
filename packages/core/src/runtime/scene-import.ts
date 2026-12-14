import { randomUUID } from 'node:crypto'
import type { Entity, MemberProfile, SceneOptions } from '../contracts/chat'
import { isDeepStrictEqual } from 'node:util'
import { sceneBookImport, sceneFileInstances, type SceneFile } from '../contracts/exchange'
import { sameIds } from '../contracts/configuration-impact'
import type { ModuleDescriptor } from '../contracts/presets'
import type { WorldBook } from '../contracts/world-books'
import { remapConfig } from '../modules/presets'

function restoreBooks(content: SceneFile['content'], catalog: ModuleDescriptor[], library: WorldBook[], confirmedMissingBookIds: string[]) {
  const { bindings, missingIds } = sceneBookImport(content, catalog, library)
  if (!sameIds(missingIds, confirmedMissingBookIds)) {
    throw new Error(missingIds.length ? `缺少 ${missingIds.length} 本世界书，请重新确认是否跳过。` : '世界书库已更新，请重新确认导入。')
  }
  const local = new Map(library.map(book => [book.id, book]))
  const replacements = new Map<string, string>()
  const added: WorldBook[] = []
  for (const book of content.worldBooks ?? []) {
    const existing = local.get(book.id)
    if (!existing) added.push(book)
    else if (!isDeepStrictEqual(existing, book)) {
      const id = randomUUID()
      replacements.set(book.id, id)
      added.push({ ...book, id })
    }
  }
  const skipped = new Set(missingIds)
  for (const { instance, field, ids } of bindings) {
    instance.config[field] = ids.filter(id => !skipped.has(id)).map(id => replacements.get(id) ?? id)
  }
  return added
}

export function unpackScene(file: SceneFile, catalog: ModuleDescriptor[], library: WorldBook[], confirmedMissingBookIds: string[] = []) {
  const content = structuredClone(file.content)
  const addedBooks = restoreBooks(content, catalog, library, confirmedMissingBookIds)
  const { name, background, members, images } = content
  const options: SceneOptions = content.options
  const imageIds = new Map(Object.keys(images).map(id => [id, randomUUID()]))
  const image = (id: string | null) => id === null ? null : imageIds.get(id)!
  const instances = sceneFileInstances(content)
  const ids = new Map(instances.map(i => [i.instanceId, randomUUID()]))
  for (const instance of instances) {
    instance.instanceId = ids.get(instance.instanceId)!
    remapConfig(instance.config, id => {
      const target = ids.get(id)
      if (!target) throw new Error(`「${instance.name}」引用的模块不在场景文件中。`)
      return target
    }, id => {
      const target = imageIds.get(id)
      if (!target) throw new Error(`「${instance.name}」引用的图片不在场景文件中。`)
      return target
    })
  }
  for (const { appearance, imageLibrary } of [options, ...members]) {
    for (const asset of imageLibrary ?? []) asset.id = imageIds.get(asset.id)!
    if (appearance) {
      appearance.cover = image(appearance.cover)
      if (appearance.background) appearance.background = image(appearance.background)
    }
  }
  const profiles: Record<string, MemberProfile> = {}
  const entities: Entity[] = members.map(({ profile, ...entity }) => {
    const id = randomUUID()
    if (entity.appearance) {
      entity.appearance.avatar = image(entity.appearance.avatar)
      if (entity.appearance.portrait) entity.appearance.portrait = image(entity.appearance.portrait)
    }
    if (profile) {
      if (profile.avatar) profile.avatar = image(profile.avatar)
      if (profile.portrait) profile.portrait = image(profile.portrait)
      profiles[id] = profile
    }
    return { ...entity, id, revision: 1 }
  })
  options.members = profiles
  return {
    entities, addedBooks, images: Object.fromEntries([...imageIds].map(([old, id]) => [id, images[old]])),
    scene: { name, background, memberIds: entities.map(e => e.id), options },
  }
}
