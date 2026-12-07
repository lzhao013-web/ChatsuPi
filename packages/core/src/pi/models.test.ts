import { describe, expect, it } from 'vitest'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { modelSettingsSchema, type ModelSettings } from '../contracts/model'
import { resolveChatModel } from './models'

const settings: ModelSettings = { provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', modelId: 'custom-large-model', authMode: 'none' }, maxTokens: 65536, temperature: 1.5 }

describe('模型能力而非统一上限', () => {
  it('旧配置不需要能力字段，兼容接口允许大输出和服务自定温度', () => {
    expect(modelSettingsSchema.parse(settings)).toEqual(settings)
    const { model } = resolveChatModel(settings)
    expect(model.maxTokens).toBe(65536)
    expect(model.contextWindow).toBe(0)
    expect(model).not.toHaveProperty('capabilities')
  })
  it('可显式声明兼容接口支持图片，也能关闭已识别模型的图片输入', () => {
    expect(resolveChatModel(settings).model.input).toEqual(['text'])
    expect(resolveChatModel({ ...settings, capabilities: { imageInput: true } }).model.input).toEqual(['text', 'image'])
    const native = anthropicProvider().getModels().find(model => model.input.includes('image'))!
    const known: ModelSettings = { provider: { kind: 'anthropic', modelId: native.id }, maxTokens: 256, temperature: null }
    expect(resolveChatModel(known).model.input).toContain('image')
    expect(resolveChatModel({ ...known, capabilities: { imageInput: false } }).model.input).toEqual(['text'])
  })
  it('输出仍要求正安全整数，温度不接受 NaN 或无穷大', () => {
    for (const maxTokens of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) expect(modelSettingsSchema.safeParse({ ...settings, maxTokens }).success).toBe(false)
    for (const temperature of [NaN, Infinity, -Infinity]) expect(modelSettingsSchema.safeParse({ ...settings, temperature }).success).toBe(false)
  })
  it('已知模型使用目录能力，未知 Anthropic ID 不被目录白名单拒绝', () => {
    const known = anthropicProvider().getModels()[0]
    const config = { ...settings, provider: { kind: 'anthropic' as const, modelId: known.id }, temperature: null, maxTokens: known.maxTokens }
    expect(resolveChatModel(config).model.contextWindow).toBe(known.contextWindow)
    expect(() => resolveChatModel({ ...config, maxTokens: known.maxTokens + 1 })).toThrow('最大输出')
    const unknown = resolveChatModel({ ...config, provider: { kind: 'anthropic', modelId: 'future-model-not-in-catalog' } }).model
    expect(unknown.id).toBe('future-model-not-in-catalog'); expect(unknown.contextWindow).toBe(0)
    expect(() => resolveChatModel({ ...config, temperature: 1.5 })).toThrow('Temperature')
  })
  it('显式能力参与校验，不用固定 32k 代替未知上下文', () => {
    const config = { ...settings, capabilities: { contextWindow: 262144, maxOutputTokens: 131072, temperatureMin: 0, temperatureMax: 2 } }
    expect(resolveChatModel(config).model).toMatchObject({ contextWindow: 262144, maxTokens: 131072 })
    expect(() => resolveChatModel({ ...config, maxTokens: 131073 })).toThrow('131072')
    expect(() => resolveChatModel({ ...config, temperature: 2.1 })).toThrow('Temperature')
    expect(modelSettingsSchema.safeParse({ ...settings, capabilities: { temperatureMin: 2, temperatureMax: 1 } }).success).toBe(false)
  })
  it('模板参数允许省略单侧值，但拒绝重复、非法字段名和无效值', () => {
    const template = { field: 'reasoning_mode', on: 'enabled', fixed: [{ field: 'keep_trace', value: false }] }
    const parses = (chatTemplateThinking: unknown) => modelSettingsSchema.safeParse({ ...settings, capabilities: { thinkingControl: 'chat-template', chatTemplateThinking } }).success
    expect(parses(template)).toBe(true)
    expect(parses({ ...template, on: undefined, off: undefined })).toBe(false)
    expect(parses({ ...template, field: '__proto__' })).toBe(false)
    expect(parses({ ...template, on: Infinity })).toBe(false)
    expect(parses({ ...template, fixed: [{ field: 'reasoning_mode', value: true }] })).toBe(false)
  })
  it('思考强度严格按协议与模型能力校验，不静默降级或丢弃 Temperature', () => {
    expect(() => resolveChatModel({ ...settings, capabilities: { thinkingControl: 'anthropic-adaptive' } })).toThrow('不匹配')
    expect(() => resolveChatModel({ provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, maxTokens: 4096, temperature: null, capabilities: { thinkingControl: 'chat-template' } })).toThrow('不匹配')
    expect(() => resolveChatModel({ ...settings, capabilities: { thinkingControl: 'none' }, thinkingLevel: 'high' })).toThrow('不支持思考控制')
    expect(() => resolveChatModel({ ...settings, capabilities: { thinkingControl: 'chat-template' }, thinkingLevel: 'medium' })).toThrow('不支持当前所选思考强度')
    expect(() => resolveChatModel({ provider: { kind: 'openai-compatible', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.8-max', authMode: 'none' }, maxTokens: 4096, temperature: null, thinkingLevel: 'off' })).toThrow('不支持关闭思考')
    expect(() => resolveChatModel({ provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, maxTokens: 4096, temperature: 0.7, thinkingLevel: 'high' })).toThrow('Temperature')
    expect(() => resolveChatModel({ provider: { kind: 'anthropic', modelId: 'claude-haiku-4-5' }, maxTokens: 1024, temperature: null, capabilities: { maxOutputTokens: 1024 }, thinkingLevel: 'low' })).toThrow('2048')
    expect(resolveChatModel({ provider: { kind: 'anthropic', modelId: 'claude-sonnet-4-6' }, maxTokens: 4096, temperature: 0.7, thinkingLevel: 'off' }).reasoning).toBeUndefined()
  })
})
