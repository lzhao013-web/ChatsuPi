import { expect, it, vi } from 'vitest'
import { inputMessages } from '../../test-fixtures/pi'
import { goCatalogEntry } from '../../test-fixtures/opencode-go'
import { modelOutputLimit, type ModelSettings } from '../contracts/model'
import { listConnectionModels } from './connection-models'
import { executeOnce } from './execute'
import { modelOutputLimits, resolveChatModel, resolveContextWindow, resolveThinkingCapability } from './models'

const settings = (modelId: string): ModelSettings => ({ provider: { kind: 'opencode-go', modelId }, maxTokens: 4096, temperature: null })
const key = 'synthetic-go-key'
const sessionId = 'synthetic-go-session'
const go = { kind: 'opencode-go', id: crypto.randomUUID(), name: 'Go' } as const

it.each([
  ['deepseek-v4-pro', 'high', 'openai/v1/chat/completions', 'authorization', { model: 'deepseek-v4-pro', max_tokens: 4096, reasoning_effort: 'high' }],
  ['gpt-6-luna', 'high', 'openai/v1/responses', 'authorization', { model: 'gpt-6-luna', max_output_tokens: 4096, reasoning: { effort: 'high' } }],
  ['minimax-m3', 'high', 'anthropic/v1/messages', 'x-api-key', { model: 'minimax-m3', max_tokens: 4096, thinking: { type: 'enabled' } }],
  ['gemini-4-argon', 'high', 'google/v1beta/models/gemini-4-argon:streamGenerateContent', 'x-goog-api-key', { generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'HIGH' } } }],
  ['online-default', undefined, 'openai/v1/chat/completions', 'authorization', { model: 'online-default', max_tokens: 4096 }],
  ['online-effort', 'high', 'openai/v1/chat/completions', 'authorization', { model: 'online-effort', max_tokens: 4096, reasoning_effort: 'high' }],
] as const)('%s 使用对应的 Go 接口、凭据和思考字段', async (modelId, thinkingLevel, path, header, fields) => {
  if (modelId === 'online-default' || modelId === 'online-effort') {
    await listConnectionModels(go, { fetch: async () => Response.json({ data: [goCatalogEntry(modelId, { effort: thinkingLevel ? ['none', 'high'] : undefined })] }) })
  }
  for (const requestMode of ['streaming', 'non-streaming'] as const) {
    const resolved = resolveChatModel({ ...settings(modelId), requestMode, thinkingLevel })
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { message: '模拟服务拒绝请求' } }, { status: 403 }))
    await executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal,
      options: { apiKey: key, sessionId, maxTokens: 4096, reasoning: resolved.reasoning, fetch: fetcher } })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [input, init] = fetcher.mock.calls[0]
    const url = new URL(String(input))
    const streaming = requestMode === 'streaming'
    const google = path.includes(':streamGenerateContent')
    const target = streaming ? path : path.replace(':streamGenerateContent', ':generateContent')
    expect(url.origin + url.pathname).toBe(`https://opencode.ai/inference/go/${target}`)
    const headers = new Headers(init?.headers)
    expect(headers.get(header)).toBe(header === 'authorization' ? `Bearer ${key}` : key)
    expect(headers.get('x-opencode-session')).toBe(sessionId)
    const payload = JSON.parse(String(init?.body))
    expect(payload).toMatchObject(fields)
    if (thinkingLevel === undefined) expect(payload).not.toHaveProperty('reasoning_effort')
    expect(payload.stream).toBe(google ? undefined : streaming)
    expect(url.searchParams.get('alt')).toBe(google && streaming ? 'sse' : null)
  }
})

it('查询公开目录不发送凭据，只导入支持的聊天模型和官方容量', async () => {
  const id = 'new-go-chat'
  const entry = goCatalogEntry(id, { context: 120_000, output: 12_000, effort: ['none', 'high'] })
  const gemini = goCatalogEntry('gemini-4-argon', { protocol: 'generate-content' })
  gemini.modalities.input = ['text', 'image']
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [entry,
    { ...gemini, recommended_api: 'interactions', api: { ...gemini.api, interactions: {} } },
    goCatalogEntry('unsupported', { protocol: 'interactions' }), { ...entry, id: 'embedding', type: 'embedding' }, { id: 'incomplete' },
  ] }))
  expect(await listConnectionModels(go, { fetch: fetcher, apiKey: key })).toEqual([
    { id, name: entry.name }, { id: gemini.id, name: gemini.name },
  ])
  expect(fetcher).toHaveBeenCalledWith('https://opencode.ai/inference/go/v1/models', expect.objectContaining({ redirect: 'error', headers: { Accept: 'application/json' } }))
  const config = settings(id)
  expect(resolveContextWindow(config)).toEqual({ source: 'opencode-go', contextWindow: 120_000 })
  expect(modelOutputLimit(modelOutputLimits, config.provider)).toBe(12_000)
  expect(() => resolveChatModel({ ...config, maxTokens: 12_001 })).toThrow('12000')
  expect(resolveThinkingCapability(config).levels).toEqual(['off', 'high'])
  expect(resolveChatModel(config).model.input).toContain('image')
  expect(resolveChatModel(settings(gemini.id)).model).toMatchObject({ api: 'google-generative-ai', input: ['text', 'image'] })
})

it('目录刷新失败不替换已获取的容量，移出的模型不再列出但仍可解析', async () => {
  const id = 'old-go-chat'
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [goCatalogEntry(id)] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id, object: 'model' }] }))
    .mockResolvedValueOnce(Response.json({ data: [goCatalogEntry('latest-go-chat', { output: 49_152 })] }))
  const saveGoCatalog = vi.fn()
  const options = { fetch: fetcher, saveGoCatalog }
  await listConnectionModels(go, options)
  await expect(listConnectionModels(go, options)).rejects.toThrow('所需的目录信息')
  expect(saveGoCatalog).toHaveBeenCalledTimes(1)
  expect(modelOutputLimits.opencodeGo[id]).toBe(16_384)
  expect(await listConnectionModels(go, options)).toEqual([{ id: 'latest-go-chat', name: '目录模型 latest-go-chat' }])
  expect(resolveChatModel(settings(id)).model.id).toBe(id)
  expect(saveGoCatalog.mock.lastCall?.[0]).toEqual(expect.arrayContaining([
    expect.objectContaining({ id }), expect.objectContaining({ id: 'latest-go-chat' }),
  ]))
})

it('未刷新仍使用 Pi 对旧 Go 模型的协议适配，未知模型不能发送', () => {
  expect(resolveThinkingCapability(settings('hy4')).levels).toEqual(['off', 'high'])
  expect(() => resolveChatModel(settings('unknown-go-model'))).toThrow('获取最新列表')
  expect(() => resolveChatModel({ ...settings('hy4'), thinkingLevel: 'max' })).toThrow('档位')
  expect(() => resolveChatModel({ ...settings('claude-haiku-5-5'), temperature: 0 })).toThrow('Temperature')
  expect(() => resolveChatModel({ ...settings('gpt-6-luna'), maxTokens: 8 })).toThrow('16')
})
