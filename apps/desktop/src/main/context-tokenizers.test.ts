import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { privateTokenizerBase, type GlobalConnection } from '@chatsupi/core/configuration'
import { builtinTextCounter, countDefault } from '@chatsupi/core/context-token-count'
import { ContextTokenizers } from './context-tokenizers'
import { tokenizerAsset, tokenizerFamily } from './tokenizer-assets'

const connection: GlobalConnection = { id: 'fixture', name: '测试连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8888/v1/', authMode: 'none' }
const input = { messages: [{ text: '你好世界', images: 0 }, { text: '这只是一段草稿', images: 0 }], toolText: '[{"name":"read"}]' }
const scope = { modelId: 'deepseek-v4-pro', connection, download: true }
const asset = tokenizerAsset('deepseek')

function fixtureData() {
  const fixture = JSON.stringify({
    model: { type: 'WordLevel', vocab: { '[UNK]': 0, '你好世界': 1 }, unk_token: '[UNK]' },
    pre_tokenizer: { type: 'WhitespaceSplit' }, added_tokens: [], decoder: null, normalizer: null, post_processor: null,
  })
  const bytes = Buffer.alloc(asset.bytes, 0x20)
  bytes.write(fixture)
  return bytes
}

it.each([
  ['deepseek-ai/DeepSeek-R1-Distill-Qwen-7B', 'qwen'], ['DeepSeek-R1-0528-Qwen3-8B', 'qwen'],
  ['DeepSeek-R1-Distill-Llama-70B', 'llama'], ['xiaomi/MiMo-V2.6-Distill-Qwen-9B', 'qwen'],
  ['mirror/Qwen3-8B-Q4_K_M:free', 'qwen'], ['deepseek/deepseek-flash', 'deepseek'], ['GLM-5.3', 'glm'],
  ['Kimi-K3.1-Pro', 'kimi'], ['MiniMax-M2.7-highspeed', 'minimax'], ['models/gemini-3.5-flash', 'gemma'],
  ['open-mistral-nemo', 'mistral'], ['mimo-v2.6-flash', 'mimo'], ['notqwen3', null], ['qwen/chat-prod', null],
  ['claude-sonnet-4-6', null],
])('由模型名称选择代表词表：%s → %s', (id, family) => expect(tokenizerFamily(id)).toBe(family))

it('GPT 用库的型号映射，未知模型沿用 GPT 通用编码，特殊标记按字面计数', () => {
  const count = builtinTextCounter('unknown-model')
  expect(count).toBe(builtinTextCounter('openai/gpt-4o:free'))
  expect(builtinTextCounter('ft:gpt-4-0613:org:name')).not.toBe(count)
  expect(builtinTextCounter('gpt-oss-20b')).not.toBe(count)
  expect(count('<|endoftext|>')).toBeGreaterThan(1)
  expect(count('')).toBe(0)
})

it('只允许直连的本机和私网 HTTP(S) 端点', () => {
  expect(privateTokenizerBase(connection)).toBe('http://127.0.0.1:8888')
  expect(privateTokenizerBase({ ...connection, baseUrl: 'http://[fd00::1]/llm/v1' })).toBe('http://[fd00::1]/llm')
  expect(privateTokenizerBase({ ...connection, baseUrl: 'http://192.168.1.20:8080/v1' })).toBe('http://192.168.1.20:8080')
  for (const baseUrl of ['https://api.openai.com/v1', 'http://localhost.example.com', 'https://192.168.8.5@evil.example.com', 'http://[::ffff:8.8.8.8]']) {
    expect(privateTokenizerBase({ ...connection, baseUrl })).toBeNull()
  }
  expect(privateTokenizerBase({ ...connection, proxyUrl: 'http://localhost:7999' })).toBeNull()
})

