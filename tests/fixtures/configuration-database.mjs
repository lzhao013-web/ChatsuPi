import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
const [profile, action] = process.argv.slice(2)
if (!profile || !['inspect', 'publish', 'conflict', 'legacy-tool-switches'].includes(action)) throw new Error('需要明确的测试配置操作')
const Database = createRequire(import.meta.url)('better-sqlite3')
const db = new Database(join(profile, 'data', 'conversations.sqlite'), { readonly: action === 'inspect', fileMustExist: true })
try {
  if (action === 'inspect') console.log(JSON.stringify({ tables: db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name), rows: db.prepare('SELECT settings_json FROM sessions').all(), pending: db.prepare('SELECT COUNT(*) AS count FROM config_publications').get().count }))
  else if (action === 'legacy-tool-switches') {
    const { id, keys } = JSON.parse(readFileSync(0, 'utf8'))
    const disabled = keys.map((parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex'))
    db.transaction(() => {
      db.prepare("UPDATE sessions SET context_json = json_set(context_json, '$.disabledTools', json(?)) WHERE id = ?").run(JSON.stringify(disabled), id)
      db.prepare("DELETE FROM configuration_initializations WHERE name = 'tool-preferences'").run()
      db.exec(`DROP TABLE status_turns; DROP TABLE speech_clips; DROP TABLE speech_references; DROP TABLE illustrations;
        DROP TABLE memory_entries; DROP TABLE memory_books; ALTER TABLE request_snapshots DROP COLUMN sources_json;
        DELETE FROM configuration_initializations WHERE name IN ('voice-library-v1', 'status-panel-library-v1')`)
      db.pragma('user_version = 11')
    })()
  } else {
    const config = JSON.parse(readFileSync(0, 'utf8'))
    const previous = action === 'conflict' ? 'wrong-previous-hash' : createHash('sha256').update(readFileSync(join(profile, 'config', 'global', 'config.json'))).digest('hex')
    db.prepare('INSERT INTO config_publications(path,content,previous_hash) VALUES (?,?,?)').run('global/config.json', JSON.stringify(config, null, 2) + '\n', previous)
  }
} finally { db.close() }
