import { describe, expect, it } from 'vitest'
import { resolveContextWindow } from './model-catalog'
import { resolveChatModel } from './models'
import type { ModelSettings } from '../contracts/model'

const settings = (baseUrl: string, modelId: string): ModelSettings => ({
  provider: { kind: 'openai-compatible', baseUrl, modelId, authMode: 'none' }, maxTokens: 65536, temperature: 1.5,
})

describe('使用连接和模型 ID 自动解析 Pi 目录，不增加目录关联配置', () => {
  it('按接口确定平台，同一个 GPT-5 ID 使用该平台的窗口', () => {
    expect(resolveContextWindow(settings('https://api.openai.com/v1/', 'gpt-5'))).toEqual({ contextWindow: 400000, source: 'pi-endpoint' })
    expect(resolveContextWindow(settings('https://openrouter.ai/api/v1/', 'anthropic/claude-sonnet-4.5'))).toEqual({ contextWindow: 1000000, source: 'pi-endpoint' })
    expect(resolveContextWindow(settings('https://api.groq.com/openai/v1', 'gpt-5'))).toEqual({ contextWindow: null, source: 'unknown' })
  })
  it('自定义中转按精确 ID 继承一致的窗口，不改写请求模型、协议和参数能力', () => {
    const config = settings('https://proxy.example/v1', 'gpt-4o')
    const before = structuredClone(config)
    expect(resolveContextWindow(config)).toEqual({ contextWindow: 128000, source: 'pi-model-id' })
    const { model } = resolveChatModel(config)
    expect(model).toMatchObject({ id: 'gpt-4o', baseUrl: 'https://proxy.example/v1', api: 'openai-completions', contextWindow: 0, maxTokens: 65536 })
    expect(config).toEqual(before)
    expect(resolveContextWindow(settings('http://127.0.0.1:8080/v1', 'claude-sonnet-4-5'))).toEqual({ contextWindow: 200000, source: 'pi-model-id' })
  })
  it('歧义模型与未知别名保持未知，不去掉前缀或猜测容量', () => {
    expect(resolveContextWindow(settings('https://proxy.example/v1', 'gpt-5'))).toEqual({ contextWindow: null, source: 'ambiguous' })
    expect(resolveContextWindow(settings('https://api.openai.com.evil.test/v1', 'gpt-5'))).toEqual({ contextWindow: null, source: 'ambiguous' })
    expect(resolveContextWindow(settings('https://proxy.example/v1', 'my-gpt-4o'))).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveChatModel(settings('https://proxy.example/v1', 'my-gpt-4o')).model.contextWindow).toBe(0)
  })
  it('手动覆盖优先且逐模型解析，不把上次识别结果带到下一模型', () => {
    const config = settings('https://api.openai.com/v1', 'gpt-5')
    expect(resolveContextWindow({ ...config, capabilities: { contextWindow: 262144 } })).toEqual({ contextWindow: 262144, source: 'manual' })
    expect(resolveContextWindow(config)).toEqual({ contextWindow: 400000, source: 'pi-endpoint' })
    expect(resolveContextWindow({ ...config, provider: { ...config.provider, modelId: 'future-model-not-in-catalog' } })).toEqual({ contextWindow: null, source: 'unknown' })
    expect(resolveContextWindow({ ...config, provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-5' } })).toEqual({ contextWindow: 200000, source: 'pi-endpoint' })
  })
})
