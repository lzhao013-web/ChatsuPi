import { beforeEach, describe, expect, it, vi } from 'vitest'
const boundary = vi.hoisted(() => ({ lookup: vi.fn(), fetch: vi.fn(), close: vi.fn(), configs: [] as { connect: { lookup: (host: string, options: { all: boolean }, callback: (...args: unknown[]) => void) => void } }[] }))
vi.mock('node:dns/promises', () => ({ lookup: boundary.lookup }))
vi.mock('undici', () => ({ fetch: boundary.fetch, Agent: class {
  constructor(config: typeof boundary.configs[number]) { boundary.configs.push(config) }
  close = boundary.close
} }))
import { decodeResponseText, pageRequest, publicDownload, publicRequest, webNetwork } from './http'
beforeEach(() => {
  boundary.lookup.mockReset(); boundary.fetch.mockReset(); boundary.close.mockReset(); boundary.configs.length = 0
  boundary.lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }]); boundary.close.mockResolvedValue(undefined)
})
describe('网页读取网络授权', () => {
  const url = 'http://docs.example/tutorial'
  const local = [{ address: '100.103.163.126', family: 4 }]
  it('内网域名经授权后可以读取，公网请求仍不能访问', async () => {
    boundary.lookup.mockResolvedValue(local)
    boundary.fetch.mockResolvedValue(new Response('教程'))
    const input = { url, signal: new AbortController().signal }
    const network = await webNetwork(new URL(url))
    expect(network).toBe('local')
    await expect(pageRequest(input, network)).resolves.toMatchObject({ text: '教程' })
    await expect(publicRequest(input)).rejects.toThrow('非公共')
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
  it('授权后域名从公网切到内网时不连接', async () => {
    const network = await webNetwork(new URL(url))
    boundary.lookup.mockResolvedValue(local)
    await expect(pageRequest({ url, signal: new AbortController().signal }, network)).rejects.toThrow('非公共')
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
  it('同站跳转也不能从内网切换到公网', async () => {
    boundary.lookup.mockResolvedValueOnce(local)
    boundary.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: '/next' } }))
    await expect(pageRequest({ url, signal: new AbortController().signal, redirects: true }, 'local')).rejects.toThrow('内网/本机')
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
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
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal, redirects: true })).rejects.toThrow('目标：https://other.example/path。')
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
  it('跨源跳转不回显查询参数或片段，也不发出第二次请求', async () => {
    boundary.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: '//other.example/a/b?token=secret#private' } }))
    await expect(publicRequest({ url: 'https://example.com', signal: new AbortController().signal, redirects: true }))
      .rejects.toThrow(/^跨站跳转需要另行授权。目标：https:\/\/other\.example\/a\/b。已省略查询参数或片段，请用户提供可公开的最终直链，不要用此地址猜测重试。$/u)
    expect(boundary.lookup).toHaveBeenCalledTimes(1)
    expect(boundary.fetch).toHaveBeenCalledTimes(1)
  })
  it.each(['example.com', 'https:example.com', 'https://'])('给出完整地址的修正提示，不连接无效网址 %s', async url => {
    await expect(publicRequest({ url, signal: new AbortController().signal })).rejects.toThrow('请提供完整的 http:// 或 https:// 地址')
    expect(boundary.lookup).not.toHaveBeenCalled()
    expect(boundary.fetch).not.toHaveBeenCalled()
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
  it('按响应头与文档声明解码非 UTF-8 网页，遇到不支持编码直接报错', () => {
    // GBK 编码的 "你好" = C4 E3 BA C3
    const gbkHello = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3])
    expect(decodeResponseText(gbkHello, 'text/plain; charset=gbk')).toBe('你好')
    const htmlPrefix = Buffer.from('<!doctype html><meta charset="gb18030"><p>', 'latin1')
    const htmlSuffix = Buffer.from('</p>', 'latin1')
    expect(decodeResponseText(Buffer.concat([htmlPrefix, gbkHello, htmlSuffix]), 'text/html')).toContain('<p>你好</p>')
    // Shift_JIS 编码的 "テスト" = 83 65 83 58 83 67
    const sjisXml = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="shift_jis"?><t>', 'latin1'), Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]), Buffer.from('</t>', 'latin1')])
    expect(decodeResponseText(sjisXml, 'application/xml')).toContain('<t>テスト</t>')
    expect(() => decodeResponseText(gbkHello, 'text/plain; charset=x-unknown-encoding')).toThrow('不支持的字符编码')
  })
})

describe('从地址下载图片', () => {
  const signal = new AbortController().signal
  it.each([
    'http://localhost/a.png', 'http://127.0.0.1/a.png', 'http://[::ffff:127.0.0.1]/a.png', 'http://192.168.1.20/a.png',
    'https://key:secret@example.com/a.png', 'file:///tmp/a.png', 'data:image/png;base64,AAAA',
  ])('拒绝 %s，且不发起请求', async (url) => {
    await expect(publicDownload({ url, signal, maxBytes: 1024 })).rejects.toThrow('无凭据的公共 HTTP(S) 地址')
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
  it('按字节读取并上报进度，超过上限停止读取', async () => {
    boundary.fetch.mockResolvedValue(new Response('0123456789', { headers: { 'content-type': 'image/png', 'content-length': '10' } }))
    const progress: [number, number | null][] = []
    const result = await publicDownload({ url: 'https://example.com/a.png', signal, maxBytes: 1024, onProgress: (loaded, total) => progress.push([loaded, total]) })
    expect(result).toMatchObject({ status: 200, contentType: 'image/png' })
    expect(Buffer.from(result.bytes).toString()).toBe('0123456789')
    expect(progress[0]).toEqual([0, 10]); expect(progress.at(-1)).toEqual([10, 10])
    boundary.fetch.mockResolvedValue(new Response('x'.repeat(2048)))
    await expect(publicDownload({ url: 'https://example.com/a.png', signal, maxBytes: 1024 })).rejects.toThrow('停止读取')
  })
  it('取消后不发起请求', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(publicDownload({ url: 'https://example.com/a.png', signal: controller.signal, maxBytes: 1024 })).rejects.toThrow()
    expect(boundary.fetch).not.toHaveBeenCalled()
  })
})
