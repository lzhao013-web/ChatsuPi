import Database from 'better-sqlite3'
import { probeConfigSchema, type ProbeConfig, type ProbeRecord, type ProbePage } from '@chatsupi/core/contracts'

export class ProbeStore {
  readonly db: Database.Database
  constructor(filename: string) {
    this.db = new Database(filename)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`CREATE TABLE IF NOT EXISTS probe_config (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS probe_runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', error TEXT, inputJson TEXT NOT NULL, payloadJson TEXT, createdAt TEXT NOT NULL);`)
    this.db.prepare("UPDATE probe_runs SET status='interrupted', error='上次运行异常中断，未自动重试' WHERE status='running'").run()
  }
  config(): ProbeConfig | null {
    const row = this.db.prepare('SELECT json FROM probe_config WHERE id = 1').get() as { json: string } | undefined
    return row ? probeConfigSchema.parse(JSON.parse(row.json)) : null
  }
  save(config: ProbeConfig): void {
    this.db.prepare('INSERT INTO probe_config VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(JSON.stringify(config))
  }
  begin(id: string, inputJson: string): void {
    this.db.prepare("INSERT INTO probe_runs (id, status, inputJson, createdAt) VALUES (?, 'running', ?, ?)").run(id, inputJson, new Date().toISOString())
  }
  payload(id: string, payloadJson: string): void {
    this.db.prepare("UPDATE probe_runs SET payloadJson = ? WHERE id = ? AND status = 'running'").run(payloadJson, id)
  }
  finish(id: string, status: 'succeeded' | 'failed' | 'cancelled', text: string, error: string | null): void {
    const result = this.db.prepare("UPDATE probe_runs SET status = ?, text = ?, error = ? WHERE id = ? AND status = 'running'").run(status, text, error, id)
    if (result.changes !== 1) throw new Error('运行终态重复提交或运行不存在')
  }
  record(id: string): ProbeRecord {
    const record = this.db.prepare('SELECT * FROM probe_runs WHERE id = ?').get(id) as ProbeRecord | undefined
    if (!record) throw new Error('运行不存在')
    return record
  }
  records(): ProbeRecord[] { return this.history(null).records }
  history(before: string | null): ProbePage {
    const cursor = before === null ? null : this.db.prepare('SELECT rowid AS position, createdAt FROM probe_runs WHERE id = ?').get(before) as { position: number; createdAt: string } | undefined
    if (before !== null && !cursor) throw new Error('历史游标对应的运行已删除或不存在')
    const position = cursor?.position ?? null, createdAt = cursor?.createdAt ?? null
    const rows = this.db.prepare('SELECT * FROM probe_runs WHERE (? IS NULL OR createdAt < ? OR (createdAt = ? AND rowid < ?)) ORDER BY createdAt DESC, rowid DESC LIMIT 21').all(position, createdAt, createdAt, position) as ProbeRecord[]
    const records = rows.slice(0, 20)
    return { records, next: rows.length > records.length ? records.at(-1)!.id : null }
  }
  close(): void { this.db.close() }
}
