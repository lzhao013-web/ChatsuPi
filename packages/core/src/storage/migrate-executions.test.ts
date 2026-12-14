import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { migrateExecutions } from './migrate-executions'
import { processingTables } from './processing-store'
import { ChatStore } from './chat-store'
import { createSnapshotPacker, migrateSnapshotImages, runSnapshotTables } from './run-snapshots'
import type { ConfigFiles } from './config-files'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, messages_json TEXT);
    CREATE TABLE chat_runs (id TEXT PRIMARY KEY, session_id TEXT, status TEXT, trigger TEXT, result_json TEXT, retried_run_id TEXT, text TEXT, error TEXT, input_json TEXT, created_at TEXT);
    CREATE TABLE tool_groups (json TEXT);
    CREATE TABLE tool_calls (run_id TEXT, call_id TEXT, json TEXT);
    CREATE TABLE request_snapshots (run_id TEXT, sequence INTEGER, payload_json TEXT, sources_json TEXT);`)
  return db
}
describe('v9 执行归属迁移', () => {
  it('从原回复和冻结输入恢复历史尝试，忽略可编辑的上下文位置，保留无法确定的记录', () => {
    const db = fixture()
    try {
      const user = { id: 'user', author: 'user', runId: 'original' }
      const before = { id: 'reply', author: 'model', runId: 'original' }
      const current = { ...before, runId: 'replacement' }
      const frozen = JSON.stringify({ session: { messages: [user, before] } })
      db.prepare('INSERT INTO sessions VALUES (?, ?)').run('session', JSON.stringify([user, current]))
      const insert = db.prepare('INSERT INTO chat_runs VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)')
      insert.run('original', 'session', 'succeeded', 'send', '{"kind":"append"}', '原回答', '{}', '2026-11-15')
      insert.run('replacement', 'session', 'succeeded', 'regenerate', '{"kind":"replace","messageId":"reply"}', '新回答', frozen, '2026-11-15')
      insert.run('unlinked', 'session', 'failed', 'generate', '{"kind":"append"}', '', '{"legacy":true}', '2026-11-15')
      const group = { id: 'group', runId: 'original', beforeMessageId: 'user', enabled: false, messages: [{ role: 'assistant', content: [{ type: 'text', text: '先读取文件' }, { type: 'toolCall', id: 'call', name: 'read', arguments: {} }] }] }
      db.prepare('INSERT INTO tool_groups VALUES (?)').run(JSON.stringify(group))
      for (const [runId, callId] of [['original', 'call'], ['unlinked', 'unknown-step']]) db.prepare('INSERT INTO tool_calls VALUES (?, ?, ?)').run(runId, callId, JSON.stringify({ runId, callId, status: 'succeeded', result: '原结果' }))
      migrateExecutions(db as unknown as Database.Database)
      expect(db.prepare('SELECT reply_id, output_message_id FROM chat_runs WHERE id=?').get('original')).toMatchObject({ reply_id: 'reply', output_message_id: 'reply' })
      expect(db.prepare('SELECT reply_id FROM chat_runs WHERE id=?').get('replacement')).toMatchObject({ reply_id: 'reply' })
      expect(db.prepare('SELECT reply_id FROM chat_runs WHERE id=?').get('unlinked')).toMatchObject({ reply_id: null })
      const steps = db.prepare('SELECT json FROM run_steps').all() as { json: string }[]
      expect(JSON.parse(steps[0].json)).toEqual({ runId: 'original', sequence: 1, text: '先读取文件', toolCallIds: ['call'] })
      const calls = db.prepare('SELECT json FROM tool_calls ORDER BY rowid').all() as { json: string }[]
      expect(JSON.parse(calls[0].json)).toMatchObject({ step: 1, result: '原结果' })
      expect(JSON.parse(calls[1].json)).toMatchObject({ step: null, result: '原结果' })
      expect(db.prepare('SELECT input_json FROM chat_runs WHERE id=?').get('replacement')).toMatchObject({ input_json: frozen })
      expect(db.prepare('SELECT json FROM tool_groups').get()).toMatchObject({ json: JSON.stringify(group) })
    } finally { db.close() }
  })
  it('旧请求去重后，能按原顺序和字节内容读取每次请求，删除会话只清理自己的共享图片', async () => {
    const db = fixture()
    try {
      const native = db as unknown as Database.Database
      migrateExecutions(native)
      db.exec('ALTER TABLE chat_runs ADD COLUMN speaker_id TEXT')
      db.exec(processingTables)
      const image = `data:image/png;base64,${'aB0/'.repeat(4096)}`
      const binary = 'U9+z'.repeat(4096)
      const payload = JSON.stringify({ input: ['🎨\n引号"', image, { data: binary }, image], end: '\\n' }, null, 2)
      for (const id of ['one', 'two']) {
        db.prepare('INSERT INTO sessions VALUES (?, ?)').run(id, '[]')
        db.prepare(`INSERT INTO chat_runs (id, session_id, input_json, result_json) VALUES (?, ?, '{}', '{"kind":"append"}')`).run(id, id)
        for (const n of [1, 2, 3]) db.prepare('INSERT INTO request_snapshots VALUES (?, ?, ?, ?)').run(id, n, payload, '[]')
      }
      db.exec(runSnapshotTables)
      migrateSnapshotImages(native)
      const store = new ChatStore(native, {} as ConfigFiles)
      expect(db.prepare('SELECT count(*) n FROM request_images').get()).toMatchObject({ n: 4 })
      expect(db.prepare('SELECT count(*) n FROM request_snapshots WHERE length(payload_json) < 4096').get()).toMatchObject({ n: 6 })
      expect(store.historyIndex('one', null).runs[0].sequences).toEqual([1, 2, 3])
      expect(store.requests('one')).toEqual([1, 2, 3].map(sequence => ({ sequence, payloadJson: payload, sources: [] })))
      expect(() => store.request('one', 'two', 1)).toThrow('不属于')
      store.deleteSession('one')
      expect(db.prepare('SELECT count(*) n FROM request_images').get()).toMatchObject({ n: 2 })
      expect(store.request('two', 'two', 2).payloadJson).toBe(payload)
      const pack = createSnapshotPacker()
      const first = await pack(payload)
      expect(first.images.size).toBe(2)
      expect(db.prepare('SELECT payload_json, image_refs_json FROM request_snapshots WHERE run_id=? AND sequence=1').get('two'))
        .toMatchObject({ payload_json: first.payload, image_refs_json: JSON.stringify(first.refs) })
      const next = JSON.stringify({ messages: ['🖼️', { data: binary }, image, image, { data: 'WXYZ'.repeat(4096) }] })
      const packed = await pack(next)
      expect(packed.images.size).toBe(3)
      expect(packed.refs).toHaveLength(4)
      expect(packed).toEqual(await createSnapshotPacker()(next))
    } finally { db.close() }
  })
  it('聊天轨迹读取全部运行摘要，历史请求仍只取最近 20 次', () => {
    const db = fixture()
    try {
      db.prepare('INSERT INTO sessions VALUES (?, ?)').run('session', '[]')
      migrateExecutions(db as unknown as Database.Database)
      const insert = db.prepare("INSERT INTO chat_runs (id,session_id,status,trigger,result_json,text,input_json,created_at,reply_id) VALUES (?, 'session', 'failed', 'generate', '{\"kind\":\"append\"}', '', '{}', '2026-11-15', ?)")
      for (let i = 0; i < 25; i++) insert.run(`run-${i}`, `reply-${i}`)
      db.exec('ALTER TABLE chat_runs ADD COLUMN speaker_id TEXT'); db.exec(processingTables)
      db.prepare('UPDATE chat_runs SET input_json=? WHERE id=?').run('{ "old": true }', 'run-24')
      db.prepare('INSERT INTO request_snapshots VALUES (?, ?, ?, NULL)').run('run-24', 1, '{ "original": true }')
      db.exec(runSnapshotTables)
      const store = new ChatStore(db as unknown as Database.Database, {} as ConfigFiles)
      expect(store.executions('session')).toHaveLength(25)
      expect(store.executions('session')[0].replyId).toBe('reply-0')
      const page = store.history('session', null)
      expect(page.runs).toHaveLength(20)
      expect(page.runs[0]).toMatchObject({ inputJson: '{ "old": true }', requests: [{ sequence: 1, payloadJson: '{ "original": true }', sources: null }] })
      expect(store.runInput('session', 'run-24')).toEqual({ old: true })
      expect(store.history('session', page.next).runs.map(r => r.id)).toEqual(['run-4', 'run-3', 'run-2', 'run-1', 'run-0'])
      expect(store.latestRun('session')?.id).toBe('run-24')
    } finally { db.close() }
  })
})
