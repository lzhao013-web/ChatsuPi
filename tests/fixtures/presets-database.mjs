import { restoreLegacySchema } from './legacy-chat-schema.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
const [profile, action] = process.argv.slice(2)
if (!profile || !['v7', 'publish'].includes(action)) throw new Error('需要明确的临时配置操作')
const Database = createRequire(import.meta.url)('better-sqlite3')
const db = new Database(join(profile, 'data', 'conversations.sqlite'), { fileMustExist: true })
try {
  if (action === 'v7') db.transaction(() => restoreLegacySchema(db, 7))()
  else {
    const previous = createHash('sha256').update(readFileSync(join(profile, 'config', 'global', 'presets.json'))).digest('hex')
    const value = JSON.parse(readFileSync(join(profile, 'pending-presets.json'), 'utf8'))
    db.prepare('INSERT INTO config_publications(path,content,previous_hash) VALUES (?,?,?)').run('global/presets.json', JSON.stringify(value, null, 2) + '\n', previous)
  }
} finally { db.close() }
