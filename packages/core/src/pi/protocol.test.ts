import { describe, expect, it, vi } from 'vitest'
import { streamSimple as anthropicStream } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as compatibleStream } from '@earendil-works/pi-ai/api/openai-completions'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import type { Model } from '@earendil-works/pi-ai'
import { executeOnce } from './execute'
import { assistant, inputMessages, testModel } from './fixtures'
import { randomUUID } from 'node:crypto'
import type { Entity, Session } from '../contracts/chat'
import { ModuleRegistry } from '../modules/registry'
import { compileContext } from '../context/compile'
import { toPiMessages } from './messages'

// 保留真实 pi 和供应商 SDK，仅替换 HTTP 边界。结果不能宣称为远端模型验收。
describe('真实协议序列化', () => {
  it('Anthropic 的 system 在顶层一次，历史内资料保留在对话区，503 不重试', async () => {
    const model = anthropicProvider().getModels()[0]
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>)
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), {
        status: 503, headers: { 'content-type': 'application/json' },
      })
    })
    const messages = [...inputMessages(),
      { role: 'user' as const, content: '[历史内注入]资料[/历史内注入]', timestamp: 3 },
      assistant('旧回复')]
    const result = await executeOnce({
      model, messages, signal: new AbortController().signal,
      options: { apiKey: 'test-not-a-real-key', fetch: fetchFn, maxTokens: 64 }, onText: () => {},
      streamFn: (m, ctx, opts) => anthropicStream(m as Model<'anthropic-messages'>, ctx, opts),
    })
    expect(result.status).toBe('failed')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(bodies[0].system)).toContain('已覆盖的指令')
    expect(JSON.stringify(bodies[0].system)).not.toContain('资料')
    const history = JSON.stringify(bodies[0].messages)
    expect(history).not.toContain('已覆盖的指令')
    expect(history.indexOf('已编辑的问题')).toBeLessThan(history.indexOf('[历史内注入]'))
    expect(history.indexOf('[历史内注入]')).toBeLessThan(history.indexOf('旧回复'))
    expect(bodies[0].tools).toBeUndefined()
    expect(bodies[0].thread).toBeUndefined()
  })

  it.each(['anthropic', 'openai-compatible'] as const)('%s 请求序列化包含预算和原指令，不新增用户消息', async (provider) => {
    const model = provider === 'anthropic' ? anthropicProvider().getModels()[0] : testModel
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string))
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), { status: 503, headers: { 'content-type': 'application/json' } })
    })
    await executeOnce({ model, messages: inputMessages(), signal: new AbortController().signal, budget: { requests: 2, calls: 4, milliseconds: 180_000 },
      options: { apiKey: 'test-not-real', fetch: fetchFn, maxTokens: 64 }, onText: () => {},
      streamFn: (m, ctx, opts) => provider === 'anthropic' ? anthropicStream(m as Model<'anthropic-messages'>, ctx, opts) : compatibleStream(m as Model<'openai-completions'>, ctx, opts) })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const body = JSON.stringify(bodies[0])
    expect(body.match(/\[本次运行预算\]/g)).toHaveLength(1)
    expect(body).toContain('已覆盖的指令'); expect(body).toContain('模型请求已用 1/2 次（含本次请求）')
    expect(body).toContain('工具调用已用 0/4 次'); expect(body).toContain('/180 秒')
    const messages = bodies[0].messages as { role: string; content: unknown }[]
    expect(messages.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(JSON.stringify(messages.filter((message) => message.role === 'user'))).not.toContain('[本次运行预算]')
  })

  it('完整编译后的锚点与深度注入在 Anthropic 序列化后仍保持顺序', async () => {
    const model = anthropicProvider().getModels()[0]
    const entity: Entity = { id: randomUUID(), name: '自定义上下文', revision: 1, instances: [] }
    const session: Session = { id: randomUUID(), entityId: entity.id, title: '协议测试', version: 1,
      settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null }, messages: [], context: { includedInstances: [], disabledTools: [], entries: [], instanceStates: {}, variableOverrides: {} } }
    for (const [index, text] of ['USER_ONE', 'ASSISTANT_ONE', 'USER_TWO', 'ASSISTANT_TWO'].entries()) {
      const id = randomUUID(), role = index % 2 === 0 ? 'user' : 'assistant'
      session.messages.push({ id, text, author: 'manual', edited: false, status: 'complete', runId: null, createdAt: '2026-11-15' })
      session.context.entries.push({ id: randomUUID(), source: { kind: 'message', messageId: id }, mode: { kind: 'message', role }, enabled: true })
    }
    for (const text of ['SYSTEM_ONE', 'SYSTEM_TWO']) session.context.entries.push({ id: randomUUID(), source: { kind: 'custom' }, template: false, name: text, text, enabled: true, mode: { kind: 'system' } })
    session.context.entries.push(
      { id: randomUUID(), source: { kind: 'custom' }, template: false, name: '固定注释', text: 'ANCHOR_TEXT', enabled: true, mode: { kind: 'history', position: { kind: 'anchor', messageId: session.messages[2].id, side: 'before' }, role: 'user' } },
      { id: randomUUID(), source: { kind: 'custom' }, template: false, name: '深度注释', text: 'DEPTH_TEXT', enabled: true, mode: { kind: 'history', position: { kind: 'depth', depth: 1 }, role: 'user' } },
    )
    const compiled = compileContext(entity, session, new ModuleRegistry())
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string))
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), { status: 503, headers: { 'content-type': 'application/json' } })
    })
    await executeOnce({ model, messages: toPiMessages(compiled.messages, model), signal: new AbortController().signal,
      options: { apiKey: 'test-not-real', fetch: fetchFn, maxTokens: 64 }, onText: () => {},
      streamFn: (m, ctx, opts) => anthropicStream(m as Model<'anthropic-messages'>, ctx, opts) })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const system = JSON.stringify(bodies[0].system), history = JSON.stringify(bodies[0].messages)
    expect(system).toContain('SYSTEM_ONE'); expect(system).toContain('SYSTEM_TWO'); expect(system).not.toContain('ANCHOR_TEXT'); expect(system).not.toContain('DEPTH_TEXT')
    expect(history).not.toContain('SYSTEM_ONE')
    expect(history.indexOf('ASSISTANT_ONE')).toBeLessThan(history.indexOf('ANCHOR_TEXT'))
    expect(history.indexOf('ANCHOR_TEXT')).toBeLessThan(history.indexOf('USER_TWO'))
    expect(history.indexOf('USER_TWO')).toBeLessThan(history.indexOf('DEPTH_TEXT'))
    expect(history.indexOf('DEPTH_TEXT')).toBeLessThan(history.indexOf('ASSISTANT_TWO'))
    expect((bodies[0].messages as { role: string }[]).map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'user', 'user', 'assistant'])
  })

  it('自定义接口发送一次完整消息，关闭系统指令后不会补回', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBeNull()
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>)
      const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: testModel.id, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
      return new Response(chunk({ role: 'assistant', content: '可用' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const result = await executeOnce({
      model: testModel, messages: inputMessages().slice(1), signal: new AbortController().signal,
      options: { apiKey: 'unused', headers: { Authorization: null }, fetch: fetchFn, maxTokens: 64 }, onText: () => {},
      streamFn: (m, ctx, opts) => compatibleStream(m as Model<'openai-completions'>, ctx, opts),
    })
    expect(result).toMatchObject({ status: 'succeeded', text: '可用' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(bodies[0].messages).toEqual([{ role: 'user', content: '已编辑的问题' }])
    expect(bodies[0].tools).toBeUndefined()
  })
})
