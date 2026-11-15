import type Database from 'better-sqlite3'

export function migrateTemplates(db: Database.Database): void {
  const rows = db.prepare('SELECT id, context_json FROM sessions').all() as { id: string; context_json: string }[]
  const save = db.prepare('UPDATE sessions SET context_json = ? WHERE id = ?')
  for (const row of rows) {
    const context = JSON.parse(row.context_json) as {
      entries: { source: { kind: string }; template?: boolean }[]
      variableOverrides?: Record<string, unknown>
    }
    // v4 以前没有模板语义。保留现有正文的字面含义，不按升级后的模块默认值自动展开。
    for (const entry of context.entries) if (entry.source.kind === 'module' || entry.source.kind === 'custom') entry.template = false
    context.variableOverrides = {}
    save.run(JSON.stringify(context), row.id)
  }
}
