import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { ChatStore } from './chat-store'
import { createSnapshotPacker } from './run-snapshots'

it('大输入按原文还原，前处理只替换编译结果，终态后不能继续改写', async () => {
  const { db, configs, sessionId } = await createHarness()
  const store = new ChatStore(db, configs)
  const input = { text: '换行\n引号"🌏'.repeat(30000), compiled: {} }
  const original = JSON.stringify(input, null, 2)
  store.beginRun('run', sessionId, { trigger: 'generate', result: { kind: 'append' }, retriedRunId: null }, input, 'reply', null, store.session(sessionId).entityId)
  expect(store.inputJson(sessionId, 'run')).toBe(original)
  expect(db.prepare('SELECT octet_length(input_json) FROM run_inputs').pluck().get()).toBeLessThan(Buffer.byteLength(original))
  const compiled = { items: [], order: [], bindings: [], variableErrors: [], macroVariables: {}, messages: [], mapping: [], replacedToolGroupIds: [] }
  store.freezeProcessedContext('run', compiled)
  db.exec("UPDATE chat_runs SET status='succeeded'")
  store.freezeProcessedContext('run', { ...compiled, macroVariables: { later: 'later' } })
  expect(store.runInput(sessionId, 'run')).toEqual({ ...input, compiled })
  expect(() => store.inputJson('other', 'run')).toThrow('找不到本会话的运行输入')
})

it('混读旧请求与压缩快照，图片按原始位置回填，来源和 JSON 空白保持不变', async () => {
  const { db, configs, sessionId } = await createHarness()
  const store = new ChatStore(db, configs)
  store.beginRun('run', sessionId, { trigger: 'generate', result: { kind: 'append' }, retriedRunId: null }, {}, 'reply', null, store.session(sessionId).entityId)
  const legacy = '{ "history": true }'
  db.prepare('INSERT INTO request_snapshots (run_id, sequence, payload_json) VALUES (?, ?, ?)').run('run', 1, legacy)
  const text = '第一行\n第二行 "🎨"'.repeat(4000)
  const image = `data:image/png;base64,${'abCD'.repeat(4096)}`
  const payloadJson = JSON.stringify({ messages: [text, image, text, image] }, null, 2)
  const sources = Array.from({ length: 300 }, (_, i) => ({ id: `message-${i}`, kind: 'history' as const, title: '对话', origin: '聊天消息', locations: [{ path: ['messages', i] }] }))
  store.snapshot('run', 2, await createSnapshotPacker()(payloadJson), sources)
  store.snapshot('run', 3, JSON.stringify({ text }), [])
  store.snapshot('run', 4, legacy, sources)
  const bytes = db.prepare('SELECT octet_length(payload_json) AS body, octet_length(sources_json) AS sources FROM request_snapshots WHERE sequence=2').get() as { body: number; sources: number }
  expect(bytes.body).toBeLessThan(Buffer.byteLength(text))
  expect(bytes.sources).toBeLessThan(Buffer.byteLength(JSON.stringify(sources)))
  expect(store.request(sessionId, 'run', 2)).toEqual({ sequence: 2, payloadJson, sources })
  expect(store.requests('run')).toEqual([
    { sequence: 1, payloadJson: legacy, sources: null }, { sequence: 2, payloadJson, sources },
    { sequence: 3, payloadJson: JSON.stringify({ text }), sources: [] }, { sequence: 4, payloadJson: legacy, sources },
  ])
})
