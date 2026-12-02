import type Database from 'better-sqlite3'
import type { Entity, UnavailableEntity, RequestSnapshot, RequestSource, RunOperation, RunRecord, RunSummary, RunPage, Session, SessionSummary } from '../contracts/chat'
import { normalizeSessionSettings, type SessionSettings } from '../contracts/configuration'
import type { SessionThinkingLevel } from '../contracts/model'
import type { ConfigFiles } from './config-files'

function decodeSettings(json: string): SessionSettings {
  const { thinkingLevel, ...settings } = JSON.parse(json) as SessionSettings & { thinkingLevel?: SessionThinkingLevel }
  if (thinkingLevel !== undefined) settings.thinkingLevels = { [settings.modelProfileId]: thinkingLevel, ...settings.thinkingLevels }
  return normalizeSessionSettings(settings)
}

interface SessionRow { id: string; entity_id: string; title: string; version: number; settings_json: string; context_json: string; messages_json: string }
const decodeSession = (row: SessionRow): Session => ({
  id: row.id, entityId: row.entity_id, title: row.title, version: row.version,
  settings: decodeSettings(row.settings_json), context: JSON.parse(row.context_json), messages: JSON.parse(row.messages_json),
})

const summaryColumns = `id, session_id AS sessionId, status, trigger, result_json AS resultJson, retried_run_id AS retriedRunId,
  text, error, created_at AS createdAt, reply_id AS replyId, output_message_id AS outputMessageId, after_message_id AS afterMessageId`
const runSummaries = `SELECT ${summaryColumns} FROM chat_runs WHERE session_id = ?`
type SummaryRow = Omit<RunSummary, 'result'> & { resultJson: string }
function decodeSummary({ resultJson, ...row }: SummaryRow): RunSummary { return { ...row, result: JSON.parse(resultJson) } }

