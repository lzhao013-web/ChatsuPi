import { afterEach, expect, it, vi } from 'vitest'
import { ModuleRegistry } from '@chatsupi/core/modules'
import type { ModuleInstance } from '@chatsupi/core/chat-contracts'
import { webTools } from './index'
import type { HttpRequest } from './http'
import type { fetchWeb } from './read'
import { OUTPUT_BYTES } from '../text-window'

const { request, lookup } = vi.hoisted(() => ({ request: vi.fn<HttpRequest>(), lookup: vi.fn(async () => [{ address: '93.184.215.14', family: 4 }]) }))
vi.mock('./http', async (original) => ({ ...await original<typeof import('./http')>(), publicRequest: request, pageRequest: request }))
vi.mock('node:dns/promises', () => ({ lookup }))
const url = 'https://example.com/article'
afterEach(() => { request.mockReset(); lookup.mockReset(); vi.useRealTimers() })

function fixture(provider: 'tavily' | 'exa' = 'tavily', key = 'synthetic-key', webProxyUrl?: string) {
  const registry = new ModuleRegistry()
  registry.register(webTools(() => {
    if (!key) throw new Error('搜索服务未配置 Key')
    return key
  }, () => Boolean(key)))
  const instance: ModuleInstance = { instanceId: 'web-instance', moduleId: 'web-tools', name: '网页', configVersion: 1, enabled: true, config: { provider, search: true, fetch: true } }
  const tool = (toolId: string, sessionId = 'session-a') => registry.forSession({ workspaceDirectory: null, userPersona: null, sessionId, webProxyUrl })
    .tools(instance).find((entry) => entry.toolId === toolId)!
  async function execute<T>(toolId: string, args: object, sessionId?: string, signal = new AbortController().signal): Promise<T> {
    const entry = tool(toolId, sessionId).tool
    if (!('execute' in entry)) throw new Error('预期为网页工具')
    if (toolId === 'fetch') await entry.approvalPolicy?.(args, undefined, signal)
    const result = await entry.execute(toolId, args, signal)
    const part = result.content[0]
    if (part.type !== 'text') throw new Error('缺少网页工具结果')
    return JSON.parse(part.text) as T
  }
  return { tool, search: (args: object) => execute<{ results: { url: string; snippet: string }[] }>('search', args),
    fetch: (args: object, sessionId?: string, signal?: AbortSignal) => execute<Awaited<ReturnType<typeof fetchWeb>>>('fetch', args, sessionId, signal),
  }
}

it.each(['tavily', 'exa'] as const)('%s 搜索只请求选定服务，凭据不进入搜索结果', async (provider) => {
  request.mockResolvedValue({ status: 200, contentType: 'application/json', url: '', text: JSON.stringify({ results: [
    { title: '来源', url, ...(provider === 'tavily' ? { content: '正文摘要' } : { highlights: ['正文摘要'] }) },
    { title: '重复', url }, { url: 'http://127.0.0.1/private' },
  ] }) })
  const proxyUrl = 'http://127.0.0.1:7890'
  const result = await fixture(provider, 'synthetic-key', proxyUrl).search({ query: '问题' })
  expect(request).toHaveBeenCalledTimes(1)
  const [input] = request.mock.calls[0]
  expect(input.proxyUrl).toBe(proxyUrl)
  expect(input.url).toBe(provider === 'tavily' ? 'https://api.tavily.com/search' : 'https://api.exa.ai/search')
  expect(input.headers).toMatchObject(provider === 'tavily' ? { Authorization: 'Bearer synthetic-key' } : { 'x-api-key': 'synthetic-key' })
  expect(JSON.parse(input.body!)).toMatchObject(provider === 'tavily' ? { query: '问题', max_results: 5 } : { query: '问题', numResults: 5 })
  expect(result.results).toMatchObject([{ url, snippet: '正文摘要' }])
  expect(JSON.stringify(result)).not.toContain('synthetic-key')
})

