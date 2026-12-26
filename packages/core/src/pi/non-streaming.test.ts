import { expect, it, vi } from 'vitest'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { inputMessages } from '../../test-fixtures/pi'
import type { ModelSettings, ProviderSettings } from '../contracts/model'
import { reportedCacheRead } from './cache-read'
import { executeOnce, type ModelFailureDiagnostic } from './execute'
import { withNonStreaming } from './non-streaming'
import { resolveChatModel } from './models'

const compatible: ProviderSettings = { kind: 'openai-compatible', modelId: 'gateway-model', baseUrl: 'http://127.0.0.1:8080/v1' }
const google = (tool: boolean) => ({ responseId: 'reply', candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: tool
  ? [{ functionCall: { id: 'call-1', name: 'lookup', args: { query: '天气' } }, thoughtSignature: 's' }]
  : [{ thought: true, text: '已检查' }, { text: '完整回复' }] } }], usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 3, cachedContentTokenCount: 2, totalTokenCount: 9 } })
const cases = [
  { provider: compatible, path: '/v1/chat/completions', streamingFlag: true, toolResult: '"role":"tool"', response: (tool: boolean) => ({
    id: 'reply', model: 'gateway-model', choices: [{ index: 0, finish_reason: tool ? 'tool_calls' : 'stop', message: tool
      ? { role: 'assistant', tool_calls: [{ type: 'function', id: 'call-1', function: { name: 'lookup', arguments: '{"query":"天气"}' } }] }
      : { role: 'assistant', reasoning_content: '已检查', content: '完整回复' } }],
    usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9, prompt_tokens_details: { cached_tokens: 2 } },
  }) },
  { provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, path: '/v1/messages', streamingFlag: true, toolResult: '"type":"tool_result"', response: (tool: boolean) => ({
    type: 'message', id: 'reply', model: 'claude-sonnet-4-6', stop_reason: tool ? 'tool_use' : 'end_turn', content: tool
      ? [{ type: 'tool_use', id: 'call-1', name: 'lookup', input: { query: '天气' } }]
      : [{ type: 'thinking', thinking: '已检查', signature: 's' }, { type: 'text', text: '完整回复' }],
    usage: { input_tokens: 4, output_tokens: 3, cache_read_input_tokens: 2 },
  }) },
  { provider: { kind: 'chatgpt-subscription', modelId: 'gpt-5.5' }, path: '/v1/responses', streamingFlag: true, toolResult: '"type":"function_call_output"', response: (tool: boolean) => ({
    id: 'reply', status: 'completed', output: tool
      ? [{ type: 'function_call', id: 'fc_1', call_id: 'call-1', name: 'lookup', arguments: '{"query":"天气"}' }]
      : [{ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: '已检查' }] }, { type: 'message', id: 'msg_1', content: [{ type: 'output_text', text: '完整回复' }] }],
    usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9, input_tokens_details: { cached_tokens: 2 } },
  }) },
  { provider: { kind: 'google-gemini', modelId: 'gemini-3-flash-preview' }, path: '/v1beta/models/gemini-3-flash-preview:generateContent', streamingFlag: false, toolResult: '"functionResponse"', response: google },
  { provider: { kind: 'google-vertex', modelId: 'gemini-3-flash-preview', vertex: { mode: 'express' } }, path: '/v1/publishers/google/models/gemini-3-flash-preview:generateContent', streamingFlag: false, toolResult: '"functionResponse"', response: google },
] satisfies { provider: ProviderSettings; path: string; streamingFlag: boolean; toolResult: string; response: (tool: boolean) => object }[]

function settings(provider: ProviderSettings = compatible): ModelSettings {
  return { provider, requestMode: 'non-streaming', maxTokens: provider.kind === 'chatgpt-subscription' ? null : 256, temperature: null }
}

