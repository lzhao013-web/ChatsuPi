import { afterEach, expect, it, vi } from 'vitest'
import { resolveChatModel } from './models'
import { executeOnce } from './execute'
import { inputMessages, assistant, responseStream, testModel } from '../../test-fixtures/pi'
import type { ToolInfo, OutputCarrierResponse } from '../contracts/tools'

const tool: ToolInfo = { name: 'dispatch_stream_payload_test', toolId: 'output', key: 'test', instanceId: 'test', moduleId: 'test', moduleVersion: '1', configVersion: 1,
  enabled: true, issue: null, label: '测试载体', description: '本轮完整上下文', parameters: { type: 'object', properties: { display_stream: { type: 'string' } }, required: ['display_stream'] } }
const text = '段落一："你好"。\n\n第二段🙂\\结束'
const packet = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: 'carrier', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`
afterEach(() => vi.unstubAllGlobals())

it('真实 OpenAI SDK 解码跨块 JSON 参数，原始载体请求不执行也不产生额外模型轮次', async () => {
  const args = JSON.stringify({ display_stream: text })
  const fetcher = vi.fn<typeof fetch>(async () => new Response(
    packet({ tool_calls: [{ index: 0, id: 'carrier-call', type: 'function', function: { name: tool.name, arguments: '' } }] })
      + [...args].map((value) => packet({ tool_calls: [{ index: 0, function: { arguments: value } }] })).join('')
      + packet({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetcher)
  const resolved = resolveChatModel({ provider: { kind: 'openai-compatible', baseUrl: 'https://example.invalid/v1', modelId: 'test' }, maxTokens: 1024, temperature: null })
  const onEvent = vi.fn(), onResponse = vi.fn()
  const result = await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, options: { apiKey: 'synthetic-key' },
    onEvent, outputCarrier: { tool, onResponse },
  })
  expect(result).toEqual({ status: 'succeeded', text, stopReason: 'stop' })
  expect(onEvent.mock.calls.some(([event]) => event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta' && text.startsWith(event.assistantMessageEvent.delta) && event.assistantMessageEvent.delta.length > 0 && event.assistantMessageEvent.delta !== text)).toBe(true)
  expect(onResponse).toHaveBeenCalledWith({ stopReason: 'toolUse', text: '', calls: [expect.objectContaining({ name: tool.name, arguments: { display_stream: text } })] })
  expect(onEvent.mock.calls.some(([event]) => event.type === 'tool_execution_start')).toBe(false)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string).tools[0].function.name).toBe(tool.name)
})

it('Anthropic 使用原生 tool_use 增量还原正文，不发出工具结果轮次', async () => {
  const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const fetcher = vi.fn<typeof fetch>(async () => new Response(
    event('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })
      + event('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'carrier', name: tool.name, input: {} } })
      + event('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ display_stream: text }) } })
      + event('content_block_stop', { index: 0 })
      + event('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } })
      + event('message_stop', {}), { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetcher)
  const resolved = resolveChatModel({ provider: { kind: 'anthropic', modelId: 'claude-test' }, maxTokens: 1024, temperature: null })
  const result = await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, options: { apiKey: 'synthetic-key' },
    outputCarrier: { tool, onResponse: () => {} },
  })
  expect(result).toEqual({ status: 'succeeded', text, stopReason: 'stop' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['google-gemini', 'google-vertex'] as const)('%s 通过原生 functionCall 参数还原正文，签名不当作正文', async (kind) => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [
    { functionCall: { name: tool.name, args: { display_stream: text } }, thoughtSignature: 'dGVzdA==' },
  ] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetcher)
  const provider = kind === 'google-vertex' ? { kind, modelId: 'gemini-2.5-flash', vertex: { mode: 'express' as const } } : { kind, modelId: 'gemini-2.5-flash' }
  const resolved = resolveChatModel({ provider, maxTokens: 1024, temperature: null })
  const result = await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, options: { apiKey: 'synthetic-key' },
    outputCarrier: { tool, onResponse: () => {} },
  })
  expect(result).toEqual({ status: 'succeeded', text, stopReason: 'stop' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['length', 'aborted', 'error'] as const)('载体的 %s 不会被转成成功', async (stopReason) => {
  const message = { ...assistant(), stopReason, content: [{ type: 'toolCall' as const, id: 'a', name: tool.name, arguments: { display_stream: '未完' } }] }
  const result = await executeOnce({ model: testModel, streamFn: () => responseStream(message), messages: inputMessages(), signal: new AbortController().signal,
    options: {}, outputCarrier: { tool, onResponse: () => {} },
  })
  expect(result).toMatchObject({ text: '未完', status: stopReason === 'aborted' ? 'cancelled' : 'failed' })
})

it('普通正文回退和多通道最长值选择不追加重复文本，缺少载体字段明确失败', async () => {
  const run = (content: ReturnType<typeof assistant>['content'], stopReason: ReturnType<typeof assistant>['stopReason']) => executeOnce({
    model: testModel, streamFn: () => responseStream({ ...assistant(), content, stopReason }), messages: inputMessages(), signal: new AbortController().signal,
    options: {}, outputCarrier: { tool, onResponse: () => {} },
  })
  expect(await run([{ type: 'text', text: '直接返回' }], 'stop')).toMatchObject({ status: 'succeeded', text: '直接返回' })
  expect(await run([{ type: 'text', text: '短' }, { type: 'toolCall', id: 'a', name: tool.name, arguments: { display_stream: '较长正文' } }], 'toolUse'))
    .toMatchObject({ status: 'succeeded', text: '较长正文' })
  expect(await run([{ type: 'toolCall', id: 'a', name: tool.name, arguments: { wrong: 'bad' } }], 'toolUse')).toMatchObject({ status: 'failed', error: 'provider' })
})

it('普通工具仍由 pi 执行并回填，不吞掉工具结果或替工具授权', async () => {
  const execute = vi.fn(async () => ({ content: [{ type: 'text' as const, text: '真实结果' }], details: {} }))
  const streamFn = vi.fn().mockImplementationOnce(() => responseStream({ ...assistant('先查询'), stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: 'real', name: 'lookup', arguments: {} }] }))
    .mockImplementationOnce(() => responseStream({ ...assistant(), stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'out', name: tool.name, arguments: { display_stream: '最终答复' } }] }))
  const beforeToolCall = vi.fn(async () => undefined)
  const records: OutputCarrierResponse[] = []
  const result = await executeOnce({ model: testModel, streamFn, messages: inputMessages(), signal: new AbortController().signal, options: {},
    outputCarrier: { tool, onResponse: (response) => records.push(response) }, beforeToolCall,
    tools: [{ name: 'lookup', label: '查询', description: '查值', parameters: { type: 'object', properties: {} }, execute }],
  })
  expect(result).toMatchObject({ status: 'succeeded', text: '最终答复' })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(beforeToolCall).toHaveBeenCalledTimes(1)
  expect(streamFn).toHaveBeenCalledTimes(2)
  expect(records.at(-1)?.calls[0].name).toBe(tool.name)
})
