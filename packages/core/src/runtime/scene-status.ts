import { isDeepStrictEqual } from 'node:util'
import type { Session } from '../contracts/chat'
import { sceneMemberFields, statusRangeIssue, type StatusField } from '../contracts/status-panel'
import type { ModuleRegistry } from '../modules/registry'
import type { SceneStatusState, StatusStore, StatusTurn } from '../storage/status-store'
import { activeInstance } from './scene-profile'

export interface SceneVersion { runId: string; turn: StatusTurn }

function sameScope(turn: StatusTurn, memberFields: string[], id: string) {
  return !turn.sceneOrigin || turn.sceneOrigin.memberFields.includes(id) === memberFields.includes(id)
}

/** 只撤出仍属于该版本的变化。预览、生成和切换版本都在副本上计算，不提前修改共享值。 */
export function sceneStart(current: SceneStatusState, fields: StatusField[], memberFields: string[], previous?: SceneVersion) {
  const values = { ...current.values }, writers = { ...current.writers }
  const protectedFields = new Set<string>()
  if (previous) {
    const { runId, turn } = previous
    for (const { id } of fields) {
      if (!Object.hasOwn(turn.origin, id)) continue
      const changed = !isDeepStrictEqual(turn.origin[id], turn.values[id])
      const source = turn.sceneOrigin?.writers[id]
      // 旧数据库没有写入标记。仅在值仍相符且没有新的写入者时按原快照还原。
      const legacy = !turn.sceneOrigin && !Object.hasOwn(writers, id)
      if (turn.sceneOrigin && turn.protectedFields.includes(id)) protectedFields.add(id)
      if (!sameScope(turn, memberFields, id) || !isDeepStrictEqual(values[id], turn.values[id]) ||
        (!legacy && writers[id] !== (changed ? runId : source))) {
        protectedFields.add(id)
      } else if (changed) {
        values[id] = turn.origin[id]
        if (source) writers[id] = source
        else delete writers[id]
      }
    }
    // 不能为了还原上限而截断别人后来写入的数值。
    const limits = fields.flatMap(field => field.kind === 'number' && field.maxFrom && Number(values[field.id]) > Number(values[field.maxFrom]) ? [field.maxFrom] : [])
    if (limits.length) for (const field of fields) {
      if (field.kind !== 'number' || !limits.includes(field.maxFrom ?? field.id)) continue
      values[field.id] = current.values[field.id]
      if (current.writers[field.id]) writers[field.id] = current.writers[field.id]
      else delete writers[field.id]
      protectedFields.add(field.id)
    }
  }
  return { values, writers, protectedFields }
}

/** 调用方在采用正文、完成结算或改选版本的事务内调用。只合并两个版本各自写过的字段。 */
export function syncSceneVersion(store: StatusStore, session: Session, registry: ModuleRegistry,
  previous: SceneVersion | undefined, next: SceneVersion | undefined, mode: 'settle' | 'select'): boolean {
  const scene = session.scene, panel = next?.turn ?? previous?.turn
  if (!scene || !panel) return true
  const { instanceId, groupId } = panel
  const instance = scene.options?.instances?.find(i => i.instanceId === instanceId)
  if (!instance) return !panel.sceneOrigin
  const binding = registry.statusPanel(instance)
  if (!binding || binding.group.id !== groupId || !activeInstance(session.context, instance)) return false
  const personal = sceneMemberFields(instance, scene.options)
  const { fields } = binding.group
  const current = store.sceneState(scene.id, instanceId, groupId, session.entityId, fields, binding.initialValues, personal)
  const { values, writers } = sceneStart(current, fields, personal, previous)
  if (next) {
    const { runId, turn } = next
    for (const { id } of fields) {
      if (!Object.hasOwn(turn.origin, id)) continue
      const changed = !isDeepStrictEqual(turn.values[id], turn.origin[id])
      const submitted = mode === 'settle' && !isDeepStrictEqual(turn.values[id], turn.base[id])
      if (!changed && !submitted) continue
      if (!sameScope(turn, personal, id) || !isDeepStrictEqual(values[id], turn.origin[id]) || writers[id] !== turn.sceneOrigin?.writers[id]) {
        // 切换版本保留后来的写入。模型新提交的整批变化则必须一起成功或一起拒绝。
        if (submitted) return false
        continue
      }
      if (changed) {
        values[id] = turn.values[id]
        writers[id] = runId
      }
    }
  }
  if (statusRangeIssue(fields, values)) return false
  return store.saveSceneValues(session, instanceId, groupId, current.values, values, writers)
}

export function switchSceneVersions(store: StatusStore, session: Session, registry: ModuleRegistry, previousId: string | undefined, nextId: string) {
  if (!session.scene?.options?.instances?.length) return
  const turns = store.selected(previousId ? [previousId, nextId] : [nextId])
  for (const instance of session.scene.options.instances) {
    if (!activeInstance(session.context, instance)) continue
    const binding = registry.statusPanel(instance)
    if (!binding) continue
    const version = (runId?: string) => {
      if (!runId) return
      const turn = turns.get(runId)?.find(t => t.instanceId === instance.instanceId && t.groupId === binding.group.id)
      return turn && { runId, turn }
    }
    if (!syncSceneVersion(store, session, registry, version(previousId), version(nextId), 'select')) {
      throw new Error(`「${instance.name}」的场景状态与所选版本冲突，请检查当前状态后再切换。`)
    }
  }
}