it.each(cases)('$provider.kind 发出非流式请求，完整保留工具参数、用量和公开思考', async ({ provider, path, streamingFlag, toolResult, response }) => {
  const requests: { url: URL; body: Record<string, unknown> }[] = []
  const snapshots: unknown[] = []
  const caches: (boolean | undefined)[] = []
  const snapshotObserver = (payload: unknown) => { snapshots.push(structuredClone(payload)) }
  const mock = vi.fn<typeof fetch>(async (input, init) => {
    requests.push({ url: new URL(String(input)), body: JSON.parse(init!.body as string) })
    expect(new Headers(init?.headers).get('accept')).toBe('application/json')
    return Response.json(response(requests.length === 1))
  })
  const execute = vi.fn<AgentTool['execute']>(async () => ({ content: [{ type: 'text', text: '工具结果' }], details: {} }))
  const tools: AgentTool[] = [{ name: 'lookup', label: '查询', description: '测试查询', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, execute }]
  const onEvent = vi.fn(), onFailure = vi.fn()
  const modelSettings = settings(provider)
  const result = await executeOnce({ ...resolveChatModel(modelSettings), messages: inputMessages(), signal: new AbortController().signal, tools, onEvent, onFailure,
    options: { apiKey: 'synthetic-key', fetch: mock, onPayload: snapshotObserver,
      onProviderStreamEvent: (chunk, model) => { caches.push(reportedCacheRead(model.api, chunk)) },
    },
  })
  expect(onFailure).not.toHaveBeenCalled()
  expect(result).toEqual({ status: 'succeeded', text: '完整回复', stopReason: 'stop' })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0][1]).toEqual({ query: '天气' })
  expect(requests).toHaveLength(2)
  expect(requests.map(({ url }) => url.pathname)).toEqual([path, path])
  expect(snapshots).toEqual(requests.map(({ body }) => body))
  for (const { url, body } of requests) {
    expect(url.searchParams.has('alt')).toBe(false)
    expect(body.stream).toBe(streamingFlag ? false : undefined)
    expect(body).not.toHaveProperty('stream_options')
  }
  expect(JSON.stringify(requests[1].body)).toContain(toolResult)
  expect(JSON.stringify(requests[1].body)).toContain('工具结果')
  expect(caches).toContain(true)
  expect(onEvent.mock.calls.some(([event]) => event.type === 'message_update')).toBe(false)
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message_end', message: expect.objectContaining({
    usage: expect.objectContaining({ cacheRead: 2, output: 3 }),
    content: expect.arrayContaining([expect.objectContaining({ type: 'thinking', thinking: '已检查' })]),
  }) }), expect.any(Number))
})

it.each([
  ['text/event-stream; charset=utf-8', 200, 'data: [DONE]\n\n', '仍返回了事件流'],
  ['application/json', 200, '{"unexpected":true}', '未返回当前协议所需的完整 JSON'],
  ['application/json', 200, '{"choices":[{"message":{},"finish_reason":"stop"}]}', '未返回当前协议所需的完整 JSON'],
  ['application/json', 200, '{malformed', '未返回当前协议所需的完整 JSON'],
])('非流式收到 %s（HTTP %i）的不合约响应，不回退也不重发', async (type, status, body, hint) => {
  const transport = vi.fn<typeof fetch>(async () => new Response(body, { status, headers: { 'content-type': type } }))
  const diagnostics: ModelFailureDiagnostic[] = []
  const result = await executeOnce({ ...resolveChatModel(settings()), messages: inputMessages(), signal: new AbortController().signal,
    onFailure: (failure) => diagnostics.push(failure), options: { apiKey: 'synthetic-key', fetch: transport },
  })
  expect(result).toMatchObject({ status: 'failed', error: 'provider', hint: expect.stringContaining(hint) })
  expect(diagnostics[0]?.stopReason).toBeUndefined()
  expect(transport).toHaveBeenCalledTimes(1)
})

it.each(cases)('$provider.kind 的 HTTP 200 错误结构保留真实诊断，不建议切回流式', async ({ provider }) => {
  const transport = vi.fn<typeof fetch>(async () => Response.json({ error: { code: 429, type: 'quota', message: 'synthetic quota detail' } }))
  const onFailure = vi.fn()
  const result = await executeOnce({ ...resolveChatModel(settings(provider)), messages: inputMessages(), signal: new AbortController().signal, onFailure,
    options: { apiKey: 'synthetic-key', fetch: transport },
  })
  expect(result).toEqual({ status: 'failed', text: '', error: 'provider' })
  expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('synthetic quota detail'), stopReason: provider.kind === 'chatgpt-subscription' ? 'failed' : undefined }))
  expect(transport).toHaveBeenCalledTimes(1)
})

it.each([
  [401, { error: { message: 'synthetic auth detail' } }, 'synthetic auth detail'],
  [201, { unexpected: true }, 'HTTP 201'],
])('HTTP %i 的错误或意外响应不触发切回流式的提示', async (status, body, detail) => {
  const onFailure = vi.fn()
  const result = await executeOnce({ ...resolveChatModel(settings()), messages: inputMessages(), signal: new AbortController().signal, onFailure,
    options: { apiKey: 'synthetic-key', fetch: async () => Response.json(body, { status }) },
  })
  expect(result).toEqual({ status: 'failed', text: '', error: 'provider', ...(status === 401 && { hint: expect.stringMatching(/HTTP 401.*认证失败/) }) })
  expect(JSON.stringify(result)).not.toContain(detail)
  expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining(detail), stopReason: undefined }))
})