describe('上下文分词来源', () => {
  let cacheDirectory: string
  beforeEach(async () => { cacheDirectory = await mkdtemp(join(tmpdir(), 'chatsupi-tokenizers-')) })
  afterEach(async () => { await rm(cacheDirectory, { force: true, recursive: true }) })

  it('远程优先，只发送给已启用的当前连接，按完整输入复用计数', async () => {
    const changed = vi.fn()
    const downloadFetch = vi.fn<typeof fetch>()
    const serviceFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: '格式不支持' }, { status: 422 })).mockImplementation(async () => Response.json({ count: 42 }))
    const service = new ContextTokenizers({ cacheDirectory, changed, apiKey: () => '测试凭据', downloadFetch, serviceFetch })
    const selection = { ...scope, connection: { ...connection, tokenizeWithService: true } }
    expect(service.select(input, selection)).toEqual({ countText: countDefault, serviceTokens: undefined })
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(service.select(input, selection).serviceTokens).toBe(42)
    expect(serviceFetch).toHaveBeenCalledTimes(2)
    const [url, request] = serviceFetch.mock.calls[1]
    expect(url).toBe('http://127.0.0.1:8888/tokenize')
    expect(request?.signal).toBeUndefined()
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer 测试凭据' } })
    expect(JSON.parse(String(request?.body))).toEqual({ model: scope.modelId, prompt: '你好世界\n\n这只是一段草稿\n\n[{"name":"read"}]', add_special_tokens: false })
    expect(downloadFetch).not.toHaveBeenCalled()
    expect(service.select({ ...input, toolText: '' }, selection).serviceTokens).toBeUndefined()
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
    expect(serviceFetch).toHaveBeenCalledTimes(3)
  })

  it.each([
    [401, () => new Response(null, { status: 401 })],
    [429, () => new Response(null, { status: 429 })],
    [503, () => new Response(null, { status: 503 })],
    ['传输失败', () => { throw new TypeError('fetch failed') }],
    ['响应超限', () => new Response(new Uint8Array(16 * 1024 * 1024 + 1))],
  ] as const)('分词服务 %s 时用本地估算，不用另一种格式重复发送文本', async (_reason, fail) => {
    const changed = vi.fn()
    const serviceFetch = vi.fn<typeof fetch>().mockImplementationOnce(async () => fail()).mockImplementation(async () => Response.json({ count: 42 }))
    const service = new ContextTokenizers({ cacheDirectory, changed, apiKey: () => undefined, serviceFetch })
    const selection = { ...scope, download: false, connection: { ...connection, tokenizeWithService: true } }
    service.select(input, selection)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(service.select(input, selection)).toEqual({ countText: countDefault })
    expect(serviceFetch).toHaveBeenCalledTimes(1)
  })

  it('家族词表后台只下载一次，完成后替换通用估算，重启离线可用', async () => {
    const changed = vi.fn()
    const serviceFetch = vi.fn<typeof fetch>()
    const downloadFetch = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixtureData()))
    const service = new ContextTokenizers({ cacheDirectory, changed, apiKey: () => undefined, downloadFetch, serviceFetch })
    expect(service.select(input, scope).countText).toBe(countDefault)
    expect(service.select(input, scope).countText).toBe(countDefault)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(downloadFetch).toHaveBeenCalledTimes(1)
    expect(downloadFetch).toHaveBeenCalledWith(asset.url, { signal: undefined })
    expect(serviceFetch).not.toHaveBeenCalled()
    expect(service.select(input, scope).countText('你好世界')).toBe(1)
    expect((await readFile(join(cacheDirectory, asset.cacheName))).length).toBe(asset.bytes)
    const reboot = new ContextTokenizers({ cacheDirectory, changed, apiKey: () => undefined, downloadFetch, serviceFetch })
    expect(reboot.select(input, { ...scope, download: false }).countText).toBe(countDefault)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
    expect(reboot.select(input, { ...scope, download: false }).countText('你好世界')).toBe(1)
    expect(downloadFetch).toHaveBeenCalledTimes(1)
  })

  it('本机分词不支持时回落，关闭下载或配置公网服务时不会外传', async () => {
    const changed = vi.fn()
    const serviceFetch = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ count: -1 }))
    const downloadFetch = vi.fn<typeof fetch>()
    const service = new ContextTokenizers({ cacheDirectory, changed, apiKey: () => undefined, downloadFetch, serviceFetch })
    const selection = { ...scope, download: false, connection: { ...connection, tokenizeWithService: true } }
    service.select(input, selection)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(serviceFetch).toHaveBeenCalledTimes(3)
    expect(service.select(input, selection)).toEqual({ countText: countDefault })
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
    const publicConnection = { ...selection.connection, baseUrl: 'https://api.example.com/v1' }
    expect(service.select(input, { ...selection, connection: publicConnection })).toEqual({ countText: countDefault })
    expect(serviceFetch).toHaveBeenCalledTimes(3)
    expect(downloadFetch).not.toHaveBeenCalled()
  })
})
