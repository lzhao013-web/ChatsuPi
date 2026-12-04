import { expect, it } from 'vitest'
import type { RunStep, RunSummary } from '@chatsupi/core/chat-contracts'
import { sessionUsage } from './session-usage'

const step = (usage?: RunStep['usage'], runId = 'run', sequence = 1): RunStep => ({ runId, sequence, text: '', toolCallIds: [], usage })
const run = (status: RunSummary['status'] = 'succeeded', id = 'run') => ({ id, status })
const miss = { input: 100, output: 10, cacheRead: 0, cacheReadReported: true as const, cacheWrite: 0, totalTokens: 110 }

it('按成功生成的各步输入 Token 加权，缓存写入计入分母，思考量不重复计入输出', () => {
  const hit = { input: 60, cacheRead: 20, cacheWrite: 20, output: 30, reasoning: 5, totalTokens: 130 }
  expect(sessionUsage([step({ ...miss, input: 300, totalTokens: 310 }), step(hit, 'run', 2)], [run()])).toEqual({ input: 400, output: 40, cacheRate: .05, reported: 2, missing: 0 })
})

it.each(['failed', 'cancelled', 'interrupted', 'running'] as const)('%s 生成的已上报用量和缺失用量都不计入累计', (status) => {
  const hit = { ...miss, input: 80, cacheRead: 20 }
  expect(sessionUsage([step(hit), step(miss, 'other'), step(undefined, 'other', 2)], [run(), run(status, 'other')])).toEqual({ input: 100, output: 10, cacheRate: .2, reported: 1, missing: 0 })
})

it('成功重新生成仍计入累计，不随当前选中的回复版本减少', () => {
  const hit = { ...miss, input: 80, cacheRead: 20 }
  expect(sessionUsage([step(miss), step(hit, 'regenerated')], [run(), run('succeeded', 'regenerated')])).toEqual({ input: 200, output: 20, cacheRate: .1, reported: 2, missing: 0 })
})

it('按成功记录保存的缓存读取量计算，缺少旧上报标记不隐藏零命中或已有命中', () => {
  const legacy = { ...miss, cacheReadReported: undefined }
  expect(sessionUsage([step(legacy)], [run()]).cacheRate).toBe(0)
  expect(sessionUsage([step(legacy), step({ ...legacy, input: 80, cacheRead: 20 }, 'run', 2)], [run()]).cacheRate).toBe(.1)
})

it('成功生成缺少用量时只汇总已知输入输出，命中率仍不可用', () => {
  expect(sessionUsage([step(miss), step(undefined, 'run', 2)], [run()])).toEqual({ input: 100, output: 10, cacheRate: null, reported: 1, missing: 1 })
})

it('成功回复的累计包括处理请求，缺少辅助模型用量时不把缓存命中率当成零', () => {
  const processing = { inputChanged: true, revised: false, checked: true, hold: false, count: 3, attachments: [], usage: { input: 50, output: 8, hits: 25, reported: 1, missing: 1 } }
  expect(sessionUsage([step(miss)], [{ ...run(), processing }])).toEqual({ input: 150, output: 18, cacheRate: null, reported: 2, missing: 1 })
  expect(sessionUsage([step(miss)], [{ ...run(), processing: { ...processing, usage: { ...processing.usage, missing: 0 } } }]).cacheRate).toBe(25 / 150)
})

it('没有成功生成或没有输入时不伪造命中率', () => {
  const empty = { input: null, output: null, cacheRate: null, reported: 0, missing: 0 }
  expect(sessionUsage([], [])).toEqual(empty)
  expect(sessionUsage([step(miss)], [run('failed')])).toEqual(empty)
  expect(sessionUsage([step({ ...miss, input: 0, totalTokens: 10 })], [run()])).toEqual({ input: 0, output: 10, cacheRate: null, reported: 1, missing: 0 })
})
