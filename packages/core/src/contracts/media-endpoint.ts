import { z } from 'zod'

export const mediaBaseUrl = z.string().trim().min(1).max(2048).refine(value => {
  const url = URL.parse(value)
  return !!url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}, '请输入 HTTP 或 HTTPS 根地址，不包含凭据、查询参数或片段。')

export function mediaRoot(value: string): string {
  const url = new URL(mediaBaseUrl.parse(value))
  return url.origin + (url.pathname.replace(/\/+$/, '') || '/v1')
}

export function localSpeechRoot(value: string): string {
  const url = new URL(value)
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/v1') ? path : `${path}/v1`
  return url.href
}

export function mediaCredentialScope(provider: string, baseUrl?: string) {
  return provider === 'compatible' ? `${provider}:${mediaRoot(baseUrl ?? '')}` : provider
}
