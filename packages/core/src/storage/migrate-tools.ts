import type Database from 'better-sqlite3'

export const entityToolGrantsTable = `CREATE TABLE entity_tool_grants (
  entity_id TEXT NOT NULL REFERENCES entity_refs(id) ON DELETE CASCADE,
  key TEXT NOT NULL, scope TEXT NOT NULL, instance_id TEXT NOT NULL,
  PRIMARY KEY(entity_id, key, scope)
);`

export function migrateTools(db: Database.Database): void {
  db.exec(`CREATE TABLE tool_calls (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, call_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(run_id, call_id));
    CREATE TABLE tool_groups (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
    CREATE TABLE tool_grants (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, key TEXT NOT NULL, scope TEXT NOT NULL, instance_id TEXT NOT NULL, PRIMARY KEY(session_id, key, scope));`)
  const rows = db.prepare('SELECT id, context_json FROM sessions').all() as { id: string; context_json: string }[]
  for (const row of rows) {
    const context = JSON.parse(row.context_json) as { entries: { source: { kind: string; instanceId?: string } }[]; includedInstances?: string[]; disabledTools?: string[] }
    context.disabledTools = []
    context.includedInstances = [...new Set(context.entries.flatMap((entry) => entry.source.kind === 'module' && entry.source.instanceId ? [entry.source.instanceId] : []))]
    db.prepare('UPDATE sessions SET context_json = ? WHERE id = ?').run(JSON.stringify(context), row.id)
  }
}
