import type { Entity, SessionSummary } from './chat'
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
  return { remaining, affected: sessions.filter(session => !remaining.has(session.modelProfileId)) }
}

export function sameIds(actual: readonly string[], confirmed: readonly string[]): boolean {
  if (actual.length !== confirmed.length) return false
  const remaining = new Set(actual)
  return confirmed.every(id => remaining.delete(id))
}