export class ChatStore {
  constructor(readonly db: Database.Database, readonly configs: ConfigFiles) {}
  transaction<T>(action: () => T): T {
    const outer = !this.db.inTransaction
    if (outer) this.configs.flush()
    const result = this.db.transaction(action)()
    if (outer) this.configs.flush()
    return result
  }
  private entityIds() { return this.db.prepare('SELECT id FROM entity_refs ORDER BY pinned_at IS NULL, pinned_at DESC, rowid').all() as { id: string }[] }
  entities(): Entity[] { return this.entityIds().map(({ id }) => this.configs.entity(id)) }
  entityCatalog() {
    const entities: Entity[] = [], unavailableEntities: (UnavailableEntity & { index: number })[] = []
    for (const [index, { id }] of this.entityIds().entries()) {
      const item = this.configs.readEntity(id)
      if ('issue' in item) unavailableEntities.push({ ...item, index })
      else entities.push(item)
    }
    return { entities, unavailableEntities }
  }
  pinnedEntityIds(): string[] { return (this.db.prepare('SELECT id FROM entity_refs WHERE pinned_at IS NOT NULL ORDER BY pinned_at DESC, rowid').all() as { id: string }[]).map(({ id }) => id) }
  entity(id: string): Entity { return this.configs.entity(id) }
  insertEntity(entity: Entity): void {
    this.transaction(() => { this.db.prepare('INSERT INTO entity_refs (id) VALUES (?)').run(entity.id); this.configs.saveEntity(entity) })
  }
  pinEntity(id: string, pinned: boolean): void {
    this.transaction(() => {
      this.entity(id)
      const row = this.db.prepare('SELECT pinned_at FROM entity_refs WHERE id = ?').get(id) as { pinned_at: number | null } | undefined
      if (!row) throw new Error('实体不存在')
      if (pinned) {
        if (row.pinned_at !== null) return
        const max = (this.db.prepare('SELECT MAX(pinned_at) AS value FROM entity_refs').get() as { value: number | null }).value
        const next = Math.max(Date.now(), (max ?? 0) + 1)
        this.db.prepare('UPDATE entity_refs SET pinned_at = ? WHERE id = ?').run(next, id)
      } else {
        if (row.pinned_at === null) return
        this.db.prepare('UPDATE entity_refs SET pinned_at = NULL WHERE id = ?').run(id)
      }
    })
  }
  saveEntity(entity: Entity): void {
    if (this.entity(entity.id).revision !== entity.revision) throw new Error('实体已被修改，请重新加载后编辑')
    this.configs.saveEntity({ ...entity, revision: entity.revision + 1 })
  }
  deleteEntity(id: string): void { this.transaction(() => { this.db.prepare('DELETE FROM entity_refs WHERE id = ?').run(id); this.configs.deleteEntity(id) }) }
  sessions(): SessionSummary[] {
    return this.db.prepare("SELECT id, entity_id AS entityId, title, version, json_extract(settings_json, '$.modelProfileId') AS modelProfileId FROM sessions ORDER BY rowid").all() as SessionSummary[]
  }
  session(id: string): Session {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
    if (!row) throw new Error('会话不存在')
    return decodeSession(row)
  }
  nextSessionTitle(entityId: string): string {
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE entity_id = ?').get(entityId) as { count: number }
    return `对话 ${count + 1}`
  }
  insertSession(session: Session, needsTitle: boolean): void {
    this.db.prepare('INSERT INTO sessions (id, entity_id, title, version, settings_json, context_json, messages_json, needs_title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(session.id, session.entityId, session.title, session.version, JSON.stringify(session.settings), JSON.stringify(session.context), JSON.stringify(session.messages), Number(needsTitle))
  }
  claimAutomaticTitle(id: string): boolean {
    return this.db.prepare('UPDATE sessions SET needs_title = 0 WHERE id = ? AND needs_title = 1').run(id).changes === 1
  }
  renameSession(id: string, title: string): void {
    const result = this.db.prepare('UPDATE sessions SET title = ?, needs_title = 0 WHERE id = ?').run(title, id)
    if (result.changes !== 1) throw new Error('会话不存在')
  }
  saveSession(session: Session): void {
    const result = this.db.prepare('UPDATE sessions SET version = version + 1, settings_json = ?, context_json = ?, messages_json = ? WHERE id = ? AND version = ?')
      .run(JSON.stringify(session.settings), JSON.stringify(session.context), JSON.stringify(session.messages), session.id, session.version)
    if (result.changes !== 1) throw new Error('会话已被修改，请重新加载后编辑')
  }
  deleteSession(id: string): void { this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id) }
  beginRun(id: string, sessionId: string, operation: RunOperation, input: unknown, replyId: string, afterMessageId: string | null): void {
    this.db.prepare("INSERT INTO chat_runs (id, session_id, status, trigger, result_json, retried_run_id, input_json, created_at, reply_id, after_message_id) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)")
      .run(id, sessionId, operation.trigger, JSON.stringify(operation.result), operation.retriedRunId, JSON.stringify(input, null, 2), new Date().toISOString(), replyId, afterMessageId)
  }
  snapshot(runId: string, sequence: number, payloadJson: string, sources: RequestSource[]): void {
    this.db.prepare('INSERT INTO request_snapshots (run_id, sequence, payload_json, sources_json) VALUES (?, ?, ?, ?)').run(runId, sequence, payloadJson, JSON.stringify(sources))
  }
  finishRun(id: string, status: 'succeeded' | 'failed' | 'cancelled', text: string, error: string | null, outputMessageId: string | null): void {
    const result = this.db.prepare("UPDATE chat_runs SET status = ?, text = ?, error = ?, output_message_id = ? WHERE id = ? AND status = 'running'").run(status, text, error, outputMessageId, id)
    if (result.changes !== 1) throw new Error('运行终态重复提交或运行不存在')
  }
  executions(sessionId: string): RunSummary[] {
    const rows = this.db.prepare(`${runSummaries} ORDER BY rowid`)
      .all(sessionId) as SummaryRow[]
    return rows.map(decodeSummary)
  }
  latestRun(sessionId: string): RunSummary | undefined {
    const row = this.db.prepare(`${runSummaries} ORDER BY rowid DESC LIMIT 1`).get(sessionId) as SummaryRow | undefined
    return row && decodeSummary(row)
  }
  history(sessionId: string, before: string | null): RunPage {
    const cursor = before === null ? null : this.db.prepare('SELECT rowid AS position FROM chat_runs WHERE id = ? AND session_id = ?').get(before, sessionId) as { position: number } | undefined
    if (before !== null && !cursor) throw new Error('历史游标不属于此会话或对应运行已删除')
    const position = cursor?.position ?? null
    const rows = this.db.prepare(`SELECT ${summaryColumns}, input_json AS inputJson FROM chat_runs WHERE session_id = ? AND (? IS NULL OR rowid < ?) ORDER BY rowid DESC LIMIT 21`)
      .all(sessionId, position, position) as (Omit<RunRecord, 'requests' | 'result'> & { resultJson: string })[]
    const page = rows.slice(0, 20)
    const snapshots = this.db.prepare('SELECT sequence, payload_json AS payloadJson, sources_json AS sourcesJson FROM request_snapshots WHERE run_id = ? ORDER BY sequence')
    return { runs: page.map(({ resultJson, ...row }) => {
      const records = snapshots.all(row.id) as (Pick<RequestSnapshot, 'sequence' | 'payloadJson'> & { sourcesJson: string | null })[]
      return { ...row, result: JSON.parse(resultJson) as RunRecord['result'], requests: records.map(({ sourcesJson, ...record }) => ({ ...record, sources: sourcesJson === null ? null : JSON.parse(sourcesJson) as RequestSource[] })) }
    }), next: rows.length > page.length ? page.at(-1)!.id : null }
  }
}
