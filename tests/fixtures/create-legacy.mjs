import { app, safeStorage } from 'electron'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const [profile, baseUrl] = process.argv.slice(2)
app.setName('ChatsuPi'); app.setPath('userData', profile)
void app.whenReady().then(() => {
  mkdirSync(profile, { recursive: true })
  const db = new Database(join(profile, 'chatsupi.sqlite'))
  // 保留第一轮实际发布的 v1 结构，不从当前迁移代码生成“旧版”数据库。
  db.exec(`
    CREATE TABLE probe_config (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
    CREATE TABLE credentials (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL);
    CREATE TABLE probe_runs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
      text TEXT NOT NULL DEFAULT '', error TEXT, inputJson TEXT NOT NULL, payloadJson TEXT, createdAt TEXT NOT NULL
    );
    PRAGMA user_version = 1;
  `)
  const config = { provider: { kind: 'openai-compatible', baseUrl, modelId: 'test-model' }, systemEnabled: true, system: 'LEGACY_SYSTEM', history: 'user', user: 'LEGACY_INPUT', assistant: '', annotation: '', maxTokens: 256 }
  db.prepare('INSERT INTO probe_config VALUES (1, ?)').run(JSON.stringify(config))
  const credentialId = createHash('sha256').update(`openai-compatible:${baseUrl}`).digest('hex')
  db.prepare('INSERT INTO credentials VALUES (?, ?)').run(credentialId, safeStorage.encryptString('migration-test-key-not-real'))
  db.prepare('INSERT INTO probe_runs VALUES (?, ?, ?, ?, ?, ?, ?)').run('11111111-1111-4111-8111-111111111111', 'succeeded', '旧版输出', null, '{"legacy":"input"}', '{"legacy":"payload"}', '2026-11-14T12:00:00.000Z')
  db.close()
  app.quit()
}).catch((error) => { console.error(error); app.exit(1) })
