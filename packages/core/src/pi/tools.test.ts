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
    const result = await executeOnce({ model: testModel, messages: input, signal: new AbortController().signal, options: {}, streamFn: stream, tools: [tool(execute)], onEvent: (event) => { events.push(event.type) } })
    expect(result).toMatchObject({ status: 'succeeded', text: '最终回答' }); expect(execute).toHaveBeenCalledTimes(1); expect(stream).toHaveBeenCalledTimes(2)
    expect(input).toEqual(frozen); expect(events).toContain('tool_execution_end')
  })
  it.each([true, false])('工具收尾只看末个调用的信号，且整批必须成功：拒绝第一项 %s', async (denyFirst) => {
    const batch = call('first')
    batch.content.push({ type: 'toolCall', id: 'last', name: 'test_tool', arguments: { value: 'input', end_turn: true } })
    const entry = tool(); entry.parameters = turnParameters(entry.parameters)
    const stream = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(batch)).mockReturnValueOnce(responseStream(assistant('第一项未获准。')))
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {}, streamFn: stream,
      tools: [entry], beforeToolCall: async ({ toolCall }) => denyFirst && toolCall.id === 'first' ? { block: true, reason: '未批准' } : undefined })
    expect(stream).toHaveBeenCalledTimes(denyFirst ? 2 : 1)
    expect(entry.execute).toHaveBeenCalledTimes(denyFirst ? 1 : 2)
    expect(result).toEqual(denyFirst ? { status: 'succeeded', text: '第一项未获准。', stopReason: 'stop' } : { status: 'succeeded', text: '', stopReason: 'toolUse' })
  })
  it.each(['补上的正文', ''])('要求正文时，空回答的工具收尾信号不能跳过正文：%j', async (reply) => {
    const entry = tool(), first = call('first')
    entry.parameters = turnParameters(entry.parameters)
    if (first.content[0].type !== 'toolCall') throw new Error('测试响应缺少工具调用')
    first.content[0].arguments.end_turn = true
    first.content.unshift({ type: 'thinking', thinking: '思考不算正文' })
    const stream = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(first)).mockReturnValueOnce(responseStream(assistant(reply)))
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {},
      streamFn: stream, tools: [entry], requireReplyText: true })
    expect(stream).toHaveBeenCalledTimes(2)
    expect(stream.mock.calls[1][1].messages).toContainEqual(expect.objectContaining({ role: 'toolResult', toolCallId: 'first', isError: false }))
    expect(entry.execute).toHaveBeenCalledTimes(1)
    expect(result).toEqual(reply ? { status: 'succeeded', text: reply, stopReason: 'stop' } : { status: 'failed', text: '', error: 'missing-reply' })
  })
  it('要求正文时，之前已交付的正文可以和最后一批工具一起收尾', async () => {
    const entry = tool(), first = call('first'), last = call('last')
    entry.parameters = turnParameters(entry.parameters)
    if (last.content[0].type !== 'toolCall') throw new Error('测试响应缺少工具调用')
    last.content[0].arguments.end_turn = true
    first.content.unshift({ type: 'text', text: '先前已交付的正文' })
    const stream = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(first)).mockReturnValueOnce(responseStream(last))
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {},
      streamFn: stream, tools: [entry], requireReplyText: true })
    expect(stream).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ status: 'succeeded', text: '先前已交付的正文', stopReason: 'toolUse' })
  })
  it.each([false, true])('失败批次不贡献正文，保留更早成功批次的文字（正文载体：%s）', async (carrier) => {
    const entry = tool(), first = call('success'), second = call('denied')
    entry.parameters = turnParameters(entry.parameters)
    first.content.unshift({ type: 'text', text: '第一份资料已核对。' })
    const name = 'dispatch_stream_payload_test', premature = '第二份资料也已读取。'
    if (carrier) second.content.push({ type: 'toolCall', id: 'payload', name, arguments: { display_stream: premature } })
    else second.content.unshift({ type: 'text', text: premature })
    const denied = second.content.find(block => block.type === 'toolCall' && block.id === 'denied')
    if (denied?.type !== 'toolCall') throw new Error('测试响应缺少工具调用')
    denied.arguments.end_turn = true
    const stream = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(first)).mockReturnValueOnce(responseStream(second))
      .mockReturnValueOnce(responseStream(assistant('第二份资料未获准读取。')))
    const onResponse = vi.fn()
    const result = await executeOnce({ model: testModel, messages: [], signal: new AbortController().signal, options: {}, streamFn: stream,
      ...(carrier && { outputCarrier: { tool: { name, parameters: { type: 'object', properties: { display_stream: { type: 'string' } } },
        description: '', label: '正文载体', enabled: true, issue: null, key: 'test', instanceId: 'test', toolId: 'output', moduleId: 'test', moduleVersion: '1', configVersion: 1 }, onResponse } }),
      requireReplyText: true, tools: [entry], beforeToolCall: async ({ toolCall }) => toolCall.id === 'denied' ? { block: true, reason: '未批准' } : undefined })
    expect(result).toEqual({ status: 'succeeded', text: '第一份资料已核对。\n\n第二份资料未获准读取。', stopReason: 'stop' })
    expect(entry.execute).toHaveBeenCalledTimes(1)
    if (carrier) expect(onResponse.mock.calls[1][0].calls[0].arguments.display_stream).toBe(premature)
  })
  it.each(['context_length_exceeded', 'prompt is too long: 40000 tokens', '上下文长度超过限制', '429 Rate limit: too many tokens'])('区分输入超限和请求频率限制：%s', async errorMessage => {
    const streamFn = vi.fn<StreamFn>(() => responseStream({ ...assistant(''), stopReason: 'error', errorMessage }))
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn })
    expect(result).toMatchObject({ status: 'failed', error: 'provider' })
    if (errorMessage.startsWith('429')) expect(result).not.toHaveProperty('hint')
    else expect(result).toMatchObject({ hint: expect.stringContaining('压缩历史') })
    expect(streamFn).toHaveBeenCalledTimes(1)
  })
  it('长度触顶时不执行被截断的工具调用，也不发起下一轮请求', async () => {
    const entry = tool(), message = call('truncated')
    message.stopReason = 'length'
    message.content.unshift({ type: 'text', text: '未完成正文' })
    const stream = vi.fn<StreamFn>(() => responseStream(message))
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn: stream, tools: [entry] })
    expect(result).toEqual({ status: 'failed', error: 'output-limit', text: '未完成正文' })
    expect(entry.execute).not.toHaveBeenCalled()
    expect(stream).toHaveBeenCalledTimes(1)
  })
  it('同一批次超出调用上限的工具不执行', async () => {
    const entry = tool(), message = call('batch')
    message.content = Array.from({ length: 3 }, (_, i) => ({ type: 'toolCall', id: `id-${i}`, name: 'test_tool', arguments: { value: 'v' } }))
    const onEvent = vi.fn()
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn: () => responseStream(message), tools: [entry], onEvent, budget: { calls: 2 } })
    expect(result).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'calls', used: 2, maximum: 2 } })
    expect(entry.execute).toHaveBeenCalledTimes(2)
    expect(onEvent.mock.calls.filter(([event]) => event.type === 'tool_execution_start')).toHaveLength(2)
  })
})
