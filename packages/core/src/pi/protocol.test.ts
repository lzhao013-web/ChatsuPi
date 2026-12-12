import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamSimple as anthropicStream } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as compatibleStream } from '@earendil-works/pi-ai/api/openai-completions'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import type { Model } from '@earendil-works/pi-ai'
import { executeOnce } from './execute'
import { assistant, inputMessages, testModel } from '../../test-fixtures/pi'
import { randomUUID } from 'node:crypto'
import type { Entity, Session } from '../contracts/chat'
import { ModuleRegistry } from '../modules/registry'
import { compileContext } from '../context/compile'
import { requestFields, toPiMessages } from './messages'
import { resolveChatModel } from './models'
import type { ModelSettings } from '../contracts/model'

// 保留真实 pi 和供应商 SDK，仅替换 HTTP 边界。结果不能宣称为远端模型验收。
afterEach(() => { vi.unstubAllGlobals() })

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
    vi.stubGlobal('fetch', fetchFn)
    const result = await executeOnce({
      model, messages, signal: new AbortController().signal,
      options: { apiKey: 'test-not-a-real-key', maxTokens: 64 },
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
    vi.stubGlobal('fetch', fetchFn)
    await executeOnce({ model, messages: inputMessages(), signal: new AbortController().signal, budget: { requests: 2, calls: 4, milliseconds: 180_000 },
      options: { apiKey: 'test-not-real', maxTokens: 64 },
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
    const compiled = await compileContext(entity, session, new ModuleRegistry())
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string))
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), { status: 503, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchFn)
    await executeOnce({ model, messages: toPiMessages(compiled.messages, model), signal: new AbortController().signal,
      options: { apiKey: 'test-not-real', maxTokens: 64 },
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
    vi.stubGlobal('fetch', fetchFn)
    const result = await executeOnce({
      model: testModel, messages: inputMessages().slice(1), signal: new AbortController().signal,
      options: { apiKey: 'unused', headers: { Authorization: null }, maxTokens: 64 },
      streamFn: (m, ctx, opts) => compatibleStream(m as Model<'openai-completions'>, ctx, opts),
    })
    expect(result).toMatchObject({ status: 'succeeded', text: '可用' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(bodies[0].messages).toEqual([{ role: 'user', content: '已编辑的问题' }])
    expect(bodies[0].tools).toBeUndefined()
  })

  it('不同思考协议精确序列化且默认模式不发送多余字段，快照完整保留', async () => {
    async function capture(settings: ModelSettings): Promise<{ body: Record<string, unknown>; snapshot: Record<string, unknown> }> {
      const { model, streamFn, reasoning } = resolveChatModel(settings)
      const bodies: Record<string, unknown>[] = []
      let capturedSnapshot = ''
      const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
        bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>)
        return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), { status: 503, headers: { 'content-type': 'application/json' } })
      })
      vi.stubGlobal('fetch', fetchFn)
      await executeOnce({
        model, streamFn, messages: inputMessages(), signal: new AbortController().signal,
        options: {
          apiKey: 'test-not-real', maxTokens: settings.maxTokens ?? undefined,
          ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
          ...(reasoning === undefined ? {} : { reasoning }),
          onPayload: (payload) => { capturedSnapshot = requestFields(payload); return undefined },
        },
      })
      expect(fetchFn).toHaveBeenCalledTimes(1)
      return { body: bodies[0], snapshot: JSON.parse(capturedSnapshot) as Record<string, unknown> }
    }

    // 1. 自定义兼容接口默认不发思考字段；xhigh 原样发送不降级；off 发 "none"
    const localBase: ModelSettings = { provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', modelId: 'local-qwen', authMode: 'none' }, maxTokens: 512, temperature: null }
    const defaultLocal = await capture(localBase)
    expect(defaultLocal.body.reasoning_effort).toBeUndefined()
    expect(defaultLocal.body.chat_template_kwargs).toBeUndefined()
    const xhighLocal = await capture({ ...localBase, thinkingLevel: 'xhigh' })
    expect(xhighLocal.body.reasoning_effort).toBe('xhigh')
    expect(xhighLocal.snapshot.reasoning_effort).toBe('xhigh')
    const offLocal = await capture({ ...localBase, thinkingLevel: 'off' })
    expect(offLocal.body.reasoning_effort).toBe('none')
    expect(offLocal.snapshot.reasoning_effort).toBe('none')

    // 2. llama.cpp / vLLM Chat Template 开关协议
    const ctOn = await capture({ ...localBase, capabilities: { thinkingControl: 'chat-template' }, thinkingLevel: 'high' })
    expect(ctOn.body.chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })
    expect(ctOn.body.reasoning_effort).toBeUndefined()
    expect(ctOn.snapshot.chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })
    const ctOff = await capture({ ...localBase, capabilities: { thinkingControl: 'chat-template' }, thinkingLevel: 'off' })
    expect(ctOff.body.chat_template_kwargs).toEqual({ enable_thinking: false, preserve_thinking: true })

    const custom = { ...localBase, capabilities: { thinkingControl: 'chat-template' as const, chatTemplateThinking: {
      field: 'reasoning_mode', on: 'enabled', fixed: [{ field: 'keep_trace', value: false }],
    } } }
    const customOn = await capture({ ...custom, thinkingLevel: 'high' })
    expect(customOn.body.chat_template_kwargs).toEqual({ reasoning_mode: 'enabled', keep_trace: false })
    expect(customOn.snapshot.chat_template_kwargs).toEqual(customOn.body.chat_template_kwargs)
    expect(customOn.body.reasoning_effort).toBeUndefined()
    expect((await capture({ ...custom, thinkingLevel: 'off' })).body.chat_template_kwargs).toEqual({ keep_trace: false })
    expect((await capture({ ...custom, thinkingLevel: 'off', capabilities: { ...custom.capabilities, chatTemplateThinking: { field: 'reasoning_mode', on: 1, fixed: [] } } })).body.chat_template_kwargs).toBeUndefined()
    expect((await capture(custom)).body.chat_template_kwargs).toBeUndefined()

    // 3. 通义 Token Plan CN：分档与开关
    const qwenMax: ModelSettings = { provider: { kind: 'openai-compatible', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.8-max' }, maxTokens: 1024, temperature: null }
    const qwenDefault = await capture(qwenMax)
    expect(qwenDefault.body.enable_thinking).toBeUndefined()
    expect(qwenDefault.body.reasoning_effort).toBeUndefined()
    const qwenOff = await capture({ ...qwenMax, thinkingLevel: 'off' })
    expect(qwenOff.body.enable_thinking).toBe(false)
    expect(qwenOff.body.reasoning_effort).toBeUndefined()
    expect(qwenOff.snapshot.enable_thinking).toBe(false)
    const qwenEffort = await capture({ ...qwenMax, thinkingLevel: 'xhigh' })
    expect(qwenEffort.body.enable_thinking).toBe(true)
    expect(qwenEffort.body.reasoning_effort).toBe('xhigh')
    expect(qwenEffort.snapshot.enable_thinking).toBe(true)
    const qwenToggleOff = await capture({ provider: { kind: 'openai-compatible', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.6-plus' }, maxTokens: 1024, temperature: null, thinkingLevel: 'off' })
    expect(qwenToggleOff.body.enable_thinking).toBe(false)
    expect(qwenToggleOff.body.reasoning_effort).toBeUndefined()

    // 4. 智谱 Coding CN & 小米 Token Plan CN
    const zaiEffort = await capture({ provider: { kind: 'openai-compatible', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', modelId: 'glm-5.3' }, maxTokens: 1024, temperature: null, thinkingLevel: 'high' })
    expect(zaiEffort.body.thinking).toEqual({ type: 'enabled', clear_thinking: false })
    expect(zaiEffort.body.reasoning_effort).toBe('high')
    const mimoOff = await capture({ provider: { kind: 'openai-compatible', baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1', modelId: 'mimo-v2.6-pro' }, maxTokens: 1024, temperature: null, thinkingLevel: 'off' })
    expect(mimoOff.body.thinking).toEqual({ type: 'disabled' })
    expect(mimoOff.body.reasoning_effort).toBeUndefined()

    // 5. OpenCode Go：deepseek-v4-pro 与 hy4
    const opencodeDs = await capture({ provider: { kind: 'openai-compatible', baseUrl: 'https://opencode.ai/inference/go/openai/v1', modelId: 'deepseek-v4-pro' }, maxTokens: 1024, temperature: null, thinkingLevel: 'max' })
    expect(opencodeDs.body.thinking).toEqual({ type: 'enabled' })
    expect(opencodeDs.body.reasoning_effort).toBe('max')
    const opencodeHyOff = await capture({ provider: { kind: 'openai-compatible', baseUrl: 'https://opencode.ai/inference/go/openai/v1', modelId: 'hy4' }, maxTokens: 1024, temperature: null, thinkingLevel: 'off' })
    expect(opencodeHyOff.body.reasoning_effort).toBe('none')

    const ling: ModelSettings = { provider: { kind: 'openai-compatible', baseUrl: 'https://api.ant-ling.com/v1', modelId: 'Ling-3.0-flash' }, maxTokens: 1024, temperature: null }
    expect((await capture(ling)).body.thinking).toBeUndefined()
    const lingOff = await capture({ ...ling, thinkingLevel: 'off' })
    expect(lingOff.body.thinking).toEqual({ type: 'disabled' })
    expect(lingOff.snapshot.thinking).toEqual(lingOff.body.thinking)
    expect((await capture({ ...ling, thinkingLevel: 'high' })).body.thinking).toEqual({ type: 'enabled' })

    // 6. Anthropic：默认省略 thinking，off 发 disabled，自适应与预算制分别正确映射
    const claudeBase: ModelSettings = { provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, maxTokens: 2048, temperature: null }
    const claudeDefault = await capture(claudeBase)
    expect(claudeDefault.body.thinking).toBeUndefined()
    expect(claudeDefault.body.output_config).toBeUndefined()
    const claudeOff = await capture({ ...claudeBase, thinkingLevel: 'off' })
    expect(claudeOff.body.thinking).toEqual({ type: 'disabled' })
    const claudeMax = await capture({ ...claudeBase, thinkingLevel: 'max' })
    expect(claudeMax.body.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(claudeMax.body.output_config).toEqual({ effort: 'max' })
    expect(claudeMax.snapshot.output_config).toEqual({ effort: 'max' })
    const claudeBudget = await capture({ provider: { kind: 'anthropic', modelId: 'claude-haiku-4-5' }, maxTokens: 4096, temperature: null, thinkingLevel: 'low' })
    expect(claudeBudget.body.thinking).toEqual({ type: 'enabled', budget_tokens: 2048, display: 'summarized' })
  })
})
