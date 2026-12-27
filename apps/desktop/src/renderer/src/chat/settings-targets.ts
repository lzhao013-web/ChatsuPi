import { BookOpen, Boxes, Image, Layers3, PanelsTopLeft, SlidersHorizontal, UsersRound } from 'lucide-react'
import type { SettingsPage } from './global-pages'
import type { ChatState, Entity, Scene, SessionChatState } from '@chatsupi/core/chat-contracts'

export const ownerPages = [
  { id: 'basic', label: '基本信息', icon: SlidersHorizontal },
  { id: 'appearance', label: '外观', icon: Image },
  { id: 'modules', label: '模块装配', icon: Layers3 },
  { id: 'initial', label: '初始会话', icon: BookOpen },
] as const
export const scenePages = [ownerPages[0], { id: 'roster', label: '默认阵容', icon: UsersRound }, ...ownerPages.slice(1)] as const
export const sessionPages = (group: boolean) => [
  group ? { id: 'basic', label: '基本设置', icon: SlidersHorizontal } : { id: 'basic', label: '模型与人设', icon: Boxes },
  ...(group ? [{ id: 'members', label: '成员与发言', icon: UsersRound } as const] : []),
  { id: 'display', label: '对话显示', icon: PanelsTopLeft },
  { id: 'context', label: '上下文与工具', icon: Layers3 },
] as const
export type OwnerPage = typeof ownerPages[number]['id']
export type ScenePage = typeof scenePages[number]['id']
export type SessionPage = ReturnType<typeof sessionPages>[number]['id']
export type EntityTarget = { kind: 'entity'; entity: Entity; page?: OwnerPage; instanceId?: string; sourceId?: string; focus?: 'avatar' }
export type SceneTarget = { kind: 'scene-settings'; scene: Scene; page?: ScenePage; memberId?: string; instanceId?: string; sourceId?: string; focus?: 'model' | 'background' | 'avatar' }
export type SessionTarget = { kind: 'session-settings'; sessionId?: string; page?: SessionPage; focus?: 'title' | 'model' | 'persona' | 'directory' | 'situation' | 'background' | 'books' | 'macros' }

export function memberSettings(state: ChatState, scene: Scene | undefined, id: string): EntityTarget | SceneTarget | undefined {
  const entity = state.entities.find(item => item.id === id)
  if (!entity) return
  return scene?.memberIds.includes(id) ? { kind: 'scene-settings', scene, memberId: id } : { kind: 'entity', entity, page: 'basic' }
}

export function moduleOwner(source: EntityTarget | SceneTarget | undefined) {
  return source?.kind === 'scene-settings' ? source.memberId ? '成员' : '场景' : '实体'
}

export function moduleSources(state: SessionChatState, scene: Scene | undefined, memberId = state.session.entityId) {
  const sources = new Map<string, EntityTarget | SceneTarget>()
  const entity = state.entities.find(item => item.id === memberId)
  const independent = scene?.options?.members?.[memberId]?.instances
  if (scene && independent) {
    for (const { instanceId } of independent) sources.set(instanceId, { kind: 'scene-settings', scene, memberId, page: 'modules', instanceId })
  } else if (entity) {
    for (const { instanceId } of entity.instances) sources.set(instanceId, { kind: 'entity', entity, page: 'modules', instanceId })
  }
  if (scene) {
    for (const { instanceId } of scene.options?.instances ?? []) sources.set(instanceId, { kind: 'scene-settings', scene, page: 'modules', instanceId })
  }
  return sources
}

export type GlobalTarget = { kind: 'global'; initialPage?: SettingsPage; showModelConnection?: boolean; onboarding?: { practice: () => void; ready: (modelProfileId: string) => void }; initialConnectionId?: string; createDrawingPreset?: boolean }
export type NewSceneTarget = { kind: 'new-scene'; page?: ScenePage; memberId?: string; importFile?: boolean }
export type SettingsTarget = EntityTarget | SceneTarget | SessionTarget | GlobalTarget | NewSceneTarget
export function scopeKey(target: SettingsTarget) {
  if (target.kind === 'entity') return 'entity-' + target.entity.id
  if (target.kind === 'scene-settings') return 'scene-' + target.scene.id
  if (target.kind === 'session-settings' && target.sessionId) return 'session-' + target.sessionId
  return target.kind
}
