import { expect, it } from 'vitest'
import type { RunStep } from '@chatsupi/core/chat-contracts'
import { sessionUsage } from './session-usage'

const step = (usage?: RunStep['usage']): RunStep => ({ runId: 'run', sequence: 1, text: '', toolCallIds: [], usage })
const miss = { input: 100, output: 10, cacheRead: 0, cacheReadReported: true as const, cacheWrite: 0, totalTokens: 110 }

it('按输入 Token 加权，缓存写入计入分母，思考量不重复计入输出', () => {
  const hit = { input: 60, cacheRead: 20, cacheWrite: 20, output: 30, reasoning: 5, totalTokens: 130 }
  expect(sessionUsage([step({ ...miss, input: 300, totalTokens: 310 }), step(hit)])).toEqual({ input: 400, output: 40, cacheRate: .05, reported: 2, missing: 0 })
})

it('区分零命中、缺少缓存明细、部分请求上报和没有请求', () => {
  expect(sessionUsage([step(miss)]).cacheRate).toBe(0)
  expect(sessionUsage([step({ ...miss, cacheReadReported: undefined })]).cacheRate).toBeNull()
  expect(sessionUsage([step(miss), step()])).toEqual({ input: 100, output: 10, cacheRate: null, reported: 1, missing: 1 })
  expect(sessionUsage([])).toEqual({ input: null, output: null, cacheRate: null, reported: 0, missing: 0 })
})
