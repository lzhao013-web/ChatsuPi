import type Database from 'better-sqlite3'
import type { FieldValue, ProcessingDetail, ProcessingSummary } from '../contracts/processing'
import type { ProcessingResume } from '../contracts/processing-resume'

export const processingTables = `CREATE TABLE processing_runs (run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE, summary_json TEXT NOT NULL, detail_json TEXT NOT NULL, retained_json TEXT NOT NULL, resume_json TEXT);`

export class ProcessingStore {
  constructor(private readonly db: Database.Database) {}
  save(id: string, summary: ProcessingSummary, detail: ProcessingDetail) {
    const retained: Record<string, FieldValue> = {}
    if (detail.final !== undefined) for (const a of detail.attempts) {
      if (a.state !== 'done' || !a.outputs || (detail.adoptedRaw && a.stage === 'after')) continue
      for (const f of a.routes) {
        if (f.retain) retained[JSON.stringify([a.instanceId, f.key])] = a.outputs[f.key]
        if (a.stage === 'after' && f.publish) retained[JSON.stringify([a.instanceId, f.key, 'public'])] = a.outputs[f.key]
      }
    }
    this.db.prepare('INSERT INTO processing_runs(run_id,summary_json,detail_json,retained_json) VALUES(?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET summary_json=excluded.summary_json,detail_json=excluded.detail_json,retained_json=excluded.retained_json').run(id, JSON.stringify(summary), JSON.stringify(detail), JSON.stringify(retained))
  }
  checkpoint(id: string, resume: ProcessingResume | null) { this.db.prepare('UPDATE processing_runs SET resume_json=? WHERE run_id=?').run(resume && JSON.stringify(resume), id) }
  detail(sessionId: string, runId: string): ProcessingDetail {
    const row = this.db.prepare('SELECT detail_json FROM processing_runs JOIN chat_runs ON id=run_id WHERE session_id=? AND id=?').get(sessionId,runId) as { detail_json: string } | undefined
    if (!row) throw new Error('没有此会话的处理记录')
    return JSON.parse(row.detail_json)
  }
  resume(sessionId: string, runId: string): ProcessingResume {
    const row = this.db.prepare('SELECT resume_json FROM processing_runs JOIN chat_runs ON id=run_id WHERE session_id=? AND id=?').get(sessionId,runId) as { resume_json: string | null } | undefined
    if (!row?.resume_json) throw new Error('这次处理没有可恢复的应答')
    return JSON.parse(row.resume_json)
  }
  retained(id: string): Record<string, FieldValue> {
    const row = this.db.prepare('SELECT retained_json FROM processing_runs WHERE run_id=?').get(id) as { retained_json: string } | undefined
    return row ? JSON.parse(row.retained_json) : {}
  }
  interrupt() {
    const rows = this.db.prepare(`SELECT p.run_id AS id,r.status,p.detail_json,p.summary_json,p.resume_json IS NOT NULL AS resume FROM processing_runs p JOIN chat_runs r ON r.id=p.run_id
      WHERE (r.status='running' OR p.resume_json IS NOT NULL) AND json_extract(p.summary_json,'$.recovery') IS NULL`).all() as { id: string; status: string; detail_json: string; summary_json: string; resume: number }[]
    for (const r of rows) {
      const d: ProcessingDetail = JSON.parse(r.detail_json), s: ProcessingSummary = JSON.parse(r.summary_json)
      for (const a of d.attempts) if (a.state === 'running') { a.state = 'failed'; a.note = '上次处理中断，未自动重试' }
      if (r.resume && d.raw !== undefined) { s.recovery = r.status === 'succeeded' ? 'extra' : 'draft'; s.issue = '上次处理中断，已保留当时的材料' }
      this.save(r.id,s,d)
    }
  }
  nextRequest(runId: string) { return (this.db.prepare('SELECT coalesce(max(sequence),0)+1 AS n FROM request_snapshots WHERE run_id=?').get(runId) as { n: number }).n }
}
