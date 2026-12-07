import type Database from 'better-sqlite3'
import type { DeclaredPanelAction, ReplyActionKind, StatusActionRecord, StatusField, StatusTurnView, StatusValues } from '../contracts/status-panel'

export const statusTables = `CREATE TABLE status_turns (
  run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);`

export interface StatusTurn extends Omit<StatusTurnView, 'runId' | 'messageId' | 'retryable' | 'actions'> {
  instanceId: string
  groupId: string
  origin: StatusValues
  fields: StatusField[]
  protectedFields: string[]
  inputActions?: StatusActionRecord[]
  actionCursor?: number
  settlementActions?: StatusActionRecord[]
  nextActions?: DeclaredPanelAction[]
  optionKinds?: ReplyActionKind[]
  fixedActionLabels?: string[]
  material: { user: string | null; reply: string; finalReply?: string } | null
}

export class StatusStore {
  constructor(private readonly db: Database.Database) {}

  selected(runIds: string[]): Map<string, StatusTurn> {
    const rows = this.db.prepare('SELECT run_id, data_json FROM status_turns WHERE run_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(runIds)) as { run_id: string; data_json: string }[]
    return new Map(rows.map(({ run_id, data_json }) => [run_id, JSON.parse(data_json) as StatusTurn]))
  }

  save(runId: string, turn: StatusTurn): void {
    this.db.prepare('INSERT INTO status_turns (run_id, data_json) VALUES (?, ?) ON CONFLICT (run_id) DO UPDATE SET data_json = excluded.data_json')
      .run(runId, JSON.stringify(turn))
  }

  lastRequest(runId: string): number {
    return (this.db.prepare('SELECT MAX(sequence) AS sequence FROM request_snapshots WHERE run_id = ?').get(runId) as { sequence: number | null }).sequence ?? 0
  }
}
