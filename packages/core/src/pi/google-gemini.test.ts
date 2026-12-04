import { afterEach, expect, it, vi } from 'vitest'
import type { ModelSettings } from '../contracts/model'
import { inputMessages } from '../../test-fixtures/pi'
import { executeOnce } from './execute'
import { requestFields } from './messages'
import { resolveChatModel, resolveContextWindow, resolveThinkingCapability } from './models'

const settings: ModelSettings = { provider: { kind: 'google-gemini', modelId: 'gemini-2.5-flash' }, maxTokens: 4096, temperature: null }
const sse = (...chunks: object[]) => new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''), {
  headers: { 'content-type': 'text/event-stream' },
})
const chunk = (parts: object[], finishReason?: string) => ({ candidates: [{ content: { role: 'model', parts }, finishReason }] })

afterEach(() => vi.unstubAllGlobals())

it('Gemini 走官方原生流且默认不发送思考开关，请求快照保留线上字段', async () => {
  let snapshot = ''
  const fetcher = vi.fn<typeof fetch>(async () => sse(chunk([{ text: '第一段' }]), chunk([{ text: '第二段' }], 'STOP')))
  vi.stubGlobal('fetch', fetcher)
  const onEvent = vi.fn()
  const result = await executeOnce({ ...resolveChatModel(settings), messages: inputMessages(), signal: new AbortController().signal, onEvent,
    options: { apiKey: 'synthetic-key', maxTokens: 4096, temperature: 1, onPayload: (payload) => { snapshot = requestFields(payload) } },
  })
  expect(result).toEqual({ status: 'succeeded', text: '第一段第二段', stopReason: 'stop' })
  expect(onEvent.mock.calls.some(([event]) => event.type === 'message_update' && event.assistantMessageEvent.delta === '第一段')).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, request] = fetcher.mock.calls[0]
  expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
  expect(new Headers(request?.headers).get('x-goog-api-key')).toBe('synthetic-key')
  expect(request?.redirect).toBe('error')
  expect(JSON.parse(snapshot)).toEqual(JSON.parse(request!.body as string))
  expect(JSON.parse(snapshot)).toMatchObject({ contents: [{ role: 'user', parts: [{ text: '已编辑的问题' }] }],
    systemInstruction: { parts: [{ text: '已覆盖的指令' }] }, generationConfig: { maxOutputTokens: 4096, temperature: 1 },
  })
  expect(JSON.parse(snapshot).safetySettings).toEqual([
    { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
  ])
  expect(snapshot).not.toMatch(/thinkingConfig|synthetic-key/)
})

it('服务端强制拦截仍按失败处理，不改写请求或自动重试', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => sse(chunk([], 'PROHIBITED_CONTENT')))
  vi.stubGlobal('fetch', fetcher)
  const onFailure = vi.fn()
  const result = await executeOnce({ ...resolveChatModel(settings), messages: inputMessages(), signal: new AbortController().signal,
    options: { apiKey: 'synthetic-key' }, onFailure,
  })
  expect(result).toEqual({ status: 'failed', text: '', error: 'provider' })
  expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ stopReason: 'PROHIBITED_CONTENT' }))
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([
  ['gemini-2.5-flash', 'off', { thinkingBudget: 0 }],
  ['gemini-2.5-flash', 'low', { thinkingBudget: 2048, includeThoughts: true }],
  ['gemini-3-flash-preview', 'low', { thinkingLevel: 'LOW', includeThoughts: true }],
  ['gemini-pro-latest', 'low', { thinkingLevel: 'LOW', includeThoughts: true }],
] as const)('%s 的 %s 使用原生思考字段，公开思考与正文分离', async (modelId, thinkingLevel, thinkingConfig) => {
  const fetcher = vi.fn<typeof fetch>(async () => sse(chunk([{ thought: true, text: '思考摘要' }, { text: '正文' }], 'STOP')))
  vi.stubGlobal('fetch', fetcher)
  const resolved = resolveChatModel({ ...settings, provider: { kind: 'google-gemini', modelId }, thinkingLevel })
  const onEvent = vi.fn()
  const result = await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, onEvent,
    options: { apiKey: 'synthetic-key', maxTokens: 4096, reasoning: resolved.reasoning },
  })
  expect(result).toMatchObject({ status: 'succeeded', text: '正文' })
  expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string).generationConfig.thinkingConfig).toEqual(thinkingConfig)
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message_end', message: expect.objectContaining({ content: expect.arrayContaining([
    expect.objectContaining({ type: 'thinking', thinking: '思考摘要' }),
  ]) }) }), expect.any(Number))
})

