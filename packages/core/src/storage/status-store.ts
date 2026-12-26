import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Session } from '../contracts/chat'
import { sceneMemberFields, statusStateKey, statusValues } from '../contracts/status-panel'
import type Database from 'better-sqlite3'
import type { ResourceSlot } from '../contracts/entity-content'
import type { PanelResourceRef, SettlementInput } from '../contracts/processing-resume'
import type { PanelPlacement, DeclaredPanelAction, ReplyActionKind, StatusActionRecord, StatusField, StatusTurnView, StatusValues } from '../contracts/status-panel'

export const statusTables = `CREATE TABLE status_turns (
  run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);`

export const statusTurnTable = `CREATE TABLE status_turns (
  run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(run_id, instance_id)
);`

export const sceneStatusWriters = `ALTER TABLE scene_status ADD COLUMN writers_json TEXT NOT NULL DEFAULT '{}';`

export interface SceneStatusState { values: StatusValues; writers: Record<string, string> }

export interface StatusTurn extends Omit<StatusTurnView, 'runId' | 'messageId' | 'retryable' | 'actions'> {
  instanceId: string
  groupId: string
  label?: string
  origin: StatusValues
  sceneOrigin?: SettlementInput['sceneOrigin']
  fields: StatusField[]
  protectedFields: string[]
  inputActions?: StatusActionRecord[]
  actionCursor?: number
  settlementActions?: StatusActionRecord[]
  nextActions?: DeclaredPanelAction[]
  inventory?: { instanceId: string; change: import('../contracts/dice').InventoryChange }
  optionKinds?: ReplyActionKind[]
  fixedActionLabels?: string[]
  slots?: readonly ResourceSlot[]
  candidates?: PanelResourceRef[]
  placements?: PanelPlacement[]
  material: { user: string | null; reply: string; finalReply?: string } | null
}

export class StatusStore {
  constructor(private readonly db: Database.Database) {}

  sceneState(sceneId: string, instanceId: string, groupId: string, memberId: string, fields: StatusField[], initial?: StatusValues, memberFields: string[] = []): SceneStatusState {
    const saved: StatusValues = {}, writers: Record<string, string> = {}
    const rows = this.db.prepare("SELECT owner, values_json, writers_json FROM scene_status WHERE scene_id=? AND binding=? AND owner IN ('',?)").all(sceneId, statusStateKey(instanceId, groupId), memberId) as { owner: string; values_json: string; writers_json: string }[]
    for (const row of rows) {
      const values: StatusValues = JSON.parse(row.values_json), sources: Record<string, string> = JSON.parse(row.writers_json)
      for (const [id, value] of Object.entries(values)) if (memberFields.includes(id) === !!row.owner) {
        saved[id] = value
        if (Object.hasOwn(sources, id)) writers[id] = sources[id]
      }
    }
    return { values: statusValues(fields, saved, initial), writers }
  }

  /** 手动修改和独立动作也有自己的写入标记，即使后来改回原值也不属于旧回复。 */
  saveSceneValues(session: Session, instanceId: string, groupId: string, base: StatusValues, values: StatusValues, sources?: Record<string, string>): boolean {
    const scene = session.scene
    const panel = scene?.options?.instances?.find(i => i.instanceId === instanceId)
    if (!scene || !panel) return true
    const personal = new Set(sceneMemberFields(panel, scene.options))
    const binding = statusStateKey(instanceId, groupId)
    return this.db.transaction(() => {
      const read = this.db.prepare('SELECT values_json, writers_json FROM scene_status WHERE scene_id=? AND binding=? AND owner=?')
      const changes: [string, StatusValues, Record<string, string>][] = []
      for (const owner of ['', session.entityId]) {
        const row = read.get(scene.id, binding, owner) as { values_json: string; writers_json: string } | undefined
        const saved: StatusValues = row ? JSON.parse(row.values_json) : {}
        const writers: Record<string, string> = row ? JSON.parse(row.writers_json) : {}
        let changed = false
        for (const [key, next] of Object.entries(values)) {
          if (personal.has(key) !== !!owner) continue
          if (isDeepStrictEqual(next, base[key]) && (!sources || sources[key] === writers[key])) continue
          if (Object.hasOwn(saved, key) && !isDeepStrictEqual(saved[key], base[key])) return false
          saved[key] = next
          if (!sources) writers[key] = randomUUID()
          else if (Object.hasOwn(sources, key)) writers[key] = sources[key]
          else delete writers[key]
          changed = true
        }
        if (changed) changes.push([owner, saved, writers])
      }
      for (const [owner, next, writers] of changes) this.db.prepare(`INSERT INTO scene_status (scene_id,binding,owner,values_json,writers_json) VALUES(?,?,?,?,?)
        ON CONFLICT(scene_id,binding,owner) DO UPDATE SET values_json=excluded.values_json, writers_json=excluded.writers_json`).run(scene.id, binding, owner, JSON.stringify(next), JSON.stringify(writers))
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