it('相同关键词授权忽略首尾空白，不会放行其他查询；放行所有关键词需要单独选择', async () => {
  const { tool } = fixture()
  const search = tool('search').tool
  if (!('execute' in search)) throw new Error('缺少搜索工具')
  const rules = async (query: string) => {
    const policy = await search.approvalPolicy?.({ query })
    if (!policy || policy === 'automatic') throw new Error('搜索需要明确批准')
    return policy.rules
  }
  const original = await rules(' 目录 '), other = await rules('天气')
  expect(original).toMatchObject([{ range: 'resource' }, { range: 'all' }])
  expect(original).toEqual(await rules('目录'))
  expect(original[0].identity).not.toEqual(other[0].identity)
  expect(original[1].identity).toEqual(other[1].identity)
  expect(request).not.toHaveBeenCalled()
})

it('缺少搜索凭据不发请求，但仍可读取网页', async () => {
  const { tool, fetch } = fixture('exa', '')
  expect(tool('search').info.issue).toContain('exa API Key')
  expect(tool('fetch').info.issue).toBeNull()
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text: '无需凭据的网页' })
  expect(await fetch({ url })).toMatchObject({ text: '无需凭据的网页' })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][0].headers).toBeUndefined()
})

it('搜索关键词去掉空白后为空时，在计算授权范围时指出无效字段', async () => {
  const { tool } = fixture()
  await expect(tool('search').scope({ query: '  ' })).rejects.toThrow('query：')
  expect(request).not.toHaveBeenCalled()
})

it('搜索服务错误不会自动切换、重试或回显响应正文', async () => {
  const { search } = fixture()
  for (const [status, message] of [[401, '凭据无效'], [403, '凭据无效'], [402, '额度不足'], [429, '限流'], [503, 'HTTP 503']] as const) {
    request.mockClear().mockResolvedValue({ status, text: '不应回显的服务响应', contentType: 'application/json', url })
    await expect(search({ query: '问题' })).rejects.toThrow(new RegExp(`^(?!.*不应回显).*${message}`))
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0].url).toBe('https://api.tavily.com/search')
  }
  request.mockResolvedValue({ status: 200, text: '{}', contentType: 'application/json', url })
  await expect(search({ query: '问题' })).rejects.toThrow('不支持的数据格式')
})

it.each([
  [401, '目标网站要求身份验证（HTTP 401），网页读取不支持登录'],
  [403, '目标网站拒绝访问（HTTP 403）'], [402, '目标网站要求付费（HTTP 402）'],
  [404, '目标网站返回 HTTP 404'], [500, '目标网站返回 HTTP 500'],
])('网页 HTTP %d 只报告目标网站的错误', async (status, message) => {
  const { fetch } = fixture('exa', '')
  request.mockResolvedValue({ status, text: '不应回显的响应正文', contentType: 'text/plain', url })
  await expect(fetch({ url })).rejects.toHaveProperty('message', message)
  expect(request).toHaveBeenCalledTimes(1)
})

it('读取静态网页并用返回参数续读同一快照，不混入脚本或更新内容', async () => {
  const { fetch } = fixture()
  const text = '先读：' + '正文🧭'.repeat(12_000)
  request.mockResolvedValue({ status: 200, contentType: 'text/html', url: `${url}/final`, text: `<title>标题</title><script>不应出现</script><main>${text}</main>` })
  let page = await fetch({ url }), combined = page.text
  expect(page).toMatchObject({ title: '标题', url: `${url}/final`, totalCharacters: text.length })
  expect(page.next).not.toBeNull()
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text: '已更新' })
  while (page.next) {
    const offset = page.next.offset
    page = await fetch(page.next)
    expect(page.end).toBeGreaterThan(offset)
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(OUTPUT_BYTES)
    combined += page.text
  }
  expect(combined).toBe(text)
  expect(request).toHaveBeenCalledTimes(1)
})

it('读取使用本次运行的网页代理，更换路由后不沿用原授权', async () => {
  const proxyUrl = 'http://127.0.0.1:7890', direct = fixture(), proxied = fixture('tavily', 'synthetic-key', proxyUrl)
  for (const id of ['fetch', 'search']) {
    expect(proxied.tool(id).info.key).not.toBe(direct.tool(id).info.key)
    expect(await proxied.tool(id).scope(id === 'fetch' ? { url } : { query: '问题' })).toContain(proxyUrl)
  }
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text: '页面' })
  await proxied.fetch({ url }); await direct.fetch({ url })
  expect(request.mock.calls.map(([input]) => input.proxyUrl)).toEqual([proxyUrl, undefined])
})

