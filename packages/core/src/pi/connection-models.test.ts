import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalConnection } from '../contracts/configuration'
import { listConnectionModels } from './connection-models'

const connection: GlobalConnection = { id: '30000000-0000-4000-8000-000000000001', name: '中转服务', kind: 'openai-compatible', baseUrl: 'https://models.example/api/v1/', authMode: 'api-key' }
afterEach(() => vi.unstubAllGlobals())

function mockFetch(...pages: unknown[]) {
  const fetcher = vi.fn()
  for (const page of pages) fetcher.mockResolvedValueOnce(Response.json(page))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('连接模型列表', () => {
  it('向连接的 models 路径请求，使用所属凭据，去重并保留可手填的模型 ID', async () => {
    const fetcher = mockFetch({ data: [{ id: 'model-b', name: '模型 B' }, { id: 'model-a' }, { id: 'model-b' }] })
    expect(await listConnectionModels(connection, { apiKey: 'synthetic-key' })).toEqual([{ id: 'model-a', name: 'model-a' }, { id: 'model-b', name: '模型 B' }])
    const [url, options] = fetcher.mock.calls[0]
    expect(url.toString()).toBe('https://models.example/api/v1/models')
    expect(options.headers).toMatchObject({ Authorization: 'Bearer synthetic-key' })
    expect(options.redirect).toBe('error')
    expect(options.signal).toBeUndefined()
  })
  it('只读取明确的图片输入声明，忽略输出、名称和畸形字段，合并重复 ID 的冲突', async () => {
    mockFetch({ data: [
      { id: 'MiniMax-M4', architecture: { input_modalities: ['text', 'image'] }, private: '不透传' },
      { id: 'text', modalities: { input_modalities: ['text'], output_modalities: ['image'] } },
      { id: 'mime', modalities: { input: ['text', 'image/png'] } },
      { id: 'vision', input_modalities: [123], capabilities: { vision: 'true' }, output_modalities: ['image'] },
      { id: 'conflict', input_modalities: ['image'] }, { id: 'conflict', input_modalities: ['text'] },
      { id: 'conflict', input_modalities: ['image'] }, { id: 'empty', input_modalities: [] },
      { id: 'flag', capabilities: { vision: false } }, { id: 'flag' },
    ] })
    const result = await listConnectionModels(connection, { apiKey: 'key' })
    expect(Object.fromEntries(result.map(m => [m.id, m.imageInput === undefined ? 'missing' : m.imageInput]))).toEqual({
      'MiniMax-M4': true, text: false, mime: true, vision: 'missing', conflict: null, empty: 'missing', flag: false,
    })
    expect(result.find(m => m.id === 'MiniMax-M4')).toEqual({ id: 'MiniMax-M4', name: 'MiniMax-M4', imageInput: true })
  })
  it('Anthropic 和 Google 模型列表可报告图片输入，不从 generateContent 猜测', async () => {
    mockFetch({ data: [{ id: 'claude', capabilities: { image_input: { supported: false } } }] },
      { models: [{ name: 'models/flash', supportedGenerationMethods: ['generateContent'], inputModalities: ['TEXT', 'IMAGE'] }] })
    expect(await listConnectionModels({ id: connection.id, name: 'Claude', kind: 'anthropic' }, { apiKey: 'key' })).toEqual([{ id: 'claude', name: 'claude', imageInput: false }])
    expect(await listConnectionModels({ id: connection.id, name: 'Gemini', kind: 'google-gemini' }, { apiKey: 'key' })).toEqual([{ id: 'flash', name: 'flash', imageInput: true }])
  })
  it('只在显式配置后为获取模型列表设置超时，并报告上限', async () => {
    const fetcher: typeof fetch = async (_url, init) => {
      const signal = init?.signal
      if (!signal) throw new Error('未传入超时信号')
      const keepAlive = setInterval(() => {}, 10_000)
      try { return await new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) }
      finally { clearInterval(keepAlive) }
    }
    await expect(listConnectionModels(connection, { apiKey: 'synthetic-key', fetch: fetcher, timeoutMilliseconds: 25 })).rejects.toThrow('0.025 秒超时上限')
  })
  it('无鉴权连接不发送占位 Key', async () => {
    const fetcher = mockFetch({ data: [] })
    expect(await listConnectionModels({ ...connection, authMode: 'none' }, { apiKey: 'unused' })).toEqual([])
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
  })
  it('Anthropic 使用官方地址和头部，并读取后续页', async () => {
    const fetcher = mockFetch({ data: [{ id: 'claude-b', display_name: 'Claude B' }], has_more: true, last_id: 'claude-b' }, { data: [{ id: 'claude-a', display_name: 'Claude A' }], has_more: false })
    const models = await listConnectionModels({ id: connection.id, name: 'Anthropic', kind: 'anthropic' }, { apiKey: 'anthropic-key' })
    expect(models).toEqual([{ id: 'claude-a', name: 'Claude A' }, { id: 'claude-b', name: 'Claude B' }])
    expect(fetcher.mock.calls[0][0].toString()).toBe('https://api.anthropic.com/v1/models?limit=1000')
    expect(fetcher.mock.calls[0][1].headers).toMatchObject({ 'x-api-key': 'anthropic-key', 'anthropic-version': '2023-06-01' })
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('after_id')).toBe('claude-b')
  })
  it('Gemini 使用官方地址和独立密钥，只返回支持 generateContent 的模型并读取后续页', async () => {
    const fetcher = mockFetch({ models: [
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    ], nextPageToken: 'page+/=' }, { models: [
      { name: 'models/gemini-2.5-flash', displayName: 'Gemini Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    ] })
    const models = await listConnectionModels({ id: connection.id, name: 'Gemini', kind: 'google-gemini' }, { apiKey: 'synthetic-key' })
    expect(models).toEqual([{ id: 'gemini-2.5-flash', name: 'Gemini Flash' }])
    expect(fetcher.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models')
    expect(fetcher.mock.calls[0][1]).toMatchObject({ headers: { 'x-goog-api-key': 'synthetic-key' }, redirect: 'error' })
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('pageToken')).toBe('page+/=')
  })
  it('Anthropic 的空列表允许空分页 ID', async () => {
    mockFetch({ data: [], has_more: false, first_id: null, last_id: null })
    expect(await listConnectionModels({ id: connection.id, name: 'Anthropic', kind: 'anthropic' }, { apiKey: 'key' })).toEqual([])
  })
  it('拒绝缺少 Key 的鉴权请求，不发出网络请求', async () => {
    const fetcher = mockFetch()
    await expect(listConnectionModels(connection, {})).rejects.toThrow('凭据')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('错误不包含服务正文或网络异常中的凭据', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('synthetic-private-key', { status: 401 })).mockRejectedValueOnce(new Error('synthetic-private-key'))
    vi.stubGlobal('fetch', fetcher)
    const httpError = await listConnectionModels(connection, { apiKey: 'synthetic-private-key' }).catch((cause: Error) => cause)
    const networkError = await listConnectionModels(connection, { apiKey: 'synthetic-private-key' }).catch((cause: Error) => cause)
    expect(httpError).toMatchObject({ message: expect.stringContaining('HTTP 401') })
    expect(networkError).toMatchObject({ message: expect.stringMatching(/^无法获取模型列表/) })
    for (const error of [httpError, networkError]) expect(error).toMatchObject({ message: expect.not.stringContaining('synthetic-private-key') })
  })
  it('拒绝非法响应和超大响应，不将服务正文透传给界面', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ models: [] })).mockResolvedValueOnce(new Response('synthetic-private-key')).mockResolvedValueOnce(new Response('x'.repeat(2 * 1024 * 1024 + 1)))
    vi.stubGlobal('fetch', fetcher)
    for (let i = 0; i < 2; i++) await expect(listConnectionModels(connection, { apiKey: 'key' })).rejects.toThrow('模型列表格式不合法')
    await expect(listConnectionModels(connection, { apiKey: 'key' })).rejects.toThrow('模型列表响应过大')
  })
  it('分页信息无效时明确失败，不返回悄悄截断的列表', async () => {
    mockFetch({ data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' }, { data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' })
    await expect(listConnectionModels({ id: connection.id, name: 'Anthropic', kind: 'anthropic' }, { apiKey: 'key' })).rejects.toThrow('分页信息不合法')
  })
})
