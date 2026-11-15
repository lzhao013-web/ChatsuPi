import { beforeEach, describe, expect, it, vi } from 'vitest'
const boundary = vi.hoisted(() => ({ lookup: vi.fn(), fetch: vi.fn(), close: vi.fn(), configs: [] as { connect: { lookup: (host: string, options: { all: boolean }, callback: (...args: unknown[]) => void) => void } }[] }))
vi.mock('node:dns/promises', () => ({ lookup: boundary.lookup }))
vi.mock('undici', () => ({ fetch: boundary.fetch, Agent: class {
  constructor(config: typeof boundary.configs[number]) { boundary.configs.push(config) }
  close = boundary.close
} }))
import { publicRequest } from './http'
beforeEach(() => {
  boundary.lookup.mockReset(); boundary.fetch.mockReset(); boundary.close.mockReset(); boundary.configs.length = 0
  boundary.lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }]); boundary.close.mockResolvedValue(undefined)
})
describe('公共 HTTP 连接边界', () => {
  it('DNS 返回混合公共与私网地址时不连接', async () => {
    boundary.lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }, { address: '127.0.0.1', family: 4 }])
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal })).rejects.toThrow('非公共')
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
  it('连接固定在已校验的 DNS 结果，关闭连接池', async () => {
    boundary.fetch.mockResolvedValue(new Response('ok', { headers: { 'content-type': 'text/plain' } }))
    const result = await publicRequest({ url: 'https://example.com', signal: new AbortController().signal })
    expect(result.text).toBe('ok'); expect(boundary.lookup).toHaveBeenCalledTimes(1)
    const callback = vi.fn()
    boundary.configs[0].connect.lookup('example.com', { all: true }, callback)
    expect(callback).toHaveBeenCalledWith(null, [{ address: '93.184.215.14', family: 4 }])
    expect(boundary.close).toHaveBeenCalledTimes(1)
  })
  it('重定向到内网时不发第二个请求', async () => {
    boundary.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }))
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal, redirects: true })).rejects.toThrow()
    expect(boundary.fetch).toHaveBeenCalledTimes(1); expect(boundary.close).toHaveBeenCalledTimes(1)
  })
  it('公开网站跨源跳转也不越过授权范围', async () => {
    boundary.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://other.example/path' } }))
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal, redirects: true })).rejects.toThrow('另行授权')
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
  it('DNS 等待中取消后立即结束，解析迟到也不会连接', async () => {
    let complete!: (value: { address: string; family: number }[]) => void
    boundary.lookup.mockImplementation(() => new Promise((resolve) => { complete = resolve }))
    const controller = new AbortController()
    const pending = publicRequest({ url: 'https://example.com', signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow('取消')
    complete([{ address: '93.184.215.14', family: 4 }])
    await Promise.resolve()
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
  it('搜索请求不携带凭据跟随重定向', async () => {
    boundary.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://other.example' } }))
    await expect(publicRequest({ url: 'https://api.tavily.com/search', body: '{}', headers: { Authorization: 'Bearer synthetic-key' }, signal: new AbortController().signal })).rejects.toThrow('跳转')
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
  it('超大响应停止读取并关闭连接，取消前不发请求', async () => {
    boundary.fetch.mockResolvedValue(new Response('x'.repeat(2 * 1024 * 1024 + 1)))
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal })).rejects.toThrow('2 MiB')
    expect(boundary.close).toHaveBeenCalledTimes(1)
    boundary.fetch.mockClear(); const controller = new AbortController(); controller.abort()
    await expect(publicRequest({ url: 'https://example.com', signal: controller.signal })).rejects.toThrow()
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
})
