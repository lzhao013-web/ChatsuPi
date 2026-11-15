import type Database from 'better-sqlite3'
import { openDatabase } from '@chatsupi/core/storage'
import { probeConfigSchema, type ProbeConfig, type ProbeRecord } from '@chatsupi/core/contracts'

export class ProbeStore {
  readonly db: Database.Database
  constructor(filename: string) { this.db = openDatabase(filename) }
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
  records(): ProbeRecord[] {
    return this.db.prepare('SELECT * FROM probe_runs ORDER BY createdAt DESC, rowid DESC LIMIT 20').all() as ProbeRecord[]
  }
  close(): void { this.db.close() }
}
