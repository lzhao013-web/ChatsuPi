import type Database from 'better-sqlite3'
import type { Illustration } from '../contracts/illustration'
import type { ReplyResource } from '../contracts/entity-content'

// v15 的表结构仅用于逐版本升级。当前插画与其他回复产出共用资源存储。
export const illustrationTables = `CREATE TABLE illustrations (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
  CREATE INDEX illustrations_session ON illustrations(session_id);`

export class IllustrationStore {
  constructor(private db: Database.Database) {}
  resources(sessionId: string): ReplyResource[] {
    const rows = this.db.prepare("SELECT resource_json FROM reply_resources WHERE session_id=? AND detail_kind='illustration' ORDER BY rowid").all(sessionId) as { resource_json: string }[]
    return rows.map(row => JSON.parse(row.resource_json) as ReplyResource)
  }
  list(sessionId: string): Illustration[] {
    const rows = this.db.prepare("SELECT resource_json,detail_json FROM reply_resources WHERE session_id=? AND detail_kind='illustration' ORDER BY rowid").all(sessionId) as { resource_json: string; detail_json: string }[]
    return rows.map(row => {
      const { content, messageId, versionKey } = JSON.parse(row.resource_json) as ReplyResource
      const detail = JSON.parse(row.detail_json) as Omit<Illustration, 'id' | 'messageId' | 'runId' | 'greetingIndex'>
      if (content.kind !== 'image') throw new Error('插画记录未引用图片资源')
      return { ...detail, id: content.value, messageId, runId: versionKey === 'manual' || versionKey.startsWith('opening:') ? null : versionKey,
        greetingIndex: versionKey.startsWith('opening:') ? Number(versionKey.slice(8)) : 0 }
    })
  }
}
