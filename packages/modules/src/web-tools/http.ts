import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { Agent, fetch, Pool, ProxyAgent } from 'undici'
import ipaddr from 'ipaddr.js'
import { ToolError } from '@chatsupi/core/modules'

export class WebError extends ToolError {}
function publicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false
  const parsed = ipaddr.process(address)
  return parsed.range() === 'unicast'
}
export type WebNetwork = 'public' | 'local'

function parseAddress(value: string): URL {
  if (value.length > 8192) throw new WebError('网址超过 8192 字符')
  const url = URL.parse(value)
  if (!url || (['http:', 'https:'].includes(url.protocol) && !/^https?:\/\//iu.test(value.trimStart()))) {
    throw new WebError('请提供完整的 http:// 或 https:// 地址，包括网站域名。')
  }
  return url
}

export function webUrl(value: string): URL {
  const url = parseAddress(value)
  if (!['http:', 'https:'].includes(url.protocol)) throw new WebError('只支持 HTTP(S) 地址')
  if (url.username || url.password) throw new WebError('网址中不能包含用户名或密码')
  return url
}

export function publicUrl(value: string): URL {
  const url = parseAddress(value)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    (ipaddr.isValid(host) && !publicAddress(host))) throw new WebError('只允许无凭据的公共 HTTP(S) 地址')
  return url
}
export interface HttpInput { url: string; signal: AbortSignal; body?: string; headers?: Record<string, string>; redirects?: boolean; proxyUrl?: string }
export interface HttpOutput { status: number; text: string; url: string; contentType: string }
export type HttpRequest = (input: HttpInput) => Promise<HttpOutput>
export interface DownloadInput { url: string; signal: AbortSignal; maxBytes: number; proxyUrl?: string; onProgress?: (loaded: number, total: number | null) => void }
export interface DownloadOutput { status: number; url: string; contentType: string; bytes: Uint8Array }
export type HttpDownload = (input: DownloadInput) => Promise<DownloadOutput>

type FetchResponse = Awaited<ReturnType<typeof fetch>>
async function collect(response: FetchResponse, maxBytes: number, onProgress?: (loaded: number, total: number | null) => void): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'))
  const total = Number.isFinite(declared) && declared > 0 ? declared : null
  const reader = response.body?.getReader()
  const parts: Uint8Array[] = []; let size = 0
  onProgress?.(0, total)
  if (reader) {
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.length
        if (size > maxBytes) throw new WebError(`响应超过 ${Math.round(maxBytes / 1024 / 1024)} MiB，已停止读取`)
        parts.push(value)
        onProgress?.(size, total)
      }
    } finally { await reader.cancel(); reader.releaseLock() }
  }
  return Buffer.concat(parts)
}
const webUserAgent = 'ChatsuPi/0.8'

function headerCharset(contentType: string): string | null {
  const match = /;\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s;]+))/i.exec(contentType)
  const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim()
  return value || null
}

function sniffDocumentCharset(bytes: Uint8Array, contentType: string): string | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  if (/text\/html|application\/xhtml\+xml/i.test(contentType)) {
    const meta = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i.exec(head)
    if (meta?.[1]) return meta[1]
  }
  if (/xml/i.test(contentType)) {
    const xml = /<\?xml\b[^>]*\bencoding\s*=\s*["']([a-zA-Z0-9._-]+)["']/i.exec(head)
    if (xml?.[1]) return xml[1]
  }
  return null
}

export function decodeResponseText(bytes: Uint8Array, contentType: string): string {
  const declared = headerCharset(contentType) ?? sniffDocumentCharset(bytes, contentType)
  if (!declared) return new TextDecoder('utf-8').decode(bytes)
  try {
    return new TextDecoder(declared).decode(bytes)
  } catch {
    throw new WebError(`目标网页使用了不支持的字符编码：${declared}`)
  }
}

const readText = async (response: FetchResponse) => decodeResponseText(await collect(response, 2 * 1024 * 1024), response.headers.get('content-type') ?? '')
const readBytes = async (response: FetchResponse, maxBytes: number, onProgress?: (loaded: number, total: number | null) => void) => new Uint8Array(await collect(response, maxBytes, onProgress))

function pinnedDispatcher(url: URL, records: LookupAddress[], proxyUrl?: string) {
  if (!proxyUrl) return new Agent({ connect: { lookup: (_host, options, callback) => {
    if (options.all) callback(null, records)
    else callback(null, records[0].address, records[0].family)
  } } })
  const { address, family } = records[0]
  const authority = `${family === 6 ? `[${address}]` : address}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`
  // 只改发给代理的 CONNECT 目标。隧道内的 Host、TLS 握手和证书校验仍使用原网址。
  return new ProxyAgent({ uri: proxyUrl, proxyTunnel: true,
    clientFactory: (origin, opts) => new Pool(origin, opts).compose(dispatch => (options, handler) =>
      dispatch({ ...options, path: authority, headers: { host: authority } }, handler)),
  })
}

