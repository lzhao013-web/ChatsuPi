import type Database from 'better-sqlite3'
import { ReplyResourceStore } from './reply-resources'
import type { DrawingPhase, Illustration } from '../contracts/illustration'
import type { ReplyResource } from '../contracts/entity-content'

// v15 的表结构仅用于逐版本升级。当前插画与其他回复产出共用资源存储。
export const illustrationTables = `CREATE TABLE illustrations (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
  CREATE INDEX illustrations_session ON illustrations(session_id);`

export const drawingJobTable = `CREATE TABLE drawing_jobs (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL, job_json TEXT NOT NULL);
  CREATE INDEX drawing_jobs_session ON drawing_jobs(session_id);`

export type DrawingDetail = Omit<Illustration, 'id' | 'messageId' | 'runId' | 'greetingIndex'>
export interface DrawingRecord extends Pick<ReplyResource, 'messageId' | 'versionKey' | 'owner'> {
  id: string; sessionId: string; startedAt: number; phase: DrawingPhase; detail: DrawingDetail
  comfy?: { port: number; outputNode: string; promptId: string }
  assetId?: string; error?: string
}

export class IllustrationStore {
  constructor(private db: Database.Database) {}
  jobs(sessionId: string): DrawingRecord[] {
    const rows = this.db.prepare('SELECT job_json FROM drawing_jobs WHERE session_id=? ORDER BY rowid').all(sessionId) as { job_json: string }[]
    return rows.map(({ job_json }) => JSON.parse(job_json) as DrawingRecord)
  }
  add(job: DrawingRecord) {
    const result = this.db.prepare(`INSERT INTO drawing_jobs SELECT ?,?,?,? WHERE EXISTS (
      SELECT 1 FROM sessions s, json_each(s.messages_json) m WHERE s.id=? AND json_extract(m.value,'$.id')=?)`)
      .run(job.id, job.sessionId, job.messageId, JSON.stringify(job), job.sessionId, job.messageId)
    if (!result.changes) throw new Error('绘图目标消息已删除。')
  }
  update(job: DrawingRecord) {
    return !!this.db.prepare('UPDATE drawing_jobs SET job_json=? WHERE session_id=? AND id=?').run(JSON.stringify(job), job.sessionId, job.id).changes
  }
  dismiss(job: DrawingRecord) {
    return !!this.db.prepare('DELETE FROM drawing_jobs WHERE session_id=? AND id=?').run(job.sessionId, job.id).changes
  }
  complete(job: DrawingRecord, assetId: string) {
    return this.db.transaction(() => {
      if (!this.dismiss(job)) return false
      const { id, sessionId, messageId, versionKey, owner, detail } = job
      new ReplyResourceStore(this.db).publish(sessionId, { id, messageId, versionKey, owner,
        label: '本次对话生成的插画', content: { kind: 'image', value: assetId } }, { kind: 'illustration', data: detail })
      return true
    })()
  }
  removeMessages(sessionId: string, messageIds: string[]) {
    const ids = JSON.stringify(messageIds)
    this.db.prepare('DELETE FROM drawing_jobs WHERE session_id=? AND message_id IN (SELECT value FROM json_each(?))').run(sessionId, ids)
    this.db.prepare(`DELETE FROM reply_resources WHERE session_id=? AND detail_kind='illustration'
      AND json_extract(resource_json, '$.messageId') IN (SELECT value FROM json_each(?))`).run(sessionId, ids)
  }
  resources(sessionId: string): ReplyResource[] {
    const rows = this.db.prepare("SELECT resource_json FROM reply_resources WHERE session_id=? AND detail_kind='illustration' ORDER BY rowid").all(sessionId) as { resource_json: string }[]
    return rows.map(row => JSON.parse(row.resource_json) as ReplyResource)
  }
  list(sessionId: string): Illustration[] {
    const rows = this.db.prepare("SELECT resource_json,detail_json FROM reply_resources WHERE session_id=? AND detail_kind='illustration' ORDER BY rowid").all(sessionId) as { resource_json: string; detail_json: string }[]
    return rows.map(row => {
      const { content, messageId, versionKey } = JSON.parse(row.resource_json) as ReplyResource
      const detail = JSON.parse(row.detail_json) as DrawingDetail
      if (content.kind !== 'image') throw new Error('插画记录未引用图片资源')
      return { ...detail, id: content.value, messageId, runId: versionKey === 'manual' || versionKey.startsWith('opening:') ? null : versionKey,
        greetingIndex: versionKey.startsWith('opening:') ? Number(versionKey.slice(8)) : 0 }
    })
  }
}
