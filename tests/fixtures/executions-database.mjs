import { createRequire } from 'node:module'
import { join } from 'node:path'
const [profile, action] = process.argv.slice(2)
if (!profile || action !== 'v8') throw new Error('需要测试目录和明确的 v8 迁移场景')
const Database = createRequire(import.meta.url)('better-sqlite3')
const db = new Database(join(profile, 'data', 'conversations.sqlite'), { fileMustExist: true })
try {
  db.transaction(() => {
    db.exec(`DROP TABLE memory_entries; DROP TABLE memory_books;
      ALTER TABLE request_snapshots DROP COLUMN sources_json;
      ALTER TABLE entity_refs DROP COLUMN pinned_at;
      ALTER TABLE sessions DROP COLUMN needs_title;
      DROP TABLE run_steps;
      ALTER TABLE chat_runs DROP COLUMN reply_id;
      ALTER TABLE chat_runs DROP COLUMN output_message_id;
      ALTER TABLE chat_runs DROP COLUMN after_message_id;
      UPDATE tool_calls SET json = json_remove(json, '$.step');`)
    db.pragma('user_version = 8')
  })()
} finally { db.close() }
