import { createRequire } from 'node:module'
import { join } from 'node:path'
const Database = createRequire(import.meta.url)('better-sqlite3')
const [profile, mode, runId] = process.argv.slice(2)
if (!profile || !['unknown', 'orphan-history'].includes(mode) || !runId) throw new Error('需要测试目录、运行和明确的故障注入方式')
const db = new Database(join(profile, 'data', 'conversations.sqlite'))
try {
  db.transaction(() => {
    if (mode === 'unknown') {
      db.prepare("UPDATE tool_calls SET json = json_set(json, '$.status', 'executing') WHERE run_id = ?").run(runId)
      db.prepare("UPDATE chat_runs SET status = 'running' WHERE id = ?").run(runId)
    } else {
      const run = db.prepare('SELECT session_id, output_message_id FROM chat_runs WHERE id=?').get(runId)
      const session = db.prepare('SELECT messages_json, context_json FROM sessions WHERE id=?').get(run.session_id)
      const messages = JSON.parse(session.messages_json).filter((message) => message.id !== run.output_message_id)
      const context = JSON.parse(session.context_json)
      context.entries = context.entries.filter((entry) => entry.source.kind !== 'message' || entry.source.messageId !== run.output_message_id)
      db.prepare('UPDATE sessions SET messages_json=?, context_json=?, version=version+1 WHERE id=?').run(JSON.stringify(messages), JSON.stringify(context), run.session_id)
    }
  })()
} finally { db.close() }
