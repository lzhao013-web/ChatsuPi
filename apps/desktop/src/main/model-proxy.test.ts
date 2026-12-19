import { describe, expect, it } from 'vitest'
import { resolveProxyForUrl } from './model-proxy'

describe('全局代理目标判定', () => {
  const proxy = 'http://127.0.0.1:7890'

  it('对公网 HTTP(S) 地址启用代理', () => {
    expect(resolveProxyForUrl('https://api.openai.com/v1/images/generations', proxy)).toBe(proxy)
    expect(resolveProxyForUrl('https://generativelanguage.googleapis.com/v1beta/models', proxy)).toBe(proxy)
    expect(resolveProxyForUrl('http://8.8.8.8/resource', proxy)).toBe(proxy)
  })

  it('对本机与内网兼容服务保持直连', () => {
    for (const url of [
      'http://localhost:8080/v1',
      'http://foo.localhost/v1',
      'http://tts.local:9000/v1',
      'http://127.0.0.1:7860/api',
      'http://10.0.0.5:8000/v1',
      'http://172.16.1.2:8000/v1',
      'http://192.168.1.10:8000/v1',
      'http://[::1]:8000/v1',
      'http://[fd00::1]:8000/v1',
      'http://[::ffff:127.0.0.1]:8000/v1',
    ]) {
      expect(resolveProxyForUrl(url, proxy), url).toBeUndefined()
    }
    expect(resolveProxyForUrl('https://api.openai.com/v1', undefined)).toBeUndefined()
  })
})
