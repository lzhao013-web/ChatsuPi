import { restoreLegacySchema } from './legacy-chat-schema.mjs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const [profile, action] = process.argv.slice(2)
if (!profile || action !== 'v8') throw new Error('需要测试目录和明确的 v8 迁移场景')
const Database = createRequire(import.meta.url)('better-sqlite3')
const db = new Database(join(profile, 'data', 'conversations.sqlite'), { fileMustExist: true })
try {
  db.transaction(() => restoreLegacySchema(db, 8))()
} finally { db.close() }
