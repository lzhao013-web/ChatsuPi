import { expect, it, vi } from 'vitest'
import type { ModelSettings } from '../contracts/model'
import { globalConnectionSchema } from '../contracts/configuration'
import { reportedCacheRead } from './cache-read'
import { executeOnce } from './execute'
import { listConnectionModels } from './connection-models'
import { requestFields } from './messages'
import { resolveChatModel, resolveThinkingCapability } from './models'
import { inputMessages } from '../../test-fixtures/pi'

const settings: ModelSettings = { provider: { kind: 'chatgpt-subscription', modelId: 'gpt-5.5' }, maxTokens: null, temperature: null }

it('订阅连接使用官方 Responses 目录，只接受服务端默认输出和采样设置', async () => {
  const connection = { id: '30000000-0000-4000-8000-000000000001', name: '订阅', kind: 'chatgpt-subscription' } as const
  expect(globalConnectionSchema.safeParse({ ...connection, baseUrl: 'https://example.invalid' }).success).toBe(false)
  expect(globalConnectionSchema.safeParse({ ...connection, authMode: 'api-key' }).success).toBe(false)
  const fetcher = vi.fn<typeof fetch>()
  const models = await listConnectionModels(connection, { fetch: fetcher })
  expect(fetcher).not.toHaveBeenCalled()
  expect(models.some((model) => model.id === 'gpt-5.5')).toBe(true)
  expect(models.some((model) => model.id === 'gpt-6-luna')).toBe(true)
  expect(models.filter((model) => model.id === 'gpt-6-luna')).toHaveLength(1)
  expect(() => resolveChatModel({ ...settings, maxTokens: 64 })).toThrow('由服务端决定')
  expect(() => resolveChatModel({ ...settings, temperature: 0 })).toThrow('由服务端决定')
  expect(() => resolveChatModel({ ...settings, capabilities: { maxOutputTokens: 64 } })).toThrow('不支持覆盖')
  expect(resolveThinkingCapability(settings).levels).toContain('high')
  const unknown = { ...settings, provider: { ...settings.provider, modelId: 'new-subscription-model' } }
  expect(resolveChatModel(unknown).model).toMatchObject({ id: 'new-subscription-model', api: 'openai-responses', provider: 'openai', baseUrl: 'https://api.openai.com/v1' })
  expect(() => resolveChatModel({ ...unknown, thinkingLevel: 'high' })).toThrow('不支持思考控制')
})

it.each(['streaming', 'non-streaming'] as const)('订阅 Responses（%s）工具循环复用会话缓存键并保留用量', async (requestMode) => {
  const sessionId = '30000000-0000-4000-8000-000000000002'
  const execute = vi.fn(async () => ({ content: [{ type: 'text' as const, text: '无副作用的结果' }], details: {} }))
  const beforeToolCall = vi.fn(async () => undefined)
  const payloads: Record<string, unknown>[] = []
  const reports: boolean[] = []
  let round = 0
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe('https://api.openai.com/v1/responses')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-chatgpt-token')
    const body = JSON.parse(String(init?.body))
    expect(body).toHaveProperty('prompt_cache_key', sessionId)
    expect(body).not.toHaveProperty('prompt_cache_retention')
    expect(body).not.toHaveProperty('prompt_cache_options')
    const call = { type: 'function_call', id: 'fc_lookup', call_id: 'call_lookup', name: 'lookup', arguments: '{}', status: 'completed' }
    const message = { type: 'message', id: 'msg_reply', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '最终回复', annotations: [] }] }
    const item = ++round === 1 ? call : message
    const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
    const usage = { input_tokens: 12, output_tokens: 3, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
    const response = { id: `resp_${round}`, status: 'completed', output: [item], usage }
    if (requestMode === 'non-streaming') return Response.json(response)
    return new Response(event('response.created', { response: { id: `resp_${round}` } })
      + event('response.output_item.added', { output_index: 0, item })
      + event('response.output_item.done', { output_index: 0, item })
      + event('response.completed', { response }),
    { headers: { 'content-type': 'text/event-stream' } })
  })
  const result = await executeOnce({ ...resolveChatModel({ ...settings, requestMode }), messages: inputMessages(), signal: new AbortController().signal, onText: () => {},
    promptCacheSessionId: sessionId, beforeToolCall, tools: [{ name: 'lookup', label: '查询', description: '查值', parameters: { type: 'object', properties: {} }, execute }],
    options: { apiKey: 'synthetic-chatgpt-token', fetch: fetcher, onPayload: (payload) => { payloads.push(JSON.parse(requestFields(payload))) },
      onProviderStreamEvent: (chunk, model) => {
        const reported = reportedCacheRead(model.api, chunk)
        if (reported !== undefined) reports.push(reported)
      } },
  })
  expect(result).toMatchObject({ status: 'succeeded', text: '最终回复' })
  expect(beforeToolCall).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(reports).toEqual([true, true])
  expect(payloads).toHaveLength(2)
  expect(payloads[0]).toMatchObject({ store: false, stream: requestMode === 'streaming', prompt_cache_key: sessionId, tools: [{ type: 'function', name: 'lookup' }] })
  expect(payloads[0]).not.toHaveProperty('max_output_tokens')
  expect(payloads[0]).not.toHaveProperty('temperature')
  expect(payloads[0]).not.toHaveProperty('reasoning')
  expect(payloads[1].input).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'function_call', call_id: 'call_lookup', name: 'lookup' }),
    { type: 'function_call_output', call_id: 'call_lookup', output: '无副作用的结果' },
  ]))
})
