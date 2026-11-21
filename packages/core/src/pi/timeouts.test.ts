import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Model } from '@earendil-works/pi-ai'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { streamSimple as anthropicStream } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as compatibleStream } from '@earendil-works/pi-ai/api/openai-completions'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { executeOnce } from './execute'
import { inputMessages, testModel } from '../../test-fixtures/pi'

function wait(milliseconds: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })
}
function body(provider: 'anthropic' | 'openai-compatible') {
  if (provider === 'openai-compatible') return `data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: testModel.id, choices: [{ index: 0, delta: { role: 'assistant', content: '慢请求完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`
  return [
    { type: 'message_start', message: { id: 'test', type: 'message', role: 'assistant', model: 'test', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '慢请求完成' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

// 保留真实 pi-ai 与 SDK，仅替换 HTTP 边界及时间，不访问模型服务。
for (const provider of ['anthropic', 'openai-compatible'] as const) describe(`${provider} 可选单次请求超时`, () => {
  const model = provider === 'anthropic' ? anthropicProvider().getModels()[0] : testModel
  const streamFn: StreamFn = (m, context, options) => provider === 'anthropic'
    ? anthropicStream(m as Model<'anthropic-messages'>, context, options)
    : compatibleStream(m as Model<'openai-completions'>, context, options)
  const slowFetch = (headersDelay: number, bodyDelay: number) => vi.fn<typeof fetch>(async (_url, init) => {
    const signal = init!.signal!
    expect(new Headers(init?.headers).get('x-stainless-timeout')).toBeNull()
    await wait(headersDelay, signal)
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        void wait(bodyDelay, signal).then(() => { controller.enqueue(new TextEncoder().encode(body(provider))); controller.close() }, (error) => controller.error(error))
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
  })
  it('默认请求等待可超过 60 秒及 SDK 原来的 10 分钟', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const fetchFn = slowFetch(700_000, 80_000)
    vi.stubGlobal('fetch', fetchFn)
    const pending = executeOnce({ model, streamFn, messages: inputMessages(), signal: new AbortController().signal,
      options: { apiKey: 'test-not-real' }, onText: () => {} })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'succeeded', text: '慢请求完成' })
    expect(fetchFn).toHaveBeenCalledTimes(1); expect(performance.now()).toBe(780_000); expect(vi.getTimerCount()).toBe(0)
  })
  it.each([[5000, 0], [0, 5000]])('显式请求超时覆盖等待响应 %i 毫秒和流式读取 %i 毫秒', async (headersDelay, bodyDelay) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const fetchFn = slowFetch(headersDelay, bodyDelay)
    vi.stubGlobal('fetch', fetchFn)
    const pending = executeOnce({ model, streamFn, messages: inputMessages(), signal: new AbortController().signal, budget: { requestMilliseconds: 1000 },
      options: { apiKey: 'test-not-real' }, onText: () => {} })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'requestMilliseconds', used: 1000, maximum: 1000 } })
    expect(fetchFn).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
  })
  it('未配置请求超时时仍能手动停止', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const controller = new AbortController(), fetchFn = slowFetch(700_000, 0)
    vi.stubGlobal('fetch', fetchFn)
    const pending = executeOnce({ model, streamFn, messages: inputMessages(), signal: controller.signal,
      options: { apiKey: 'test-not-real' }, onText: () => {} })
    setTimeout(() => controller.abort(), 75_000)
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'cancelled' })
    expect(fetchFn).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
  })
  it('默认请求无超时也不绕过已配置的总运行时限', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    vi.stubGlobal('fetch', slowFetch(5000, 0))
    const pending = executeOnce({ model, streamFn, messages: inputMessages(), signal: new AbortController().signal, budget: { milliseconds: 1000 },
      options: { apiKey: 'test-not-real' }, onText: () => {} })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'milliseconds', maximum: 1000 } })
    expect(vi.getTimerCount()).toBe(0)
  })
})
