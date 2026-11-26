import type Database from 'better-sqlite3'
import type { Illustration } from '../contracts/illustration'

export const illustrationTables = `CREATE TABLE illustrations (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
  CREATE INDEX illustrations_session ON illustrations(session_id);`

export class IllustrationStore {
  constructor(private db: Database.Database) {}
  list(sessionId: string): Illustration[] {
    const rows = this.db.prepare('SELECT json FROM illustrations WHERE session_id=? ORDER BY rowid').all(sessionId) as { json: string }[]
    return rows.map(row => JSON.parse(row.json) as Illustration)
  }
  runningCall(sessionId: string, callId: string) {
    const owner = this.db.prepare(`SELECT r.id AS runId, r.reply_id AS messageId FROM chat_runs r JOIN tool_calls t ON t.run_id=r.id WHERE r.session_id=? AND r.status='running' AND t.call_id=?`).get(sessionId, callId) as { runId: string; messageId: string } | undefined
    if (!owner) throw new Error('未找到对应的工具调用')
    return owner
  }
  save(sessionId: string, record: Illustration): void {
    this.db.prepare('INSERT INTO illustrations(session_id,json) VALUES (?,?)').run(sessionId, JSON.stringify(record))
  }
}
