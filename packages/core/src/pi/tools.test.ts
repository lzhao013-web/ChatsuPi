import { describe, expect, it, vi } from 'vitest'
import type { AgentTool, StreamFn } from '@earendil-works/pi-agent-core'
import { turnParameters } from './tool-turn'
import { executeOnce } from './execute'
import { assistant, inputMessages, responseStream, testModel } from '../../test-fixtures/pi'

function call(id: string, name = 'test_tool') {
  const message = assistant('')
  message.content = [{ type: 'toolCall', id, name, arguments: { value: 'input' } }]; message.stopReason = 'toolUse'
  return message
}
function tool(execute = vi.fn<AgentTool['execute']>(async () => ({ content: [{ type: 'text', text: 'RESULT' }], details: undefined }))): AgentTool {
  return { name: 'test_tool', label: '工具', description: 'test', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false }, execute }
}
describe('pi 原生工具循环', () => {
  it('工具结果原生回填，最终回答不是第一条中间文本', async () => {
    const input = inputMessages(), frozen = structuredClone(input), execute = vi.fn<AgentTool['execute']>(async () => ({ content: [{ type: 'text', text: 'RESULT' }], details: undefined }))
    const events: string[] = []
    const stream = vi.fn<StreamFn>((_model, context) => {
      if (context.messages.some((message) => message.role === 'toolResult')) {
        expect(context.messages.filter((message) => message.role === 'user')).toHaveLength(1)
        expect(JSON.stringify(context.messages)).toContain('RESULT')
        return responseStream(assistant('最终回答'))
      }
      return responseStream(call('id-1'))
    })
    const result = await executeOnce({ model: testModel, messages: input, signal: new AbortController().signal, options: {}, streamFn: stream, onText: () => {}, tools: [tool(execute)], onEvent: (event) => { events.push(event.type) } })
    expect(result).toMatchObject({ status: 'succeeded', text: '最终回答' }); expect(execute).toHaveBeenCalledTimes(1); expect(stream).toHaveBeenCalledTimes(2)
    expect(input).toEqual(frozen); expect(events).toContain('tool_execution_end')
  })
  it.each([true, false])('工具收尾只看末个调用的信号，且整批必须成功：拒绝第一项 %s', async (denyFirst) => {
    const batch = call('first')
    batch.content.push({ type: 'toolCall', id: 'last', name: 'test_tool', arguments: { value: 'input', end_turn: true } })
    const entry = tool(); entry.parameters = turnParameters(entry.parameters)
    const stream = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(batch)).mockReturnValueOnce(responseStream(assistant('第一项未获准。')))
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {}, streamFn: stream,
      onText: () => {}, tools: [entry], beforeToolCall: async ({ toolCall }) => denyFirst && toolCall.id === 'first' ? { block: true, reason: '未批准' } : undefined })
    expect(stream).toHaveBeenCalledTimes(denyFirst ? 2 : 1)
    expect(entry.execute).toHaveBeenCalledTimes(denyFirst ? 1 : 2)
    expect(result).toEqual(denyFirst ? { status: 'succeeded', text: '第一项未获准。', stopReason: 'stop' } : { status: 'succeeded', text: '', stopReason: 'toolUse' })
  })
  it('长度触顶时不执行被截断的工具调用，也不发起下一轮请求', async () => {
    const entry = tool(), message = call('truncated')
    message.stopReason = 'length'
    message.content.unshift({ type: 'text', text: '未完成正文' })
    const stream = vi.fn<StreamFn>(() => responseStream(message))
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn: stream, onText: () => {}, tools: [entry] })
    expect(result).toEqual({ status: 'failed', error: 'output-limit', text: '未完成正文' })
    expect(entry.execute).not.toHaveBeenCalled()
    expect(stream).toHaveBeenCalledTimes(1)
  })
  it('拒绝授权不执行，可由模型解释拒绝结果', async () => {
    let count = 0
    const entry = tool(), stream = vi.fn<StreamFn>(() => responseStream(++count === 1 ? call('deny') : assistant('无法执行')))
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn: stream, onText: () => {}, tools: [entry], beforeToolCall: async () => ({ block: true, reason: '用户拒绝' }) })
    expect(entry.execute).not.toHaveBeenCalled(); expect(result.status).toBe('succeeded')
  })
  it('显式请求预算阻止超额请求，计数不包含被阻止的请求', async () => {
    let count = 0
    const entry = tool(), stream = vi.fn<StreamFn>(() => responseStream(call(`id-${++count}`)))
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {}, streamFn: stream, onText: () => {}, tools: [entry], budget: { requests: 3 } })
    expect(result).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'requests', used: 3, maximum: 3 } })
    expect(stream).toHaveBeenCalledTimes(3)
  })
  it('同一批次超出调用上限的工具不执行', async () => {
    const entry = tool(), message = call('batch')
    message.content = Array.from({ length: 20 }, (_, i) => ({ type: 'toolCall', id: `id-${i}`, name: 'test_tool', arguments: { value: 'v' } }))
    const onEvent = vi.fn()
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {}, streamFn: () => responseStream(message), onText: () => {}, tools: [entry], onEvent, budget: { calls: 2 } })
    expect(result).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'calls', used: 2, maximum: 2 } })
    expect(entry.execute).toHaveBeenCalledTimes(2)
    expect(onEvent.mock.calls.filter(([event]) => event.type === 'tool_execution_start')).toHaveLength(2)
  })
})
