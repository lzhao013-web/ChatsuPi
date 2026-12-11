import { randomUUID } from 'node:crypto'
import { ReplyResourceStore } from './reply-resources'
import type { ReplyResource, ResourcePlacement, ResourcePublication } from '../contracts/entity-content'
import type Database from 'better-sqlite3'
import type { ContextToolGroup, ToolCallRecord, ToolGrant, ToolGroup, RunStep } from '../contracts/tools'
const decode = <T>(rows: { json: string }[]): T[] => rows.map((row) => JSON.parse(row.json) as T)
export class ToolStore {
  constructor(private readonly db: Database.Database) {}
  calls(sessionId: string): ToolCallRecord[] {
    return decode(this.db.prepare('SELECT t.json FROM tool_calls t JOIN chat_runs r ON r.id = t.run_id WHERE r.session_id = ? ORDER BY t.rowid').all(sessionId) as { json: string }[])
  }
  publish(runId: string, instanceId: string, items: ResourcePublication[]) {
    const { sessionId, entityId, messageId } = this.db.prepare('SELECT session_id AS sessionId,speaker_id AS entityId,reply_id AS messageId FROM chat_runs WHERE id=?').get(runId) as { sessionId: string; entityId: string; messageId: string }
    const store = new ReplyResourceStore(this.db)
    return this.db.transaction(() => items.map(({ label, content, detail, slot, audioWav }): ReplyResource => {
      const resource = { id: randomUUID(), label, content, owner: { entityId, instanceId }, messageId, versionKey: runId,
        ...(slot === undefined ? {} : { placement: { instanceId, slot } }) }
      store.publish(sessionId, resource, detail, audioWav)
      return resource
    }))()
  }
  placeResource(sessionId: string, id: string, placement: ResourcePlacement): void {
    new ReplyResourceStore(this.db).place(sessionId, id, placement)
  }
  saveCall(call: ToolCallRecord): void {
    this.db.prepare('INSERT INTO tool_calls VALUES (?, ?, ?) ON CONFLICT(run_id, call_id) DO UPDATE SET json = excluded.json').run(call.runId, call.callId, JSON.stringify(call))
  }
  steps(sessionId: string): RunStep[] {
    return decode(this.db.prepare('SELECT s.json FROM run_steps s JOIN chat_runs r ON r.id=s.run_id WHERE r.session_id=? ORDER BY r.rowid, s.sequence').all(sessionId) as { json: string }[])
  }
  saveStep(step: RunStep): void {
    this.db.prepare('INSERT INTO run_steps VALUES (?, ?, ?) ON CONFLICT(run_id, sequence) DO UPDATE SET json = excluded.json').run(step.runId, step.sequence, JSON.stringify(step))
  }
  groups(sessionId: string): ToolGroup[] {
    return decode(this.db.prepare('SELECT json FROM tool_groups WHERE session_id = ? ORDER BY rowid').all(sessionId) as { json: string }[])
  }
  contextGroups(sessionId: string, speakerId?:string): ContextToolGroup[] {
    const rows = this.db.prepare(`SELECT t.json, r.reply_id AS replyId FROM tool_groups t
      LEFT JOIN chat_runs r ON r.id = json_extract(t.json, '$.runId') AND r.session_id = t.session_id
      WHERE t.session_id = ? ${speakerId ? 'AND r.speaker_id = ?' : ''} ORDER BY t.rowid`).all(sessionId,...speakerId ? [speakerId] : []) as { json: string; replyId: string | null }[]
    return rows.map(({ json, replyId }) => ({ ...JSON.parse(json) as ToolGroup, replyId }))
  }
  saveGroup(sessionId: string, group: ToolGroup): void {
    this.db.prepare('INSERT INTO tool_groups VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(group.id, sessionId, JSON.stringify(group))
  }
  excludeForMessage(sessionId: string, messageId: string): void {
    this.db.prepare(`UPDATE tool_groups SET json = json_set(json, '$.enabled', json('false'))
      WHERE session_id = ? AND (json_extract(json, '$.beforeMessageId') = ? OR json_extract(json, '$.runId') IN (
        SELECT id FROM chat_runs WHERE session_id = ? AND reply_id = ?
      ))`).run(sessionId, messageId, sessionId, messageId)
  }
  deleteGroup(sessionId: string, groupId: string): void {
    const result = this.db.prepare('DELETE FROM tool_groups WHERE session_id = ? AND id = ?').run(sessionId, groupId)
    if (result.changes !== 1) throw new Error('工具历史不属于此会话或已删除')
  }
  grants(sessionId: string): ToolGrant[] {
    return this.db.prepare('SELECT key, scope, instance_id AS instanceId FROM tool_grants WHERE session_id = ?').all(sessionId) as ToolGrant[]
  }
  grant(sessionId: string, ...grants: ToolGrant[]): void {
    const rows = grants.map(() => '(?, ?, ?, ?)').join(', ')
    this.db.prepare(`INSERT OR IGNORE INTO tool_grants VALUES ${rows}`).run(...grants.flatMap(({ key, scope, instanceId }) => [sessionId, key, scope, instanceId]))
  }
  entityGrants(entityId: string): ToolGrant[] {
    const rows = this.db.prepare('SELECT key, scope, instance_id AS instanceId FROM entity_tool_grants WHERE entity_id = ?').all(entityId) as ToolGrant[]
    return rows.map(grant => ({ ...grant, entityWide: true }))
  }
  hasEntityGrant(runId: string, key: string, scope: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM entity_tool_grants AS g JOIN chat_runs AS r ON r.speaker_id = g.entity_id
      WHERE r.id = ? AND g.key = ? AND g.scope = ?`).get(runId, key, scope)
  }
  saveEntityGrant(runId: string, { key, scope, instanceId }: ToolGrant): void {
    this.db.prepare(`INSERT OR IGNORE INTO entity_tool_grants (entity_id, key, scope, instance_id)
      SELECT speaker_id, ?, ?, ? FROM chat_runs WHERE id = ?`).run(key, scope, instanceId, runId)
  }
  revokeEntityGrant(entityId: string, key: string, scope: string): void {
    this.db.prepare('DELETE FROM entity_tool_grants WHERE entity_id = ? AND key = ? AND scope = ?').run(entityId, key, scope)
  }
  revokeEntityInstanceGrants(entityId: string, instanceId: string): void {
    this.db.prepare('DELETE FROM entity_tool_grants WHERE entity_id = ? AND instance_id = ?').run(entityId, instanceId)
  }
  revokeGrant(sessionId: string, key: string, scope: string): void {
    this.db.prepare('DELETE FROM tool_grants WHERE session_id = ? AND key = ? AND scope = ?').run(sessionId, key, scope)
  }
  revoke(sessionId: string, instanceId?: string): void {
    if (instanceId) this.db.prepare('DELETE FROM tool_grants WHERE session_id = ? AND instance_id = ?').run(sessionId, instanceId)
    else this.db.prepare('DELETE FROM tool_grants WHERE session_id = ?').run(sessionId)
  }
}
