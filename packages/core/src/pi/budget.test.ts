import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool, StreamFn } from '@earendil-works/pi-agent-core'
import type { Message } from '@earendil-works/pi-ai'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { executeOnce, formatRunLimit, type ExecuteInput } from './execute'
import { assistant, inputMessages, responseStream, testModel } from './fixtures'

function calls(id: string, count = 1) {
  const message = assistant('')
  message.content = Array.from({ length: count }, (_, i) => ({ type: 'toolCall', id: `${id}-${i}`, name: 'test_tool', arguments: {} }))
  message.stopReason = 'toolUse'
  return message
}
function tool(execute = vi.fn<AgentTool['execute']>(async () => ({ content: [{ type: 'text', text: 'RESULT' }], details: undefined }))): AgentTool {
  return { name: 'test_tool', label: '工具', description: 'test', parameters: { type: 'object', properties: {} }, execute }
}
function run(streamFn: StreamFn, input: Partial<ExecuteInput> = {}) {
  return executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, onText: () => {}, streamFn, ...input })
}
const notice = (messages: Message[]) => messages.filter((message) => message.role === 'system').map((message) => typeof message.content === 'string' ? message.content : message.content.map((block) => block.text).join('')).join('\n')
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('可选运行预算', () => {
  it.each([undefined, {}])('未配置或空预算 %j 可超过原来的三项上限，不注入预算提示', async (budget) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const entry = tool(vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 11_000))
      return { content: [{ type: 'text' as const, text: 'RESULT' }], details: undefined }
    }))
    let sequence = 0
    const stream = vi.fn<StreamFn>((_model, context, options) => {
      expect(notice(context.messages)).not.toContain('[本次运行预算]')
      expect(options?.timeoutMs).toBe(0)
      return responseStream(++sequence <= 9 ? calls(`request-${sequence}`, 2) : assistant('完成长任务'))
    })
    const pending = run(stream, { tools: [entry], budget })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'succeeded', text: '完成长任务' })
    expect(stream).toHaveBeenCalledTimes(10); expect(entry.execute).toHaveBeenCalledTimes(18)
    expect(performance.now()).toBe(198_000); expect(vi.getTimerCount()).toBe(0)
  })

  it('每次请求刷新快照，保留上下文，达到次数上限仍可完成最后回答', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const input = inputMessages(), original = structuredClone(input), seen: string[] = []
    const entry = tool(vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 1500))
      return { content: [{ type: 'text' as const, text: 'RESULT' }], details: undefined }
    }))
    const events: string[] = []
    const stream = vi.fn<StreamFn>((_model, context) => {
      seen.push(notice(context.messages))
      expect(context.messages.filter((message) => message.role === 'user')).toEqual(original.filter((message) => message.role === 'user'))
      return responseStream(seen.length === 1 ? calls('one') : assistant('最终回答'))
    })
    const pending = run(stream, { messages: input, tools: [entry], budget: { requests: 2, calls: 1, milliseconds: 10_000 }, onEvent: (event) => { events.push(JSON.stringify(event)) } })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'succeeded', text: '最终回答' })
    expect(seen[0]).toContain('模型请求已用 1/2 次（含本次请求）')
    expect(seen[0]).toContain('工具调用已用 0/1 次'); expect(seen[0]).toContain('已运行 0/10 秒')
    expect(seen[1]).toContain('模型请求已用 2/2 次（含本次请求）')
    expect(seen[1]).toContain('工具调用已用 1/1 次'); expect(seen[1]).toContain('已运行 1.5/10 秒')
    expect(seen[1]).toContain('最后一次模型请求'); expect(seen[1]).toContain('工具调用预算已用完')
    for (const text of seen) { expect(text.match(/\[本次运行预算\]/g)).toHaveLength(1); expect(text).toContain('已覆盖的指令') }
    expect(events.join('')).not.toContain('[本次运行预算]')
    expect(input).toEqual(original); expect(vi.getTimerCount()).toBe(0)
  })

  it('单次请求超时每轮重置，不计入工具执行或等待授权的时间', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let sequence = 0
    const durations: number[] = []
    const entry = tool(vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 30_000))
      return { content: [], details: undefined }
    }))
    const stream: StreamFn = async (_model, context) => {
      expect(notice(context.messages)).toContain('单次模型请求超时：1 秒')
      expect(notice(context.messages)).toContain('单工具执行超时：未设置')
      await new Promise<void>((resolve) => setTimeout(resolve, 600))
      return responseStream(++sequence === 1 ? calls('one') : assistant('完成'))
    }
    const pending = run(stream, { tools: [entry], budget: { requestMilliseconds: 1000 }, onEvent: (event, duration) => {
      if (event.type === 'message_end' && event.message.role === 'assistant') durations.push(duration!)
    }, beforeToolCall: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 30_000))
      return undefined
    } })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'succeeded' })
    expect(sequence).toBe(2); expect(performance.now()).toBe(61_200); expect(vi.getTimerCount()).toBe(0)
    expect(durations).toEqual([600, 600])
  })

  it('只配置工具超时时也告知模型，其他上限不补默认值', async () => {
    const stream: StreamFn = (_model, context) => {
      expect(notice(context.messages)).toContain('单工具执行超时：90 秒')
      expect(notice(context.messages)).toContain('单次模型请求超时：未设置')
      return responseStream()
    }
    expect((await run(stream, { budget: { toolMilliseconds: 90_000 } })).status).toBe('succeeded')
  })

  it('仅设置一项时其他项显式不限制，新运行的计数重新开始', async () => {
    const stream = vi.fn<StreamFn>((_model, context) => {
      const text = notice(context.messages)
      expect(text).toContain('模型请求已用 1 次，上限未设置')
      expect(text).toContain('工具调用已用 0/3 次')
      expect(text).toMatch(/已运行 [\d.]+ 秒，上限未设置/)
      expect(context.messages.filter((message) => message.role === 'user')).toHaveLength(1)
      return responseStream()
    })
    for (let i = 0; i < 2; i++) expect((await run(stream, { messages: inputMessages().slice(1), budget: { calls: 3 } })).status).toBe('succeeded')
    expect(stream).toHaveBeenCalledTimes(2)
  })

  it('包含文本块的系统消息保留原内容与工具声明', async () => {
    const entry = tool()
    await run((_model, context) => {
      expect(notice(context.messages)).toContain('文本块系统指令')
      expect(notice(context.messages)).toContain('模型请求已用 1/1 次')
      expect(context.messages.some((message) => message.role === 'system' && message.toolsAdded?.some((item) => item.name === entry.name))).toBe(true)
      return responseStream()
    }, { messages: [{ role: 'system', content: [{ type: 'text', text: '文本块系统指令' }], timestamp: 1 }], tools: [entry], budget: { requests: 1 } })
  })

  it('拒绝的工具调用也计入预算，不允许随后调用绕过上限', async () => {
    const entry = tool(), beforeToolCall = vi.fn(async () => ({ block: true, reason: '用户拒绝' }))
    const result = await run(() => responseStream(calls('batch', 2)), { tools: [entry], beforeToolCall, budget: { calls: 1 } })
    expect(result).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'calls', used: 1, maximum: 1 } })
    expect(entry.execute).not.toHaveBeenCalled(); expect(beforeToolCall).toHaveBeenCalledTimes(1)
  })

  it('等待授权计入时间预算，超时阻止执行并报告时间而非用户取消', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const entry = tool(), stream = vi.fn<StreamFn>(() => responseStream(calls('wait')))
    const pending = run(stream, { tools: [entry], budget: { milliseconds: 1000 }, beforeToolCall: async (_context, signal) => {
      await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }))
      return { block: true, reason: '已停止' }
    } })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'milliseconds', used: 1000, maximum: 1000 } })
    expect(entry.execute).not.toHaveBeenCalled(); expect(stream).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
  })

  it('时间超限后迟到的成功不会覆盖超限结果，预算定时器被清理', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const stream = new AssistantMessageEventStream()
    const pending = run((_model, _context, options) => {
      options!.signal!.addEventListener('abort', () => {
        stream.push({ type: 'done', reason: 'stop', message: assistant('迟到的回答') })
      }, { once: true })
      return stream
    }, { budget: { milliseconds: 1000 } })
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ status: 'failed', error: 'limit', limit: { kind: 'milliseconds', used: 1000, maximum: 1000 } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('未设置总量预算仍可在工具执行中手动停止，后续工具不执行', async () => {
    const controller = new AbortController()
    const entry = tool(vi.fn(async () => { controller.abort(); return { content: [], details: undefined } }))
    const stream = vi.fn<StreamFn>(() => responseStream(calls('cancel', 2)))
    expect(await run(stream, { tools: [entry], signal: controller.signal })).toMatchObject({ status: 'cancelled' })
    expect(entry.execute).toHaveBeenCalledTimes(1); expect(stream).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ kind: 'requests' as const, used: 8, maximum: 8 }, '模型请求已达 8/8 次'],
    [{ kind: 'calls' as const, used: 16, maximum: 16 }, '工具调用已达 16/16 次'],
    [{ kind: 'milliseconds' as const, used: 180_005, maximum: 180_000 }, '运行时间已达 180.005/180 秒'],
    [{ kind: 'requestMilliseconds' as const, used: 1000, maximum: 1000 }, '单次模型请求时间已达 1/1 秒'],
  ])('具体超限提示 %j 包含用量、上限和不回滚提醒', (limit, expected) => {
    expect(formatRunLimit(limit)).toBe(`${expected}，已停止。已发生的工具操作不会回滚。`)
  })
})
