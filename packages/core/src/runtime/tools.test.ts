import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import type { ToolCallRecord, RunStep, ToolUpdate } from '../contracts/chat'
import type { ToolStore } from '../storage/tool-store'
import type { MainTool } from '../context/tools'
import { RunTools } from './tools'
import { ToolError } from '../modules/registry'
import { executeOnce } from '../pi/execute'
import { assistant, inputMessages, responseStream, testModel } from '../../test-fixtures/pi'

const context = { actor: '实体', actorId: 'owner', direct: true, autoApproveAllTools: false, connection: '测试', connectionKey: 'connection' }
function fixture(execute: Extract<MainTool['tool'], { execute: unknown }>['execute'], timeout?: number, confirmOnce = false) {
  const saved = new Map<string, ToolCallRecord>(), steps: RunStep[] = []
  // 存储为 I/O 边界，执行、计时和状态转换使用真实 RunTools。
  const publish = vi.fn()
  const store = { publish, saveGroup: vi.fn(), saveCall: (call: ToolCallRecord) => saved.set(call.callId, structuredClone(call)), saveStep: (step: RunStep) => steps.push(structuredClone(step)) } as unknown as ToolStore
  const resolved: MainTool = { toolId: 'test', scope: async () => 'scope',
    tool: { name: 'test', label: 'test', description: 'test', parameters: { type: 'object', properties: {} }, approvalPolicy: () => confirmOnce ? { rules: [], confirmOnce: true, notice: '将发送图片' } : 'automatic', execute },
    info: { enabled: true, issue: null, key: 'key', instanceId: 'instance', moduleId: 'module', moduleVersion: '1', configVersion: 1, toolId: 'test', name: 'test', label: 'test', description: 'test', parameters: {} } }
  const updates: ToolUpdate[] = []
  const tools = new RunTools(store, 'session', 'run', [resolved], update => updates.push(update), () => {}, { ...context, autoApproveAllTools: confirmOnce }, timeout)
  const executeCall = async (id: string, signal: AbortSignal) => {
    const message = assistant('准备调用工具')
    message.content.push({ type: 'toolCall', id, name: 'test', arguments: {} })
    await tools.event({ type: 'message_end', message })
    await tools.event({ type: 'tool_execution_start', toolCallId: id, toolName: 'test', args: {} })
    const input = { toolCall: { id, name: 'test', arguments: {} }, args: {} } as unknown as Parameters<RunTools['beforeToolCall']>[0]
    await tools.beforeToolCall(input, signal)
    const result = await tools.tools()[0].execute(id, {}, signal)
    await tools.event({ type: 'tool_execution_end', toolCallId: id, toolName: 'test', result, isError: result.isError === true })
    return result
  }
  return { tools, saved, steps, executeCall, publish, updates }
}
const success = { content: [{ type: 'text' as const, text: '完成' }], details: undefined }

it('逐次确认不受全局自动批准影响', async () => {
  const { tools, saved } = fixture(async () => success, undefined, true)
  const signal = new AbortController()
  await tools.event({ type: 'tool_execution_start', toolCallId: 'one', toolName: 'test', args: {} })
  const input = { toolCall: { id: 'one', name: 'test', arguments: {} }, args: {} } as unknown as Parameters<RunTools['beforeToolCall']>[0]
  const approval = tools.beforeToolCall(input, signal.signal)
  await vi.waitFor(() => expect(saved.get('one')).toMatchObject({ status: 'awaiting', approval: { options: [], notice: '将发送图片' } }))
  signal.abort()
  await expect(approval).resolves.toMatchObject({ block: true })
})

it('执行入口只消费一次本次审批确定的工具和参数，不能绕过审批或重复执行', async () => {
  const execute = vi.fn(async () => success)
  const { tools } = fixture(execute)
  const tool = tools.tools()[0], signal = new AbortController().signal
  const args = { path: '已批准', end_turn: true }
  await tools.event({ type: 'tool_execution_start', toolCallId: 'one', toolName: 'test', args })
  await expect(tool.execute('one', args, signal)).rejects.toThrow('未获准')
  const input = { toolCall: { id: 'one', name: 'test', arguments: args }, args } as unknown as Parameters<RunTools['beforeToolCall']>[0]
  await tools.beforeToolCall(input, signal)
  await tool.execute('one', { path: '不可替换' }, signal)
  await expect(tool.execute('one', args, signal)).rejects.toThrow('未获准')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledWith('one', { path: '已批准' }, signal, undefined, { modelAcceptsImages: false, reportProgress: expect.any(Function) })
})

