import { describe, expect, it, vi } from 'vitest'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { executeOnce } from './execute'
import { assistant, inputMessages, responseStream, testModel } from '../../test-fixtures/pi'

function run(streamFn: StreamFn, messages = inputMessages(), signal = new AbortController().signal) {
  return executeOnce({ model: testModel, messages, signal, streamFn, options: {} })
}

describe('真实 pi-agent-core 单次执行契约', () => {
  it('完整输入出现一次，返回本次回复而不是整段历史', async () => {
    const input = inputMessages()
    const streamFn = vi.fn<StreamFn>((_model, context, options) => {
      expect(context.messages).toEqual(input)
      expect(context).not.toHaveProperty('systemPrompt')
      expect(context).not.toHaveProperty('tools')
      expect(options?.maxRetries).toBe(0)
      return responseStream()
    })
    const result = await run(streamFn, input)
    expect(result).toEqual({ status: 'succeeded', text: '测试输出', stopReason: 'stop' })
    expect(streamFn).toHaveBeenCalledTimes(1)
  })

  it('意外工具调用失败，不请求第二轮或返回成功', async () => {
    const message = assistant('')
    message.content = [{ type: 'toolCall', id: 'tool-1', name: 'write_file', arguments: { path: 'must-not-exist' } }]
    message.stopReason = 'toolUse'
    const streamFn = vi.fn<StreamFn>(() => responseStream(message))
    expect(await run(streamFn)).toMatchObject({ status: 'failed', error: 'unsupported-response' })
    expect(streamFn).toHaveBeenCalledTimes(1)
  })

  it('长度触顶保留正文并停止，不再请求模型', async () => {
    const streamFn = vi.fn<StreamFn>(() => responseStream({ ...assistant('未完成正文'), stopReason: 'length' }))
    expect(await run(streamFn)).toEqual({ status: 'failed', text: '未完成正文', error: 'output-limit' })
    expect(streamFn).toHaveBeenCalledTimes(1)
  })

  it.each(['error', 'aborted'] as const)('正常返回中的 %s 不视为成功', async (stopReason) => {
    const message = { ...assistant('部分输出'), stopReason, errorMessage: '敏感的 SDK 原始错误' }
    const result = await run(() => responseStream(message))
    expect(result.status).toBe(stopReason === 'error' ? 'failed' : 'cancelled')
    expect(result.text).toBe('部分输出')
    expect(JSON.stringify(result)).not.toContain('SDK')
  })

  it.each(['静态 Key', '请求时取得的令牌'])('供应商失败用%s脱敏诊断，不修改执行结果', async (credential) => {
    const onFailure = vi.fn()
    const errorMessage = '403 PERMISSION_DENIED: 连接 synthetic-private-key；Bearer token-from-adc；https://example.test?access_token=another-token；{"api_key":"echoed-key"}'
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal,
      ...(credential === '静态 Key' ? { options: { apiKey: 'synthetic-private-key' } }
        : { options: {}, diagnosticKey: () => 'synthetic-private-key' }), onFailure,
      streamFn: () => responseStream({ ...assistant('部分输出'), stopReason: 'error', rawStopReason: 'PERMISSION_DENIED', errorMessage }),
    })
    expect(result).toEqual({ status: 'failed', text: '部分输出', error: 'provider' })
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ kind: 'provider', requests: 1, stopReason: 'PERMISSION_DENIED', detail: expect.stringContaining('403 PERMISSION_DENIED') })
    expect(JSON.stringify(onFailure.mock.calls)).not.toMatch(/synthetic-private-key|token-from-adc|another-token|echoed-key/)
  })

  it('调用直接抛错时诊断包含底层原因，执行结果仍不携带异常文本', async () => {
    const onFailure = vi.fn()
    const result = await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal,
      options: {}, onFailure,
      streamFn: () => { throw new Error('连接失败', { cause: new Error('ECONNREFUSED') }) },
    })
    expect(result).toEqual({ status: 'failed', text: '', error: 'execution' })
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ kind: 'execution', requests: 1, detail: '连接失败: ECONNREFUSED', stopReason: undefined })
  })

  it('发送前取消时不调用模型', async () => {
    const controller = new AbortController(); controller.abort()
    const streamFn = vi.fn<StreamFn>(() => responseStream())
    expect(await run(streamFn, [], controller.signal)).toEqual({ status: 'cancelled', text: '' })
    expect(streamFn).not.toHaveBeenCalled()
  })

  it('取消后迟到的成功仍为取消，返回前等待流结束', async () => {
    const controller = new AbortController()
    const stream = new AssistantMessageEventStream()
    let entered!: () => void
    const ready = new Promise<void>((resolve) => { entered = resolve })
    const streamFn: StreamFn = () => { entered(); return stream }
    const onFailure = vi.fn()
    const pending = executeOnce({ model: testModel, messages: inputMessages(), signal: controller.signal, streamFn, options: {}, onFailure })
    await ready
    let settled = false
    void pending.then(() => { settled = true })
    controller.abort()
    await Promise.resolve()
    expect(settled).toBe(false)
    stream.push({ type: 'start', partial: assistant() })
    stream.push({ type: 'done', reason: 'stop', message: assistant() })
    expect((await pending).status).toBe('cancelled')
    expect(onFailure).not.toHaveBeenCalled()
  })
})
