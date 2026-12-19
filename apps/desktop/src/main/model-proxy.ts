import { isIP } from 'node:net'
import { Dispatcher1Wrapper, ProxyAgent } from 'undici'

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const family = isIP(host)
  if (family === 4) {
    const [a, b] = host.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  if (family === 6) {
    if (host === '::' || host === '::1') return true
    if (/^::ffff:/i.test(host)) {
      const tail = host.slice(7)
      // WHATWG URL 会把 ::ffff:127.0.0.1 规范化为十六进制 ::ffff:7f00:1。
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail)
      if (hex) {
        const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16)
        return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
      }
      return isPrivateHost(tail)
    }
    return /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host)
  }
  return false
}

/** 判断目标地址是否指向本机或内网私网服务。 */
export function isPrivateUrl(target: string | URL): boolean {
  const url = target instanceof URL ? target : URL.parse(target)
  return !!url && isPrivateHost(url.hostname)
}

/** 仅对公网目标使用全局网络代理，本机或内网兼容服务保持直连。 */
export function resolveProxyForUrl(target: string | URL, proxyUrl?: string): string | undefined {
  if (!proxyUrl) return undefined
  const url = target instanceof URL ? target : URL.parse(target)
  if (!url || !['http:', 'https:'].includes(url.protocol) || isPrivateHost(url.hostname)) return undefined
  return proxyUrl
}

/** 只为当前连接的请求指定代理，不修改进程的默认网络。 */
export function modelProxyFetch(proxyUrl: string): typeof fetch {
  return async (input, init) => {
    const dispatcher = new ProxyAgent(proxyUrl)
    // Electron 内置 fetch 使用旧版分发回调，不能直接传入 Undici 8 的代理。
    const request = { ...init, dispatcher: new Dispatcher1Wrapper(dispatcher) }
    try {
      return await fetch(input, request)
    } finally {
      // 等待流结束再回收连接，但不能阻塞调用方读取响应流。
      void dispatcher.close()
    }
  }
}
