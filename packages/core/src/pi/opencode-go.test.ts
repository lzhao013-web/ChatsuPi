import { expect, it, vi } from 'vitest'
import { inputMessages } from '../../test-fixtures/pi'
import { modelOutputLimit, type ModelSettings } from '../contracts/model'
import { listConnectionModels } from './connection-models'
import { executeOnce } from './execute'
import { modelOutputLimits, resolveChatModel, resolveContextWindow, resolveThinkingCapability } from './models'

const settings = (modelId: string): ModelSettings => ({ provider: { kind: 'opencode-go', modelId }, maxTokens: 4096, temperature: null })
const key = 'synthetic-go-key'
const sessionId = 'synthetic-go-session'

it.each([
  ['deepseek-v4-pro', 'openai/v1/chat/completions', 'authorization', { model: 'deepseek-v4-pro', max_tokens: 4096, reasoning_effort: 'high' }],
  ['gpt-6-luna', 'openai/v1/responses', 'authorization', { model: 'gpt-6-luna', max_output_tokens: 4096, reasoning: { effort: 'high' } }],
  ['minimax-m3', 'anthropic/v1/messages', 'x-api-key', { model: 'minimax-m3', max_tokens: 4096, thinking: { type: 'enabled' } }],
  ['gemini-4-argon', 'google/v1beta/models/gemini-4-argon:streamGenerateContent', 'x-goog-api-key', { generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'HIGH' } } }],
] as const)('%s 使用对应的 Go 接口、凭据和思考字段', async (modelId, path, header, fields) => {
  const resolved = resolveChatModel({ ...settings(modelId), thinkingLevel: 'high' })
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { message: '模拟服务拒绝请求' } }, { status: 403 }))
  await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, onText: () => {},
    options: { apiKey: key, sessionId, maxTokens: 4096, reasoning: resolved.reasoning, fetch: fetcher } })
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [input, init] = fetcher.mock.calls[0]
  const url = new URL(String(input))
  expect(url.origin + url.pathname).toBe(`https://opencode.ai/inference/go/${path}`)
  const headers = new Headers(init?.headers)
  expect(headers.get(header)).toBe(header === 'authorization' ? `Bearer ${key}` : key)
  expect(headers.get('x-opencode-session')).toBe(sessionId)
  expect(JSON.parse(String(init?.body))).toMatchObject(fields)
})

it('内置目录无需凭据，模型容量和协议按 Go 条目解析，未知模型不能发送', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const models = await listConnectionModels({ kind: 'opencode-go', id: crypto.randomUUID(), name: 'Go' }, { fetch: fetcher })
  expect(fetcher).not.toHaveBeenCalled()
  expect(models.map(({ id }) => id)).toContain('gemini-4-argon')
  for (const { id } of models) {
    const config = settings(id)
    const limit = modelOutputLimit(modelOutputLimits, config.provider)
    expect(limit).toBeGreaterThan(0)
    const { model } = resolveChatModel({ ...config, maxTokens: limit! })
    expect(model).toMatchObject({ provider: 'opencode-go', id, maxTokens: limit })
    expect(resolveContextWindow(config)).toEqual({ source: 'pi-endpoint', contextWindow: model.contextWindow })
  }
  expect(resolveThinkingCapability(settings('hy4')).levels).toEqual(['off', 'high'])
  expect(() => resolveChatModel(settings('unknown-go-model'))).toThrow('内置目录')
  expect(() => resolveChatModel({ ...settings('hy4'), thinkingLevel: 'max' })).toThrow('档位')
  expect(() => resolveChatModel({ ...settings('claude-haiku-5-5'), temperature: 0 })).toThrow('Temperature')
  expect(() => resolveChatModel({ ...settings('gpt-6-luna'), maxTokens: 8 })).toThrow('16')
})
