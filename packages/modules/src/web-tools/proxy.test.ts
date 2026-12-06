import { createServer, type Server } from 'node:http'
import { createServer as createTlsServer } from 'node:tls'
import { beforeEach, expect, it, vi } from 'vitest'
import { publicRequest } from './http'

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup }))
beforeEach(() => { lookup.mockReset() })

async function listen(proxy: Server) {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const address = proxy.address()
  if (!address || typeof address === 'string') throw new Error('代理未监听测试端口')
  return `http://127.0.0.1:${address.port}`
}

it('代理逐跳连接本机校验的 IP，隧道内保留原始网站和端口', async () => {
  lookup.mockResolvedValueOnce([{ address: '93.184.215.14', family: 4 }])
    .mockResolvedValueOnce([{ address: '2606:4700:4700::1111', family: 6 }])
  const tunnels: string[] = [], hosts: string[] = []
  const origin = createServer((req, res) => {
    hosts.push(req.headers.host!)
    if (req.url === '/start') res.writeHead(302, { location: '/end' }).end()
    else res.writeHead(200, { 'content-type': 'text/plain' }).end('网页正文')
  })
  await using proxy = createServer()
  proxy.on('connect', (req, socket) => {
    tunnels.push(req.url!)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    origin.emit('connection', socket)
  })
  const result = await publicRequest({ url: 'http://site.test:8080/start', signal: new AbortController().signal, redirects: true, proxyUrl: await listen(proxy) })
  expect(result).toMatchObject({ status: 200, text: '网页正文', url: 'http://site.test:8080/end' })
  expect(tunnels).toEqual(['93.184.215.14:8080', '[2606:4700:4700::1111]:8080'])
  expect(hosts).toEqual(['site.test:8080', 'site.test:8080'])
})

it('HTTPS 隧道内以原域名握手，TLS 握手失败时向调用方报错', async () => {
  lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }])
  const names: string[] = [], tunnels: string[] = []
  const tls = createTlsServer({ SNICallback(name, callback) {
    names.push(name)
    callback(new Error('测试站点不提供证书'))
  } })
  await using proxy = createServer()
  proxy.on('connect', (req, socket) => {
    tunnels.push(req.url!)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    tls.emit('connection', socket)
  })
  await expect(publicRequest({ url: 'https://search.test/search', body: 'query', signal: new AbortController().signal, proxyUrl: await listen(proxy) })).rejects.toThrow('代理请求失败')
  expect(tunnels).toEqual(['93.184.215.14:443'])
  expect(names).toEqual(['search.test'])
})

it('代理未回应 CONNECT 时也能取消，不必等待代理超时', async () => {
  lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }])
  const controller = new AbortController()
  await using proxy = createServer()
  proxy.on('connect', (_req, socket) => {
    socket.on('end', () => socket.end())
    socket.resume()
    controller.abort()
  })
  await expect(publicRequest({ url: 'https://site.test', signal: controller.signal, proxyUrl: await listen(proxy) })).rejects.toThrow('已取消')
})

it('不向代理请求私网目标，代理拒绝 HTTPS 隧道时不给代理发送搜索凭据', async () => {
  const connections: { target?: string; authorization?: string }[] = []
  await using proxy = createServer()
  proxy.on('connect', (req, socket) => {
    connections.push({ target: req.url, authorization: req.headers.authorization })
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  const input = { url: 'https://search.test/search', signal: new AbortController().signal, body: '{}', headers: { Authorization: 'Bearer test' }, proxyUrl: await listen(proxy) }
  lookup.mockResolvedValueOnce([{ address: '10.0.0.1', family: 4 }])
  await expect(publicRequest(input)).rejects.toThrow('非公共')
  expect(connections).toEqual([])
  lookup.mockResolvedValueOnce([{ address: '93.184.215.14', family: 4 }])
  await expect(publicRequest(input)).rejects.toThrow('未改走直连')
  expect(connections).toEqual([{ target: '93.184.215.14:443', authorization: undefined }])
})
