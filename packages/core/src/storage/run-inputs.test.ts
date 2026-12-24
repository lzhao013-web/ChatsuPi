import { expect, it } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { ChatStore } from './chat-store'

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