it('Gemini 只提供已知可用的思考档位，未知模型仍可使用服务端默认', () => {
  const select = (modelId: string): ModelSettings => ({ ...settings, provider: { kind: 'google-gemini', modelId } })
  expect(resolveThinkingCapability(select('gemini-2.5-pro')).levels).not.toContain('off')
  expect(resolveThinkingCapability(select('gemini-3.1-pro-preview')).levels).toEqual(['low', 'medium', 'high'])
  expect(resolveContextWindow(settings)).toMatchObject({ contextWindow: expect.any(Number), source: 'pi-endpoint' })
  const unknown = select('gemini-unlisted')
  expect(resolveThinkingCapability(unknown).supported).toBe(false)
  expect(resolveChatModel(unknown).model.id).toBe('gemini-unlisted')
  expect(() => resolveChatModel({ ...unknown, thinkingLevel: 'high' })).toThrow('不支持思考控制')
  expect(() => resolveChatModel(select('models/gemini-2.5-flash'))).toThrow('短名称')
})

it.each([
  ['标准 Base64', '+/8='],
  ['URL 安全 Base64', '-_8='],
])('Gemini 原生工具调用回填结果时保留思考签名（%s）', async (_encoding, thoughtSignature) => {
  const perform = vi.fn(async () => ({ content: [{ type: 'text' as const, text: '42' }], details: {} }))
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(sse(chunk([{ functionCall: { name: 'lookup', args: {} }, thoughtSignature }], 'STOP')))
    .mockResolvedValueOnce(sse(chunk([{ text: '结果是 42' }], 'STOP')))
  vi.stubGlobal('fetch', fetcher)
  const result = await executeOnce({ ...resolveChatModel({ ...settings, provider: { kind: 'google-gemini', modelId: 'gemini-3-flash-preview' } }),
    messages: inputMessages(), signal: new AbortController().signal, options: { apiKey: 'synthetic-key' },
    tools: [{ name: 'lookup', label: '查询', description: '查值', parameters: { type: 'object', properties: {} }, execute: perform }],
  })
  expect(result).toMatchObject({ status: 'succeeded', text: '结果是 42' })
  expect(perform).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledTimes(2)
  const payload = (index: number) => JSON.parse(fetcher.mock.calls[index][1]!.body as string)
  expect(payload(0).tools[0].functionDeclarations[0].name).toBe('lookup')
  expect(payload(1).contents.slice(-2)).toMatchObject([
    { role: 'model', parts: [{ functionCall: { name: 'lookup' }, thoughtSignature }] },
    { role: 'user', parts: [{ functionResponse: { name: 'lookup', response: { output: '42' } } }] },
  ])
})

it('取消 Gemini 生成会终止正在读取的流且不重发请求', async () => {
  const controller = new AbortController()
  let requestSignal: AbortSignal | null | undefined
  const fetcher = vi.fn<typeof fetch>(async (_url, request) => {
    requestSignal = request?.signal
    const stream = new ReadableStream({ start(stream) {
      requestSignal?.addEventListener('abort', () => stream.error(requestSignal?.reason), { once: true })
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk([{ text: '已收到' }]))}\n\n`))
    } })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  })
  vi.stubGlobal('fetch', fetcher)
  const result = await executeOnce({ ...resolveChatModel(settings), messages: inputMessages(), signal: controller.signal,
    onEvent: (event) => { if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') controller.abort() }, options: { apiKey: 'synthetic-key' },
  })
  expect(result).toMatchObject({ status: 'cancelled', text: '已收到' })
  expect(requestSignal?.aborted).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
