import { describe, expect, it } from 'vitest'
import { builtinConnectionModels, modelOutputLimits, resolveAutomaticImageInput, resolveContextWindow, resolveThinkingCapability } from './model-catalog'
import { modelOutputLimit } from '../contracts/model'
import { resolveChatModel } from './models'
import type { ModelSettings } from '../contracts/model'

const settings = (baseUrl: string, modelId: string): ModelSettings => ({
  provider: { kind: 'openai-compatible', baseUrl, modelId, authMode: 'none' }, maxTokens: 65536, temperature: 1.5,
})

describe('使用连接和模型 ID 自动解析 Pi 目录，不增加目录关联配置', () => {
  it('首次接入只使用服务商或完整接口地址匹配的内置目录，不按域名猜测', () => {
    for (const kind of ['anthropic', 'google-gemini', 'google-vertex', 'chatgpt-subscription', 'opencode-go'] as const) {
      const entries = builtinConnectionModels({ kind })
      expect(entries.length).toBeGreaterThan(0)
      expect(new Set(entries.map(m => m.id)).size).toBe(entries.length)
    }
    const compatible = (baseUrl: string) => builtinConnectionModels({ kind: 'openai-compatible', baseUrl })
    expect(compatible('https://api.openai.com/v1/')).toContainEqual({ id: 'gpt-4o', name: expect.any(String) })
    expect(compatible('https://api.openai.com/v1/proxy')).toEqual([])
    expect(compatible('http://127.0.0.1:11434/v1')).toEqual([])
    expect(compatible('https://proxy.example/v1')).toEqual([])
  })

  it('新模型按当前连接的精确地址和模型 ID 识别输出上限，不把同名目录值用于中转', () => {
    expect(modelOutputLimit(modelOutputLimits, { kind: 'anthropic', modelId: 'claude-fable-5' })).toBe(128000)
    expect(modelOutputLimit(modelOutputLimits, settings('https://api.openai.com/v1/', 'gpt-4o').provider)).toBe(16384)
    expect(modelOutputLimit(modelOutputLimits, settings('https://api.openai.com/v1', 'gpt-5.1').provider)).toBe(128000)
    expect(modelOutputLimit(modelOutputLimits, settings('https://proxy.example/v1', 'gpt-4o').provider)).toBeUndefined()
    expect(modelOutputLimit(modelOutputLimits, settings('https://api.openai.com/v1/proxy', 'gpt-4o').provider)).toBeUndefined()
    expect(modelOutputLimit(modelOutputLimits, settings('https://api.openai.com/v1', 'constructor').provider)).toBeUndefined()
    expect(modelOutputLimit(modelOutputLimits, settings('https://api.openai.com/v1', 'my-gpt-4o').provider)).toBeUndefined()
  })

  it('兼容接口优先匹配 Pi 地址，中转只接受精确 ID 一致的图片声明', () => {
    const official = settings('https://api.openai.com/v1/', 'gpt-4o')
    expect(resolveChatModel(official).model.input).toEqual(['text', 'image'])
    expect(resolveAutomaticImageInput(official.provider)).toEqual({ supported: true, source: 'pi-endpoint' })
    const proxy = (id: string) => settings('https://proxy.example/v1', id)
    expect(resolveAutomaticImageInput(proxy('MiniMax-M3').provider)).toEqual({ supported: true, source: 'pi-model-id' })
    expect(resolveAutomaticImageInput(proxy('MiniMax-M2.7').provider)).toEqual({ supported: false, source: 'pi-model-id' })
    expect(resolveAutomaticImageInput(proxy('zai-org/GLM-5.3').provider)).toEqual({ supported: null, source: 'ambiguous' })
    expect(resolveAutomaticImageInput(proxy('my-gpt-4o').provider)).toEqual({ supported: null, source: 'unknown' })
    expect(resolveChatModel(proxy('zai-org/GLM-5.3')).model.input).toEqual(['text'])
    expect(resolveChatModel(proxy('MiniMax-M3')).model).toMatchObject({ input: ['text', 'image'], api: 'openai-completions', baseUrl: 'https://proxy.example/v1' })
  })
  it('Google 原生连接沿用 Pi 声明的图片能力，手动仅文本仍生效', () => {
    for (const provider of [
      { kind: 'google-gemini', modelId: 'gemini-2.5-flash' },
      { kind: 'google-vertex', modelId: 'gemini-3-flash-preview', vertex: { mode: 'express' } },
    ] as const) {
      const config = { provider, maxTokens: 256, temperature: null }
      expect(resolveChatModel(config).model.input).toContain('image')
      expect(resolveChatModel({ ...config, capabilities: { imageInput: false } }).model.input).toEqual(['text'])
    }
  })
  it('手动覆盖优先于服务声明，服务明确的仅文本或冲突不能被 Pi 同名模型覆盖', () => {
    const config = settings('https://proxy.example/v1', 'gpt-4o')
    expect(resolveChatModel(config, false).model.input).toEqual(['text'])
    expect(resolveChatModel(config, null).model.input).toEqual(['text'])
    expect(resolveChatModel({ ...config, capabilities: { imageInput: true } }, false).model.input).toContain('image')
    expect(resolveChatModel({ ...config, capabilities: { imageInput: false } }, true).model.input).toEqual(['text'])
    expect(resolveChatModel(settings('https://proxy.example/v1', 'new-model'), true).model.input).toContain('image')
  })
  it('按接口确定平台，同一个 GPT-5.1 ID 使用该平台的窗口', () => {
    expect(resolveContextWindow(settings('https://api.openai.com/v1/', 'gpt-5.1'))).toEqual({ contextWindow: 400000, source: 'pi-endpoint' })
    expect(resolveContextWindow(settings('https://openrouter.ai/api/v1/', 'anthropic/claude-sonnet-4.5'))).toEqual({ contextWindow: 1000000, source: 'pi-endpoint' })
    expect(resolveContextWindow(settings('https://api.groq.com/openai/v1', 'gpt-5.1'))).toEqual({ contextWindow: null, source: 'unknown' })
  })
  it('自定义中转按精确 ID 继承一致的窗口，不改写请求模型、协议和参数能力', () => {
    const config = settings('https://proxy.example/v1', 'gpt-4o')
    const before = structuredClone(config)
    expect(resolveContextWindow(config)).toEqual({ contextWindow: 128000, source: 'pi-model-id' })
    const { model } = resolveChatModel(config)
    expect(model).toMatchObject({ id: 'gpt-4o', baseUrl: 'https://proxy.example/v1', api: 'openai-completions', contextWindow: 0, maxTokens: 65536 })
    expect(config).toEqual(before)
    expect(resolveContextWindow(settings('http://127.0.0.1:8080/v1', 'claude-haiku-4-5'))).toEqual({ contextWindow: 200000, source: 'pi-model-id' })
  })
  it('歧义模型与未知别名保持未知，不去掉前缀或猜测容量', () => {
    expect(resolveContextWindow(settings('https://proxy.example/v1', 'gpt-5.1'))).toEqual({ contextWindow: null, source: 'ambiguous' })
    expect(resolveContextWindow(settings('https://api.openai.com.evil.test/v1', 'gpt-5.1'))).toEqual({ contextWindow: null, source: 'ambiguous' })
    expect(resolveContextWindow(settings('https://proxy.example/v1', 'my-gpt-4o'))).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveChatModel(settings('https://proxy.example/v1', 'my-gpt-4o')).model.contextWindow).toBe(0)
  })
  it('手动覆盖优先且逐模型解析，不把上次识别结果带到下一模型', () => {
    const config = settings('https://api.openai.com/v1', 'gpt-5.1')
    expect(resolveContextWindow({ ...config, capabilities: { contextWindow: 262144 } })).toEqual({ contextWindow: 262144, source: 'manual' })
    expect(resolveContextWindow(config)).toEqual({ contextWindow: 400000, source: 'pi-endpoint' })
    expect(resolveContextWindow({ ...config, provider: { ...config.provider, modelId: 'future-model-not-in-catalog' } })).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveContextWindow({ ...config, provider: { kind: 'anthropic', modelId: 'claude-haiku-4-5' } })).toEqual({ contextWindow: 200000, source: 'pi-endpoint' })
  })
  it('按连接与模型 ID 自动识别 Anthropic、国内 Token Plan 与 OpenCode Go 的思考协议和档位', () => {
    expect(resolveThinkingCapability({ provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, maxTokens: 8192, temperature: null })).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'low', 'medium', 'high', 'max'], protocol: 'anthropic-adaptive', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability({ provider: { kind: 'anthropic', modelId: 'claude-fable-5' }, maxTokens: 8192, temperature: null })).toEqual({
      supported: true, mode: 'levels', levels: ['low', 'medium', 'high', 'xhigh', 'max'], protocol: 'anthropic-adaptive', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability({ provider: { kind: 'anthropic', modelId: 'claude-haiku-4-5' }, maxTokens: 8192, temperature: null })).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'minimal', 'low', 'medium', 'high'], protocol: 'anthropic-budget', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'qwen3.8-max'))).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'low', 'medium', 'xhigh'], protocol: 'qwen-effort', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'qwen3.6-plus'))).toEqual({
      supported: true, mode: 'toggle', levels: ['off', 'high'], protocol: 'qwen', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://open.bigmodel.cn/api/coding/paas/v4', 'glm-5.3'))).toEqual({
      supported: true, mode: 'levels', levels: ['low', 'high', 'max'], protocol: 'zai-effort', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://open.bigmodel.cn/api/coding/paas/v4', 'glm-5.4'))).toEqual({
      supported: true, mode: 'levels', levels: ['low', 'high', 'max'], protocol: 'zai-effort', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://token-plan-cn.xiaomimimo.com/v1', 'mimo-v2.6-pro'))).toEqual({
      supported: true, mode: 'toggle', levels: ['off', 'high'], protocol: 'deepseek', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://api.kimi.com/coding/v1', 'k3.1-pro'))).toEqual({
      supported: true, mode: 'levels', levels: ['low', 'high', 'max'], protocol: 'openai', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://api.deepseek.com/v1', 'deepseek-v4-pro'))).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'high', 'max'], protocol: 'deepseek-effort', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://opencode.ai/inference/go/openai/v1', 'glm-5.3'))).toEqual({
      supported: true, mode: 'levels', levels: ['low', 'high', 'max'], protocol: 'openai', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://opencode.ai/inference/go/openai/v1', 'deepseek-v4-pro'))).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'high', 'max'], protocol: 'deepseek-effort', source: 'pi-endpoint',
    })
    expect(resolveThinkingCapability(settings('https://opencode.ai/inference/go/openai/v1', 'hy4'))).toEqual({
      supported: true, mode: 'levels', levels: ['off', 'high'], protocol: 'openai', source: 'pi-endpoint',
    })
  })
  it('OpenCode Go 目录移除 hy3 后，兼容连接保留模型 ID 并使用通用思考协议', () => {
    const config = settings('https://opencode.ai/inference/go/openai/v1', 'hy3')
    expect(resolveThinkingCapability(config)).toMatchObject({ supported: true, mode: 'levels', protocol: 'auto-openai', source: 'custom' })
    expect(resolveChatModel(config).model.id).toBe('hy3')
  })
  it.each([
    { kind: 'anthropic', modelId: 'claude-sonnet-4-5' },
    { kind: 'chatgpt-subscription', modelId: 'gpt-5' },
    { kind: 'google-vertex', modelId: 'gemini-2.5-flash', vertex: { mode: 'express' } },
  ] as const)('官方目录不再包含 $modelId 时，不替换模型 ID 或忽略已选思考档位', (provider) => {
    const config: ModelSettings = { provider, maxTokens: provider.kind === 'chatgpt-subscription' ? null : 4096, temperature: null }
    expect(resolveContextWindow(config)).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveChatModel(config).model.id).toBe(provider.modelId)
    expect(() => resolveChatModel({ ...config, thinkingLevel: 'low' })).toThrow('不支持思考控制')
  })
  it('新版百灵目录识别 Ling 3 的思考开关，不把旧模型改写为新 ID', () => {
    const endpoint = 'https://api.ant-ling.com/v1'
    expect(resolveThinkingCapability(settings(endpoint, 'Ling-3.0-flash'))).toEqual({
      supported: true, mode: 'toggle', levels: ['off', 'high'], protocol: 'deepseek', source: 'pi-endpoint',
    })
    const legacy = settings(endpoint, 'Ling-2.6-1T')
    expect(resolveContextWindow(legacy)).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveChatModel(legacy).model).toMatchObject({ id: 'Ling-2.6-1T', baseUrl: endpoint })
  })
  it.each([
    ['token-plan.cn-beijing.maas.aliyuncs.com', 'token-plan.maas.qianwenaiapi.com'],
    ['token-plan.ap-southeast-1.maas.aliyuncs.com', 'token-plan.maas.qwencloudapi.com'],
  ])('Qwen Token Plan 从新旧网关识别模型能力，不改写旧网关的请求地址：%s', (legacy, current) => {
    for (const host of [legacy, current]) {
      const url = `https://${host}/compatible-mode/v1`
      const config = settings(url, 'qwen3.8-max')
      expect(resolveThinkingCapability(config)).toMatchObject({ protocol: 'qwen-effort', source: 'pi-endpoint', levels: ['off', 'low', 'medium', 'xhigh'] })
      expect(resolveContextWindow(config)).toEqual({ contextWindow: 1000000, source: 'pi-endpoint' })
      expect(modelOutputLimit(modelOutputLimits, config.provider)).toBe(131072)
      expect(resolveChatModel(config).model.baseUrl).toBe(url)
    }
  })
  it('本地 llama.cpp 与自定义中转默认使用通用兼容模式，手动协议覆盖优先', () => {
    const local = settings('http://127.0.0.1:8080/v1', 'Qwen3-32B-Q4_K_M')
    expect(resolveThinkingCapability(local)).toMatchObject({ supported: true, mode: 'levels', protocol: 'auto-openai', source: 'custom' })
    expect(resolveThinkingCapability({ ...local, capabilities: { thinkingControl: 'chat-template' } })).toEqual({
      supported: true, mode: 'toggle', levels: ['off', 'high'], protocol: 'chat-template', source: 'manual',
    })
    expect(resolveThinkingCapability({ ...local, capabilities: { thinkingControl: 'none' } })).toEqual({
      supported: false, mode: 'none', levels: [], protocol: 'none', source: 'manual',
    })
  })
})