it.each([
  [{ candidates: [], promptFeedback: { blockReason: 'SAFETY' } }, 'prompt blocked: SAFETY'],
  [{ promptFeedback: { blockReason: 'SAFETY' } }, 'prompt blocked: SAFETY'],
  [{ responseId: 'reply', usageMetadata: { promptTokenCount: 4, totalTokenCount: 4 } }, 'without a finish reason'],
])('Google 无候选响应交由 SDK 判断，不误报协议错误', async (body, detail) => {
  const onFailure = vi.fn()
  const result = await executeOnce({ ...resolveChatModel(settings({ kind: 'google-gemini', modelId: 'gemini-3-flash-preview' })),
    messages: inputMessages(), signal: new AbortController().signal, onFailure,
    options: { apiKey: 'synthetic-key', fetch: async () => Response.json(body) },
  })
  expect(result).toEqual({ status: 'failed', text: '', error: 'provider' })
  expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining(detail) }))
})

it.each([true, false])('非流式思考记录保留分段和仅含签名的条目，包含公开思考：%s', async (publicThinking) => {
  const details = [
    { type: 'reasoning.text', id: 'segment-1', index: 0, text: 'first', signature: 'sig-one' },
    { type: 'reasoning.text', id: 'segment-2', index: 1, text: 'second', signature: 'sig-two' },
    { type: 'reasoning.summary', id: 'summary-1', index: 2, summary: 'first summary' },
    { type: 'reasoning.summary', id: 'summary-2', index: 3, summary: 'second summary' },
    { type: 'reasoning.encrypted', id: 'signed-3', index: 4, data: 'opaque' },
  ]
  const signatureOnly = { type: 'reasoning.text', id: 'signed-4', index: 5, signature: 'sig-only' }
  const replayDetails = [...details, { ...signatureOnly, text: '' }]
  let round = 0
  const onProviderStreamEvent = vi.fn()
  const onEvent = vi.fn()
  const transport = vi.fn<typeof fetch>(async (_input, init) => {
    if (++round === 1) return Response.json({ id: 'reply', extension: '不属于分块协议', choices: [{ index: 0, finish_reason: 'tool_calls',
      message: { role: 'assistant', reasoning_details: [...details, signatureOnly], ...(publicThinking ? { reasoning_content: '公开思考' } : {}),
        extension: '不属于增量协议', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
      },
    }] })
    const body = JSON.parse(String(init?.body))
    expect(body.messages.find((message: { tool_calls?: unknown[] }) => message.tool_calls)?.reasoning_details).toEqual(replayDetails)
    return Response.json({ id: 'final', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '完成' } }] })
  })
  const result = await executeOnce({ ...resolveChatModel(settings()), messages: inputMessages(), signal: new AbortController().signal, onEvent,
    tools: [{ name: 'lookup', label: '查询', description: '测试查询', parameters: { type: 'object' }, execute: async () => ({ content: [{ type: 'text', text: '结果' }], details: null }) }],
    options: { apiKey: 'synthetic-key', fetch: transport, onProviderStreamEvent },
  })
  expect(result).toEqual({ status: 'succeeded', text: '完成', stopReason: 'stop' })
  const chunk = onProviderStreamEvent.mock.calls[0][0]
  expect(chunk).not.toHaveProperty('extension')
  expect(chunk.choices[0]).not.toHaveProperty('message')
  expect(chunk.choices[0].delta).not.toHaveProperty('extension')
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message_end', message: expect.objectContaining({ content: expect.arrayContaining([
    expect.objectContaining({ type: 'thinking', thinking: publicThinking ? '公开思考' : '', thinkingSignature: JSON.stringify(replayDetails) }),
  ]) }) }), expect.any(Number))
})

it('非流式立即返回可消费的流，适配器初始化失败也能结束', async () => {
  const { model } = resolveChatModel(settings())
  let fail!: (reason: Error) => void
  const source = new Promise<never>((_resolve, reject) => { fail = reject })
  const stream = withNonStreaming(model.api, () => source)(model, normalizeContext({ messages: inputMessages() }))
  expect(stream).toBeInstanceOf(AssistantMessageEventStream)
  fail(new Error('synthetic setup failure'))
  await expect((await stream).result()).resolves.toMatchObject({ stopReason: 'error', errorMessage: 'synthetic setup failure' })
})

it('等待非流式完整正文时可停止，不生成部分回复', async () => {
  const controller = new AbortController()
  let begin!: () => void
  const reading = new Promise<void>((resolve) => { begin = resolve })
  const transport = vi.fn<typeof fetch>(async (_input, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"choices":['))
      const signal = init!.signal!
      signal.addEventListener('abort', () => stream.error(signal.reason), { once: true })
      begin()
    },
  }), { headers: { 'content-type': 'application/json' } }))
  const onEvent = vi.fn()
  const pending = executeOnce({ ...resolveChatModel(settings()), messages: inputMessages(), signal: controller.signal, onEvent,
    options: { apiKey: 'synthetic-key', fetch: transport },
  })
  await reading
  expect(onEvent.mock.calls.some(([event]) => event.type === 'message_update')).toBe(false)
  controller.abort()
  expect(await pending).toEqual({ status: 'cancelled', text: '' })
  expect(transport).toHaveBeenCalledTimes(1)
})
