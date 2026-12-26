import type { Entity, EntityPlacement, SessionSummary } from './chat'
import type { GlobalConfiguration } from './configuration'

/** 预览用当前视图，实际提交用最新目录重新计算。离场成员仍可能保有私有覆盖。 */
export function moduleRemovalImpact(entity: Entity, next: Entity['instances'], sessions: SessionSummary[]) {
  const kept = new Set(next.map(instance => instance.instanceId))
  const removed = entity.instances.filter(instance => !kept.has(instance.instanceId))
  const affected = removed.length ? sessions.filter(session => session.contextOwnerIds.includes(entity.id)) : []
  return { removed, affected }
}

export function modelRemovalImpact(models: GlobalConfiguration['models'], sessions: SessionSummary[]) {
  const remaining = new Set(models.map(model => model.id))
  return { remaining, affected: sessions.filter(session => session.modelProfileId && !remaining.has(session.modelProfileId)) }
}

/** 移出默认名册不会解除专属归属。转为专属前的单聊和其他场景会话不在删除范围内。 */
export function sceneDeletionImpact(sceneId: string, library: Record<string, EntityPlacement>, sessions: SessionSummary[]) {
  const exclusiveIds = Object.keys(library).filter(id => library[id].sceneId === sceneId)
  const owned = new Set(exclusiveIds)
  const outside = sessions.find(s => s.sceneId !== sceneId && s.memberIds.some(id => owned.has(id)))
  const conflict = outside && `专属实体仍关联${outside.kind === 'direct' ? '历史单聊' : '其他场景的会话'}「${outside.title}」。请勾选「保留并转为通用实体」，或先处理关联会话。`
  return { sessions: sessions.filter(s => s.sceneId === sceneId), exclusiveIds, conflict }
}

export function sameIds(actual: readonly string[], confirmed: readonly string[]): boolean {
  if (actual.length !== confirmed.length) return false
  const remaining = new Set(actual)
  return confirmed.every(id => remaining.delete(id))
}
