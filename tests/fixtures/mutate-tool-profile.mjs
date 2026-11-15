import { createRequire } from 'node:module'
import { join } from 'node:path'
const Database = createRequire(import.meta.url)('better-sqlite3')
const [profile, mode, runId] = process.argv.slice(2)
if (!profile || !['unknown', 'v5'].includes(mode)) throw new Error('需要测试目录和明确的故障注入方式')
const db = new Database(join(profile, 'data', 'conversations.sqlite'))
try {
  db.transaction(() => {
    if (mode === 'unknown') {
      db.prepare("UPDATE tool_calls SET json = json_set(json, '$.status', 'executing') WHERE run_id = ?").run(runId)
      db.prepare("UPDATE chat_runs SET status = 'running' WHERE id = ?").run(runId)
    } else {
      db.exec("DROP TABLE tool_calls; DROP TABLE tool_groups; DROP TABLE tool_grants; UPDATE sessions SET context_json = json_remove(context_json, '$.includedInstances', '$.disabledTools'); PRAGMA user_version = 5;")
    }
  })()
} finally { db.close() }
