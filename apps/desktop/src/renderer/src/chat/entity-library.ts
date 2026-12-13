import type { ChatState, Scene } from '@chatsupi/core/chat-contracts'

export function sceneLabel(scene: Scene, names: Map<string, string>) {
  if (scene.name) return scene.name
  const preview = scene.memberIds.slice(0, 3).map(id => scene.options?.members?.[id]?.name ?? names.get(id) ?? '配置异常').join('、')
  return scene.memberIds.length > 3 ? `${preview}等 ${scene.memberIds.length} 人` : preview
}

export function availableMembers(state: ChatState, sceneId?: string) {
  return state.entities.filter(({ id }) => {
    const owner = state.entityLibrary[id]?.sceneId
    return !owner || owner === sceneId
  })
}

/** 只收起没有单聊的场景成员。空白实体和置顶入口仍然可见。 */
export function sidebarEntities(state: ChatState) {
  const direct = new Set<string>()
  const members = new Set(state.scenes.flatMap(s => s.memberIds))
  for (const session of state.sessions) {
    if (session.kind === 'direct') direct.add(session.entityId)
    else for (const id of session.memberIds) members.add(id)
  }
  const visible = new Set(state.pinnedEntityIds)
  for (const { id } of state.entities) {
    const item = state.entityLibrary[id]
    if (item?.sceneId || item?.sidebar === 'hide') continue
    if (item?.sidebar === 'show' || direct.has(id) || !members.has(id) || id === state.guideEntityId) visible.add(id)
  }
  return visible
}