it('绘图阶段只在变化时通知界面，不写进模型结果或最终记录', async () => {
  const { executeCall, saved, updates } = fixture(async (_id, _args, _signal, _update, context) => {
    context?.reportProgress?.('排队中')
    context?.reportProgress?.('排队中')
    context?.reportProgress?.('等待云端出图')
    return success
  })
  expect(await executeCall('draw', new AbortController().signal)).toEqual(success)
  expect(updates.flatMap(update => update.kind === 'call' && update.call.progress ? [update.call.progress] : [])).toEqual(['排队中', '等待云端出图'])
  expect(saved.get('draw')).not.toHaveProperty('progress')
})

it('只有成功工具结果发布资源，模型和工具历史都不含本机展示材料', async () => {
  const resources = [{ label: '读数', content: { kind: 'number' as const, value: 42 } }]
  for (const isError of [false, true]) {
    const { executeCall, publish, saved, updates } = fixture(async () => ({ ...success, isError, resources }))
    const result = await executeCall('one', new AbortController().signal)
    expect(result).toEqual({ ...success, isError })
    expect(saved.get('one')?.result).not.toContain('读数')
    expect(updates.filter(update => update.kind === 'call' && update.refresh)).toHaveLength(isError ? 0 : 1)
    if (isError) expect(publish).not.toHaveBeenCalled()
    else expect(publish).toHaveBeenCalledWith('run', 'instance', resources)
  }
})

describe('工具执行失败', () => {
  it('下一次模型请求和执行记录都包含脱敏后的具体原因', async () => {
    const { tools, saved, updates } = fixture(async () => {
      throw new Error('绘图服务返回 HTTP 429', { cause: new Error('当日额度已用完，Bearer private-token') })
    })
    const call = assistant('')
    call.content = [{ type: 'toolCall', id: 'one', name: 'test', arguments: {} }]
    call.stopReason = 'toolUse'
    const streamFn = vi.fn<StreamFn>().mockReturnValueOnce(responseStream(call)).mockReturnValueOnce(responseStream(assistant('额度已用完')))
    await executeOnce({ model: testModel, messages: inputMessages(), signal: new AbortController().signal, options: {}, streamFn,
      tools: tools.tools(), beforeToolCall: tools.beforeToolCall, onEvent: event => tools.event(event) })
    const result = streamFn.mock.calls[1][1].messages.find(message => message.role === 'toolResult')
    expect(result).toMatchObject({ toolCallId: 'one', isError: true, content: [{ type: 'text', text: expect.stringContaining('HTTP 429: 当日额度已用完') }] })
    expect(saved.get('one')).toMatchObject({ status: 'failed', result: expect.stringContaining('HTTP 429: 当日额度已用完') })
    const calls = updates.flatMap(update => update.kind === 'call' ? [update.call] : [])
    expect(calls.map(call => call.status)).toEqual(['preparing', 'executing', 'failed'])
    expect(calls.at(-1)).toEqual(saved.get('one'))
    expect(JSON.stringify([result, saved.get('one'), updates])).not.toContain('private-token')
  })

  it('文件系统错误保留错误码，不回传本机绝对路径', async () => {
    const path = 'C:\\private\\work\\draft.txt'
    const { executeCall } = fixture(async () => { throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES', path }) })
    const result = await executeCall('one', new AbortController().signal)
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('EACCES') }])
    expect(JSON.stringify(result)).not.toContain('private')
  })

  it.each([
    [new Error('  '), '工具执行失败，请检查文件、网络、API Key 或服务额度'],
    [new ToolError('请重新选择参考图', { cause: new Error('内部细节') }), '请重新选择参考图'],
  ] as const)('没有原因时使用原提示，工具明确给出的提示保持原样：%s', async (error, text) => {
    const { executeCall } = fixture(async () => { throw error })
    expect(await executeCall('one', new AbortController().signal)).toMatchObject({ isError: true, content: [{ type: 'text', text }] })
  })
})