it('网页查找返回原文坐标，下一个片段沿用同一快照', async () => {
  const { fetch } = fixture()
  const prefix = 'prefix '.repeat(4000), text = `${prefix}Literal[1]\n${'x'.repeat(500)}\nLITERAL[1]`
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text })
  const first = await fetch({ url, find: 'literal[1]', limit: 200 })
  expect(first.text).toContain('Literal[1]')
  expect(first.passages?.[0].start).toBeGreaterThan(24_000)
  expect(first.next).not.toBeNull()
  const next = await fetch(first.next!)
  expect(next.text).toContain('LITERAL[1]')
  expect(next.start).toBe(text.indexOf('LITERAL[1]'))
  expect(request).toHaveBeenCalledTimes(1)
})

it('不能用其他会话或网址的快照续读，快照过期后也不会偷偷重抓', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const { fetch } = fixture()
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text: '正文'.repeat(13_000) })
  const first = await fetch({ url })
  expect(first.next).not.toBeNull()
  await expect(fetch(first.next!, 'session-b')).rejects.toThrow('不属于此会话')
  await expect(fetch({ ...first.next!, url: 'https://example.com/other' })).rejects.toThrow('不属于此会话和网址')
  await expect(fetch({ url, offset: first.next!.offset })).rejects.toThrow('续读需要')
  vi.setSystemTime(new Date('2026-01-01T00:10:00Z'))
  await expect(fetch(first.next!)).rejects.toThrow('快照已过期')
  expect(request).toHaveBeenCalledTimes(1)
})

it('内网、本机和共享地址复用同一授权范围，公网单独授权', async () => {
  const entry = fixture().tool('fetch').tool
  if (!('execute' in entry)) throw new Error('缺少网页读取工具')
  for (const target of ['http://127.1/', 'http://[::ffff:127.0.0.1]/', 'http://[::1]/', 'http://192.168.1.1/', 'http://100.103.163.126:8011/tutorial']) {
    await expect(entry.approvalPolicy?.({ url: target })).resolves.toMatchObject({ rules: [{ identity: ['local'], durations: ['run', 'session'] }] })
  }
  await expect(entry.approvalPolicy?.({ url })).resolves.toMatchObject({ rules: [{ identity: ['public'] }] })
})

it('内网网页续读沿用首次读取的网络范围，不重新解析域名', async () => {
  const { fetch, tool } = fixture()
  lookup.mockResolvedValueOnce([{ address: '192.168.1.1', family: 4 }])
  request.mockResolvedValue({ status: 200, contentType: 'text/plain', url, text: '内网资料' })
  const page = await fetch({ url, limit: 2 })
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ url }), 'local')
  const entry = tool('fetch').tool
  if (!('execute' in entry)) throw new Error('缺少网页读取工具')
  await expect(entry.approvalPolicy?.(page.next)).resolves.toMatchObject({ rules: [{ identity: ['local'] }] })
  expect(lookup).toHaveBeenCalledTimes(1)
})

it('网页读取拒绝特殊地址、非 HTTP 协议和带凭据的链接，取消后不发送请求', async () => {
  const { fetch } = fixture()
  await expect(fetch({ url: 'http://169.254.169.254/' })).rejects.toThrow('特殊用途地址')
  await expect(fetch({ url: 'https://key:secret@example.com/' })).rejects.toThrow('用户名或密码')
  await expect(fetch({ url: 'file:///tmp/example' })).rejects.toThrow('HTTP(S)')
  const controller = new AbortController()
  controller.abort()
  await expect(fetch({ url }, undefined, controller.signal)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})

it('支持读取 Markdown、JSON、XML 与 CSV 纯文本，仍拒绝二进制附件', async () => {
  const { fetch } = fixture()
  for (const [contentType, text] of [
    ['text/markdown; charset=utf-8', '# 文档标题\n正文内容'],
    ['application/json', '{"ok":true}'],
    ['application/rss+xml', '<rss><channel><title>订阅</title></channel></rss>'],
    ['text/csv', 'a,b\n1,2'],
  ] as const) {
    request.mockResolvedValueOnce({ status: 200, contentType, url, text })
    expect(await fetch({ url })).toMatchObject({ text })
  }
  request.mockResolvedValueOnce({ status: 200, contentType: 'application/pdf', url, text: '%PDF' })
  await expect(fetch({ url })).rejects.toThrow('仅支持静态 HTML、纯文本、Markdown、JSON 与 XML 网页')
})
