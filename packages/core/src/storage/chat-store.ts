import type Database from 'better-sqlite3'
import type { Entity, RunOperation, RunRecord, Session, SessionSummary } from '../contracts/chat'
import type { ModelSettings } from '../contracts/model'

interface EntityRow { id: string; name: string; revision: number; instances_json: string }
interface SessionRow { id: string; entity_id: string; title: string; version: number; model_json: string; context_json: string; messages_json: string }
const decodeEntity = (row: EntityRow): Entity => ({ id: row.id, name: row.name, revision: row.revision, instances: JSON.parse(row.instances_json) })
const decodeSession = (row: SessionRow): Session => ({
  id: row.id, entityId: row.entity_id, title: row.title, version: row.version,
  model: JSON.parse(row.model_json), context: JSON.parse(row.context_json), messages: JSON.parse(row.messages_json),
})

export class ChatStore {
  constructor(readonly db: Database.Database) {}
  transaction<T>(action: () => T): T { return this.db.transaction(action)() }
  entities(): Entity[] { return (this.db.prepare('SELECT * FROM entities ORDER BY rowid').all() as EntityRow[]).map(decodeEntity) }
  entity(id: string): Entity {
    const row = this.db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as EntityRow | undefined
    if (!row) throw new Error('实体不存在')
    return decodeEntity(row)
  }
  insertEntity(entity: Entity): void {
    this.db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?)').run(entity.id, entity.name, entity.revision, JSON.stringify(entity.instances))
  }
  saveEntity(entity: Entity): void {
    const result = this.db.prepare('UPDATE entities SET name = ?, revision = revision + 1, instances_json = ? WHERE id = ? AND revision = ?')
      .run(entity.name, JSON.stringify(entity.instances), entity.id, entity.revision)
    if (result.changes !== 1) throw new Error('实体已被修改，请重新加载后编辑')
  }
  deleteEntity(id: string): void { this.db.prepare('DELETE FROM entities WHERE id = ?').run(id) }
  sessions(): SessionSummary[] {
    return this.db.prepare('SELECT id, entity_id AS entityId, title, version FROM sessions ORDER BY rowid').all() as SessionSummary[]
  }
  session(id: string): Session {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
    if (!row) throw new Error('会话不存在')
    return decodeSession(row)
  }
  insertSession(session: Session): void {
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(session.id, session.entityId, session.title, session.version,
      JSON.stringify(session.model), JSON.stringify(session.context), JSON.stringify(session.messages))
  }
  saveSession(session: Session): void {
    const result = this.db.prepare('UPDATE sessions SET title = ?, version = version + 1, model_json = ?, context_json = ?, messages_json = ? WHERE id = ? AND version = ?')
      .run(session.title, JSON.stringify(session.model), JSON.stringify(session.context), JSON.stringify(session.messages), session.id, session.version)
    if (result.changes !== 1) throw new Error('会话已被修改，请重新加载后编辑')
  }
  deleteSession(id: string): void { this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id) }
  defaults(): ModelSettings | null {
    const row = this.db.prepare('SELECT model_json FROM app_settings WHERE id = 1').get() as { model_json: string } | undefined
    return row ? JSON.parse(row.model_json) as ModelSettings : null
  }
  saveDefaults(settings: ModelSettings): void {
    this.db.prepare('INSERT INTO app_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET model_json = excluded.model_json').run(JSON.stringify(settings))
  }
  beginRun(id: string, sessionId: string, operation: RunOperation, input: unknown): void {
    this.db.prepare("INSERT INTO chat_runs (id, session_id, status, trigger, result_json, retried_run_id, input_json, created_at) VALUES (?, ?, 'running', ?, ?, ?, ?, ?)")
      .run(id, sessionId, operation.trigger, JSON.stringify(operation.result), operation.retriedRunId, JSON.stringify(input, null, 2), new Date().toISOString())
  }
  snapshot(runId: string, sequence: number, payloadJson: string): void {
    this.db.prepare('INSERT INTO request_snapshots VALUES (?, ?, ?)').run(runId, sequence, payloadJson)
  }
  finishRun(id: string, status: 'succeeded' | 'failed' | 'cancelled', text: string, error: string | null): void {
    const result = this.db.prepare("UPDATE chat_runs SET status = ?, text = ?, error = ? WHERE id = ? AND status = 'running'").run(status, text, error, id)
    if (result.changes !== 1) throw new Error('运行终态重复提交或运行不存在')
  }
  runs(sessionId: string): RunRecord[] {
    const rows = this.db.prepare('SELECT id, session_id AS sessionId, status, trigger, result_json AS resultJson, retried_run_id AS retriedRunId, text, error, input_json AS inputJson, created_at AS createdAt FROM chat_runs WHERE session_id = ? ORDER BY rowid DESC LIMIT 20')
      .all(sessionId) as (Omit<RunRecord, 'requests' | 'result'> & { resultJson: string })[]
    return rows.map(({ resultJson, ...row }) => ({ ...row, result: JSON.parse(resultJson) as RunRecord['result'], requests: this.db.prepare('SELECT sequence, payload_json AS payloadJson FROM request_snapshots WHERE run_id = ? ORDER BY sequence').all(row.id) as RunRecord['requests'] }))
  }
}
