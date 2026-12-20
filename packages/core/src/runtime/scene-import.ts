import { randomUUID } from 'node:crypto'
import type { Entity, MemberProfile, SceneOptions } from '../contracts/chat'
import { remapInitialSessions, sceneFileInstances, type SceneFile } from '../contracts/exchange'
import { remapConfig } from '../modules/presets'

export function unpackScene(content: SceneFile['content']) {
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
      if (profile.background) profile.background = image(profile.background)
      for (const asset of profile.imageLibrary ?? []) asset.id = imageIds.get(asset.id)!
      profiles[id] = profile
    }
    return { ...entity, id, revision: 1 }
  })
  options.members = profiles
  return {
    initialSessions: remapInitialSessions(content.initialSessions ?? [], ids, imageIds, new Map(members.map((m, index) => [m.id, entities[index].id]))),
    entities, images: Object.fromEntries([...imageIds].map(([old, id]) => [id, images[old]])),
    scene: { name, background, memberIds: entities.map(e => e.id), options },
  }
}
