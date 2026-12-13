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
  resource(sessionId: string, id: string): ReplyResource | undefined {
    const row = this.db.prepare('SELECT resource_json FROM reply_resources WHERE session_id=? AND id=?').get(sessionId, id) as { resource_json: string } | undefined
    return row && JSON.parse(row.resource_json) as ReplyResource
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
  setGroupParticipation(sessionId: string, ids: string[], enabled: boolean): void {
    this.db.prepare(`UPDATE tool_groups SET json = json_set(json, '$.enabled', json(?))
      WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(enabled), sessionId, JSON.stringify(ids))
  }
  excludeForRuns(sessionId: string, runIds: string[]): void {
    this.db.prepare(`UPDATE tool_groups SET json = json_set(json, '$.enabled', json('false'))
      WHERE session_id = ? AND json_extract(json, '$.enabled') = 1
        AND json_extract(json, '$.runId') IN (SELECT value FROM json_each(?))`).run(sessionId, JSON.stringify(runIds))
  }
  excludeForMessages(sessionId: string, messageIds: string[]): void {
    this.db.prepare(`WITH removed AS (SELECT value FROM json_each(?))
      UPDATE tool_groups SET json = json_set(json, '$.enabled', json('false'))
      WHERE session_id = ? AND (json_extract(json, '$.beforeMessageId') IN removed OR json_extract(json, '$.runId') IN (
        SELECT id FROM chat_runs WHERE session_id = ? AND reply_id IN removed
      ))`).run(JSON.stringify(messageIds), sessionId, sessionId)
  }
  deleteGroup(sessionId: string, groupId: string): void {
    const result = this.db.prepare('DELETE FROM tool_groups WHERE session_id = ? AND id = ?').run(sessionId, groupId)
    if (result.changes !== 1) throw new Error('工具历史不属于此会话或已删除')
  }
  grants(sessionId: string, directEntityId?: string): ToolGrant[] {
    return decode(this.db.prepare('SELECT json FROM tool_grants WHERE session_id = ? OR entity_id = ? ORDER BY rowid').all(sessionId, directEntityId ?? null) as { json: string }[])
  }
  findGrant(sessionId: string, key: string, directEntityId?: string): ToolGrant | undefined {
    const row = this.db.prepare('SELECT json FROM tool_grants WHERE key = ? AND (session_id = ? OR entity_id = ?)')
      .get(key, sessionId, directEntityId ?? null) as { json: string } | undefined
    return row && JSON.parse(row.json) as ToolGrant
  }
  grant(sessionId: string, grant: ToolGrant): void {
    if (grant.duration === 'run' || grant.effect !== 'allow') throw new Error('不能持久保存本轮规则或拒绝决定')
    const entity = grant.duration === 'entity'
    this.db.prepare('INSERT INTO tool_grants (id, session_id, entity_id, instance_id, key, json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(grant.id, entity ? null : sessionId, entity ? grant.actorId : null, grant.instanceId, grant.key, JSON.stringify(grant))
  }
  revokeGrant(sessionId: string, id: string, directEntityId?: string): boolean {
    return this.db.prepare('DELETE FROM tool_grants WHERE id = ? AND (session_id = ? OR entity_id = ?)').run(id, sessionId, directEntityId ?? null).changes === 1
  }
  revokeEntityInstanceGrants(entityId: string, instanceId: string): void {
    this.db.prepare('DELETE FROM tool_grants WHERE entity_id = ? AND instance_id = ?').run(entityId, instanceId)
  }
  revokeActor(sessionId: string, actorId: string): void {
    this.db.prepare("DELETE FROM tool_grants WHERE session_id=? AND json_extract(json, '$.actorId')=?").run(sessionId, actorId)
  }
  revoke(sessionId: string, instanceId?: string): void {
    if (instanceId) this.db.prepare('DELETE FROM tool_grants WHERE session_id = ? AND instance_id = ?').run(sessionId, instanceId)
    else this.db.prepare('DELETE FROM tool_grants WHERE session_id = ?').run(sessionId)
  }
}
