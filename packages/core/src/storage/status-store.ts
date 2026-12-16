import { isDeepStrictEqual } from 'node:util'
import type { Session } from '../contracts/chat'
import { sceneMemberFields, statusStateKey, statusValues } from '../contracts/status-panel'
import type Database from 'better-sqlite3'
import type { ResourceSlot } from '../contracts/entity-content'
import type { PanelResourceRef } from '../contracts/processing-resume'
import type { PanelPlacement, DeclaredPanelAction, ReplyActionKind, StatusActionRecord, StatusField, StatusTurnView, StatusValues } from '../contracts/status-panel'

export const statusTables = `CREATE TABLE status_turns (
  run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);`

export interface StatusTurn extends Omit<StatusTurnView, 'runId' | 'messageId' | 'retryable' | 'actions'> {
  instanceId: string
  groupId: string
  label?: string
  origin: StatusValues
  fields: StatusField[]
  protectedFields: string[]
  inputActions?: StatusActionRecord[]
  actionCursor?: number
  settlementActions?: StatusActionRecord[]
  nextActions?: DeclaredPanelAction[]
  optionKinds?: ReplyActionKind[]
  fixedActionLabels?: string[]
  slots?: readonly ResourceSlot[]
  candidates?: PanelResourceRef[]
  placements?: PanelPlacement[]
  material: { user: string | null; reply: string; finalReply?: string } | null
}

export class StatusStore {
  constructor(private readonly db: Database.Database) {}

  sceneValues(sceneId: string, instanceId: string, groupId: string, memberId: string, fields: StatusField[], initial?: StatusValues, memberFields: string[] = []) {
    const saved: StatusValues = {}
    const rows = this.db.prepare("SELECT owner, values_json FROM scene_status WHERE scene_id=? AND binding=? AND owner IN ('',?)").all(sceneId, statusStateKey(instanceId, groupId), memberId) as { owner: string; values_json: string }[]
    for (const row of rows) {
      const values: StatusValues = JSON.parse(row.values_json)
      for (const [id, value] of Object.entries(values)) if (memberFields.includes(id) === !!row.owner) saved[id] = value
    }
    return statusValues(fields, saved, initial)
  }

  /** 公共状态不属于任何回复版本。过期的跨会话结算不能覆盖后来写入的值。 */
  saveSceneValues(session: Session, instanceId: string, groupId: string, base: StatusValues, values: StatusValues): boolean {
    const scene = session.scene
    const panel = scene?.options?.instances?.find(i => i.instanceId === instanceId)
    if (!scene || !panel) return true
    const personal = new Set(sceneMemberFields(panel, scene.options))
    const binding = statusStateKey(instanceId, groupId)
    return this.db.transaction(() => {
      const read = this.db.prepare('SELECT values_json FROM scene_status WHERE scene_id=? AND binding=? AND owner=?').pluck()
      const changes: [string, StatusValues][] = []
      for (const owner of ['', session.entityId]) {
        const raw = read.get(scene.id, binding, owner) as string | undefined
        const saved: StatusValues = raw ? JSON.parse(raw) : {}
        let changed = false
        for (const [key, next] of Object.entries(values)) {
          if (personal.has(key) !== !!owner || isDeepStrictEqual(next, base[key])) continue
          if (Object.hasOwn(saved, key) && !isDeepStrictEqual(saved[key], base[key])) return false
          saved[key] = next
          changed = true
        }
        if (changed) changes.push([owner, saved])
      }
      for (const [owner, next] of changes) this.db.prepare(`INSERT INTO scene_status VALUES(?,?,?,?)
        ON CONFLICT(scene_id,binding,owner) DO UPDATE SET values_json=excluded.values_json`).run(scene.id, binding, owner, JSON.stringify(next))
      if (changes.length) this.db.prepare('UPDATE sessions SET version=version+1 WHERE scene_id=? AND id<>?').run(scene.id, session.id)
      return true
    })()
  }

  selected(runIds: string[]): Map<string, StatusTurn[]> {
    const rows = this.db.prepare('SELECT run_id, data_json FROM status_turns WHERE run_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(runIds)) as { run_id: string; data_json: string }[]
    const result = new Map<string, StatusTurn[]>()
    for (const { run_id, data_json } of rows) {
      const turns = result.get(run_id) ?? []
      turns.push(JSON.parse(data_json) as StatusTurn)
      result.set(run_id, turns)
    }
    return result
  }

  save(runId: string, turn: StatusTurn): void {
    // 投递结果由回复资源表保存。只有仍可结算的回合需要留存候选资源和位置。
    const record = turn.material ? turn : { ...turn, candidates: undefined, slots: undefined, placements: undefined }
    this.db.prepare('INSERT INTO status_turns (run_id, instance_id, data_json) VALUES (?, ?, ?) ON CONFLICT (run_id, instance_id) DO UPDATE SET data_json = excluded.data_json')
      .run(runId, turn.instanceId, JSON.stringify(record))
  }

  lastRequest(runId: string): number {
    return (this.db.prepare('SELECT MAX(sequence) AS sequence FROM request_snapshots WHERE run_id = ?').get(runId) as { sequence: number | null }).sequence ?? 0
  }
}
