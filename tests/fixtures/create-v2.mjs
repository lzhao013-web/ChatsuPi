import { app, safeStorage } from 'electron'
import Database from 'better-sqlite3'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const [profile, baseUrl, format] = process.argv.slice(2)
app.setName('ChatsuPi'); app.setPath('userData', profile)
void app.whenReady().then(() => {
  mkdirSync(profile, { recursive: true })
  const db = new Database(join(profile, 'chatsupi.sqlite'))
  // 固定为 0.2.0 发布时的结构，不调用待验证的迁移生成旧数据。
  db.exec(`
    CREATE TABLE probe_config (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
    CREATE TABLE credentials (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL);
    CREATE TABLE probe_runs (
      id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
      text TEXT NOT NULL DEFAULT '', error TEXT, inputJson TEXT NOT NULL, payloadJson TEXT, createdAt TEXT NOT NULL
    );
    CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, instances_json TEXT NOT NULL);
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      title TEXT NOT NULL, version INTEGER NOT NULL, model_json TEXT NOT NULL, context_json TEXT NOT NULL, messages_json TEXT NOT NULL
    );
    CREATE INDEX sessions_entity ON sessions(entity_id);
    CREATE TABLE app_settings (id INTEGER PRIMARY KEY CHECK (id = 1), model_json TEXT NOT NULL);
    CREATE TABLE chat_runs (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
      trigger TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', error TEXT, input_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX chat_runs_session ON chat_runs(session_id);
    CREATE TABLE request_snapshots (
      run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (run_id, sequence)
    );
    PRAGMA user_version = 2;
  `)
  const entityId = '11111111-1111-4111-8111-111111111111', sessionId = '22222222-2222-4222-8222-222222222222'
  const messageId = '33333333-3333-4333-8333-333333333333', runId = '44444444-4444-4444-8444-444444444444'
  const entryId = '55555555-5555-4555-8555-555555555555', instanceId = '66666666-6666-4666-8666-666666666666'
  const model = { provider: { kind: 'openai-compatible', baseUrl, modelId: 'test-model', authMode: format ? 'none' : 'api-key' }, maxTokens: 256, temperature: null }
  if (!format) {
    const credentialId = createHash('sha256').update(`openai-compatible:${baseUrl}`).digest('hex')
    db.prepare('INSERT INTO credentials VALUES (?, ?)').run(credentialId, safeStorage.encryptString('migration-v2-key-not-real'))
  }
  const instances = [{ instanceId, moduleId: 'instructions', name: '旧版指令', configVersion: 1, config: { text: 'V2_DEFAULT' }, enabled: true }]
  const context = { instanceStates: {}, entries: [
    { id: '77777777-7777-4777-8777-777777777777', source: { kind: 'module', instanceId, contributionId: 'body' }, enabled: true, override: 'V2_OVERRIDE', mode: { kind: 'system' } },
    { id: entryId, source: { kind: 'message', messageId }, enabled: true, mode: { kind: 'message', role: 'user' } },
  ] }
  const messages = [{ id: messageId, text: 'V2_USER_MESSAGE', author: 'user', runId, edited: false, status: 'complete', createdAt: '2026-11-15T00:00:00.000Z' }]
  db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?)').run(entityId, '旧版助手', 1, JSON.stringify(instances))
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(sessionId, entityId, '旧版会话', 2, JSON.stringify(model), JSON.stringify(context), JSON.stringify(messages))
  db.prepare('INSERT INTO app_settings VALUES (1, ?)').run(JSON.stringify(model))
  db.prepare('INSERT INTO chat_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(runId, sessionId, 'failed', 'send', '', '旧版失败', '{"v2":"frozen-input"}', '2026-11-15T00:00:00.000Z')
  db.prepare('INSERT INTO request_snapshots VALUES (?, ?, ?)').run(runId, 1, '{"v2":"actual-request"}')
  if (['--v3', '--v4', '--v5', '--v6'].includes(format)) {
    // 0.3.0 的实际结构只比 v2 多两个运行字段，原始 JSON 保持不变。
    db.exec(`ALTER TABLE chat_runs ADD COLUMN result_json TEXT NOT NULL DEFAULT '{"kind":"append"}';
      ALTER TABLE chat_runs ADD COLUMN retried_run_id TEXT;
      PRAGMA user_version = 3;`)
  }
  if (format === '--v4') {
    instances[0].config.text = 'V4_DEFAULT_{{user}}'
    context.entries[0].override = 'V4_OVERRIDE_{{user}}'
    context.entries.push({ id: '88888888-8888-4888-8888-888888888888', source: { kind: 'custom' }, name: '旧版字面资料', text: 'V4_CUSTOM_{{char}}', enabled: true, mode: { kind: 'history', position: { kind: 'anchor', messageId, side: 'after' }, role: 'user' } })
    messages[0].text = 'V4_MESSAGE_{{user}}'
    db.prepare('UPDATE entities SET instances_json = ? WHERE id = ?').run(JSON.stringify(instances), entityId)
    db.prepare('UPDATE sessions SET context_json = ?, messages_json = ? WHERE id = ?').run(JSON.stringify(context), JSON.stringify(messages), sessionId)
    db.pragma('user_version = 4')
  }
  if (format === '--v5' || format === '--v6') {
    const personaId = '99999999-9999-4999-8999-999999999999'
    instances.push({ instanceId: personaId, moduleId: 'user-persona', name: '旧用户人设', configVersion: 1, enabled: true, config: { name: '旧全局用户', description: '迁移前的人设背景', relationship: '旧实体关系' } })
    context.entries[0].template = true
    context.entries.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', source: { kind: 'module', instanceId: personaId, contributionId: 'body' }, enabled: true, override: null, mode: { kind: 'system' }, template: true })
    context.variableOverrides = { [personaId]: { user: '保留会话覆盖' } }
    db.pragma('user_version = 5')
    if (format === '--v6') {
      const fileId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const directory = join(profile, 'legacy-workspace'); mkdirSync(directory); writeFileSync(join(directory, 'note.txt'), '合成迁移文本')
      const config = { directory, read: true, list: true, search: true }
      instances.push({ instanceId: fileId, moduleId: 'file-tools', name: '旧文件工具', configVersion: 1, enabled: true, config })
      context.includedInstances = instances.map((item) => item.instanceId)
      context.disabledTools = [createHash('sha256').update(JSON.stringify([fileId, 'file-tools', '1.0.0', 1, config, 'read'])).digest('hex')]
      db.exec(`CREATE TABLE tool_calls (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, call_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(run_id,call_id));
        CREATE TABLE tool_groups (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
        CREATE TABLE tool_grants (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, key TEXT NOT NULL, scope TEXT NOT NULL, instance_id TEXT NOT NULL, PRIMARY KEY(session_id,key,scope));`)
      db.prepare('INSERT INTO tool_grants VALUES (?, ?, ?, ?)').run(sessionId, context.disabledTools[0], '旧目录授权', fileId)
      db.pragma('user_version = 6')
    }
    db.prepare('UPDATE entities SET instances_json=? WHERE id=?').run(JSON.stringify(instances), entityId)
    db.prepare('UPDATE sessions SET model_json=?, context_json=? WHERE id=?').run(JSON.stringify({ ...model, maxTokens: 128, temperature: 0.4 }), JSON.stringify(context), sessionId)
  }
  db.close(); app.quit()
}).catch((error) => { console.error(error); app.exit(1) })