describe('从地址取图的确认与进度', () => {
  function imageFixture(fetchImage: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>, autoApproveAllTools = false) {
    const saved = new Map<string, ToolCallRecord>()
    const store = { saveCall: (call: ToolCallRecord) => saved.set(call.callId, structuredClone(call)), saveStep: () => {} } as unknown as ToolStore
    let prepared: string | undefined
    const resolved: MainTool = { toolId: 'image', scope: async () => '仅修改头像',
      tool: { name: 'image', label: '修改头像', description: '修改头像', parameters: { type: 'object', properties: {} },
        imageInput: () => ({ label: '头像', shape: 'avatar', url: 'https://example.com/a.png' }),
        prepareChange: async (_args, _signal, imageId) => { prepared = imageId; return { preview: { kind: 'configuration', title: '修改头像', text: '预览' }, apply: async () => success } } },
      info: { enabled: true, issue: null, key: 'key', instanceId: 'instance', moduleId: 'module', moduleVersion: '1', configVersion: 1, toolId: 'image', name: 'image', label: '修改头像', description: '修改头像', parameters: {} } }
    const notifyApproval = vi.fn()
    const tools = new RunTools(store, 'session', 'run', [resolved], () => {}, notifyApproval, { ...context, autoApproveAllTools }, undefined, undefined, fetchImage)
    return { tools, saved, prepared: () => prepared, notifyApproval }
  }
  const start = async (tools: RunTools, signal: AbortSignal) => {
    await tools.event({ type: 'tool_execution_start', toolCallId: 'one', toolName: 'image', args: {} })
    return tools.beforeToolCall({ toolCall: { id: 'one', name: 'image', arguments: {} }, args: {} } as unknown as Parameters<RunTools['beforeToolCall']>[0], signal)
  }

  it('实验性自动批准覆盖下载和修改，不发出待授权通知，仍按下载结果准备预览', async () => {
    const { tools, saved, prepared, notifyApproval } = imageFixture(async () => 'asset-1', true)
    const signal = new AbortController().signal
    await expect(start(tools, signal)).resolves.toBeUndefined()
    expect(prepared()).toBe('asset-1')
    await expect(tools.tools()[0].execute('one', {}, signal)).resolves.toEqual(success)
    expect(saved.get('one')).toMatchObject({ changePreview: { kind: 'configuration' }, authorization: { source: 'experimental-auto' } })
    expect(notifyApproval).not.toHaveBeenCalled()
  })

  it('允许下载后记录进行中的进度，完成后清除并把本机素材交给预览', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { tools, saved, prepared } = imageFixture(async (_url, _signal, onProgress) => { onProgress?.(0, 2048); await gate; return 'asset-1' })
    const signal = new AbortController().signal
    const pending = start(tools, signal)
    await vi.waitFor(() => expect(saved.get('one')?.imageRequest).toMatchObject({ url: 'https://example.com/a.png' }))
    expect(saved.get('one')?.imageDownload).toBeUndefined()
    const download = { callId: 'one', approvalId: saved.get('one')!.approval!.id, decision: 'once' as const }
    tools.permissions.approve(download)
    await vi.waitFor(() => expect(saved.get('one')?.imageDownload).toEqual({ loaded: 0, total: 2048 }))
    release()
    await vi.waitFor(() => expect(prepared()).toBe('asset-1'))
    expect(saved.get('one')?.imageDownload).toBeUndefined(); expect(saved.get('one')?.imageRequest).toBeUndefined()
    expect(saved.get('one')?.changePreview).toMatchObject({ kind: 'configuration' })
    expect(() => tools.permissions.approve(download)).toThrow('请求已变化')
    tools.permissions.approve({ callId: 'one', approvalId: saved.get('one')!.approval!.id, decision: 'once' })
    await expect(pending).resolves.toBeUndefined()
  })

  it.each([undefined, '请使用本机图片'])('拒绝下载不发起请求，本机图片不能代替地址确认（理由：%s）', async denialReason => {
    const fetchImage = vi.fn(async () => 'asset-1')
    const { tools, saved, prepared } = imageFixture(fetchImage)
    const signal = new AbortController().signal
    const pending = start(tools, signal)
    await vi.waitFor(() => expect(saved.get('one')?.imageRequest).toBeTruthy())
    expect(() => tools.permissions.approve({ callId: 'one', approvalId: saved.get('one')!.approval!.id, decision: 'once', imageChoice: 'asset-1' })).toThrow('等待下载图片')
    tools.permissions.approve({ callId: 'one', approvalId: saved.get('one')!.approval!.id, decision: 'deny', denialReason })
    const result = denialReason ? '未允许下载图片，本次调用未执行\n用户拒绝理由：请使用本机图片' : '未允许下载图片，本次调用未执行'
    await expect(pending).resolves.toEqual({ block: true, reason: result })
    expect(fetchImage).not.toHaveBeenCalled(); expect(prepared()).toBeUndefined()
    expect(saved.get('one')).toMatchObject({ status: 'denied', result })
    expect(saved.get('one')?.imageRequest).toBeUndefined()
  })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('工具步骤与可选执行超时', () => {
  it('调用前保存生成步骤，多个步骤各自归属且不改变工具结果', async () => {
    const { saved, steps, executeCall } = fixture(async () => success)
    await executeCall('one', new AbortController().signal)
    await executeCall('two', new AbortController().signal)
    expect(steps).toEqual([
      { runId: 'run', sequence: 1, text: '准备调用工具', textInReply: true, thinking: '', toolCallIds: ['one'] },
      { runId: 'run', sequence: 2, text: '准备调用工具', textInReply: true, thinking: '', toolCallIds: ['two'] },
    ])
    expect(saved.get('one')?.step).toBe(1); expect(saved.get('two')?.step).toBe(2)
    expect(saved.get('one')?.result).toBe(JSON.stringify(success))
  })
  it('保存每步公开思考与用量，不把签名或隐藏思考当作正文', async () => {
    const { tools, steps } = fixture(async () => success)
    const message = assistant('回答正文')
    message.content.unshift({ type: 'thinking', thinking: '公开的思考', thinkingSignature: 'opaque-signature' },
      { type: 'thinking', thinking: '不可展示', redacted: true, thinkingSignature: 'encrypted-payload' })
    message.usage = { ...message.usage, input: 100, output: 20, cacheRead: 30, cacheWrite: 40, totalTokens: 190, reasoning: 8 }
    await tools.event({ type: 'message_end', message }, 2500)
    expect(steps).toEqual([{ runId: 'run', sequence: 1, text: '回答正文', thinking: '公开的思考', toolCallIds: [], requestDurationMs: 2500,
      usage: { input: 100, output: 20, cacheRead: 30, cacheWrite: 40, totalTokens: 190, reasoning: 8 } }])
    expect(JSON.stringify(steps)).not.toMatch(/opaque-signature|encrypted-payload|不可展示/)
    await tools.event({ type: 'message_end', message: assistant('无用量回复') })
    expect(steps[1].usage).toBeUndefined()
  })
  it('默认超过 20 秒仍成功，不创建超时定时器', async () => {
    vi.useFakeTimers()
    const { saved, executeCall } = fixture(async (_id, _args, signal) => {
      expect(vi.getTimerCount()).toBe(0)
      await new Promise<void>((resolve) => setTimeout(resolve, 90_000))
      expect(signal!.aborted).toBe(false)
      return success
    })
    const pending = executeCall('one', new AbortController().signal)
    await vi.runAllTimersAsync()
    expect(await pending).toEqual(success); expect(saved.get('one')?.status).toBe('succeeded'); expect(vi.getTimerCount()).toBe(0)
  })
  it('配置超时后中止工具，结果标为未知并回填准确上限', async () => {
    vi.useFakeTimers()
    const { saved, executeCall } = fixture(async (_id, _args, signal) => {
      await new Promise<void>((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }))
      return success
    }, 1000)
    const pending = executeCall('one', new AbortController().signal)
    await vi.runAllTimersAsync()
    const result = await pending
    expect(result.isError).toBe(true); expect(JSON.stringify(result)).toContain('工具执行达到 1 秒超时上限')
    expect(saved.get('one')?.status).toBe('unknown'); expect(vi.getTimerCount()).toBe(0)
  })
  it('工具忽略取消信号而迟到返回成功时，不能冒充确定成功', async () => {
    vi.useFakeTimers()
    const { saved, executeCall } = fixture(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 2000))
      return success
    }, 1000)
    const pending = executeCall('one', new AbortController().signal)
    await vi.runAllTimersAsync()
    expect((await pending).isError).toBe(true); expect(saved.get('one')?.status).toBe('unknown')
  })
  it('每次执行独立计时，结束即清理定时器', async () => {
    vi.useFakeTimers()
    const { executeCall } = fixture(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 600))
      return success
    }, 1000)
    for (const id of ['one', 'two']) {
      const pending = executeCall(id, new AbortController().signal)
      await vi.runAllTimersAsync()
      expect(await pending).toEqual(success); expect(vi.getTimerCount()).toBe(0)
    }
  })
  it('关闭超时后手动停止仍有效，不误报为工具超时', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const { saved, executeCall } = fixture(async (_id, _args, signal) => {
      await new Promise<void>((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }))
      return success
    })
    const pending = executeCall('one', controller.signal)
    setTimeout(() => controller.abort(), 1000)
    await vi.runAllTimersAsync()
    expect(JSON.stringify(await pending)).toContain('工具已取消'); expect(saved.get('one')?.status).toBe('unknown')
  })
})