async function resolveHost(host: string, signal?: AbortSignal): Promise<LookupAddress[]> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(new WebError('DNS 查询已取消或超时'))
    signal?.addEventListener('abort', abort, { once: true })
    void lookup(host, { all: true, verbatim: true }).then(resolve, () => reject(new WebError('无法解析目标网站域名')))
      .finally(() => signal?.removeEventListener('abort', abort))
  })
}

function addressNetwork(address: string): WebNetwork {
  const range = ipaddr.process(address).range()
  if (range === 'unicast') return 'public'
  if (['loopback', 'private', 'carrierGradeNat', 'uniqueLocal'].includes(range)) return 'local'
  throw new WebError('不支持访问链路本地、组播或其他特殊用途地址')
}

export async function webNetwork(url: URL, signal?: AbortSignal): Promise<WebNetwork> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (ipaddr.isValid(host)) return addressNetwork(host)
  const networks = new Set((await resolveHost(host, signal)).map(record => addressNetwork(record.address)))
  if (networks.size !== 1) throw new WebError('无法确定唯一的网络范围，请使用明确的公网或内网地址')
  return networks.has('local') ? 'local' : 'public'
}

/** 连接前重新核对授权范围，并固定连接地址。每次跳转都要重新检查。 */
async function checkedFetch<T>(input: HttpInput, read: (response: FetchResponse) => Promise<T>, network: WebNetwork = 'public') {
  const parseUrl = network === 'public' ? publicUrl : webUrl
  let url = parseUrl(input.url)
  try {
    for (let hop = 0; ; hop++) {
      input.signal.throwIfAborted()
      const host = url.hostname.replace(/^\[|\]$/g, '')
      const records = await resolveHost(host, input.signal)
      input.signal.throwIfAborted()
      if (!records.length || records.some(item => addressNetwork(item.address) !== network)) {
        throw new WebError(network === 'public' ? '拒绝访问非公共网络地址' : '目标地址不在已授权的内网/本机范围内')
      }
      const dispatcher = pinnedDispatcher(url, records, input.proxyUrl)
      try {
        const response = await fetch(url, { dispatcher, signal: input.signal, redirect: 'manual', method: input.body === undefined ? 'GET' : 'POST',
          headers: { 'User-Agent': webUserAgent, ...input.headers }, ...(input.body === undefined ? {} : { body: input.body }) })
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel()
          if (!input.redirects || hop === 3 || !response.headers.get('location')) throw new WebError('接口跳转被拒绝或网页跳转次数超限')
          const location = URL.parse(response.headers.get('location')!, url)
          if (!location) throw new WebError('目标网站返回了无效的跳转地址。')
          const next = parseUrl(location.href)
          if (next.origin !== url.origin) {
            const target = `${next.origin}${next.pathname}`
            const instruction = next.href !== target ? '已省略查询参数或片段，请用户提供可公开的最终直链，不要用此地址猜测重试。'
              : '如需读取，请对目标地址发起单独请求。'
            throw new WebError(`跨站跳转需要另行授权。目标：${target}。${instruction}`)
          }
          url = next
          continue
        }
        return { status: response.status, url: url.href, contentType: response.headers.get('content-type') ?? '', value: await read(response) }
      } finally {
        // 取消时不能等待代理回应尚未完成的 CONNECT。
        if (input.signal.aborted) await dispatcher.destroy()
        else await dispatcher.close()
      }
    }
  } catch (error) {
    if (input.signal.aborted) throw new WebError('网络请求已取消或超时')
    if (error instanceof WebError) throw error
    throw new WebError(input.proxyUrl ? '代理请求失败，请检查网页工具代理、网络与网址。未改走直连。' : '网络请求失败，请检查网络与网址')
  }
}

export async function pageRequest(input: HttpInput, network: WebNetwork): Promise<HttpOutput> {
  const { value, ...rest } = await checkedFetch(input, readText, network)
  return { ...rest, text: value }
}

export const publicRequest: HttpRequest = input => pageRequest(input, 'public')

/** 图片下载仅限公网。 */
export const publicDownload: HttpDownload = async ({ url, signal, maxBytes, proxyUrl, onProgress }) => {
  const { value, ...rest } = await checkedFetch({ url, signal, redirects: true, proxyUrl }, (response) => readBytes(response, maxBytes, onProgress))
  return { ...rest, bytes: value }
}

export function requireSuccess(status: number): void {
  if (status >= 200 && status < 300) return
  if (status === 401 || status === 403) throw new WebError('搜索凭据无效或权限不足')
  if (status === 402) throw new WebError('搜索服务额度不足')
  if (status === 429) throw new WebError('服务限流，请稍后手动重试')
  throw new WebError(`服务返回 HTTP ${status}，未自动重试或切换后端`)
}
