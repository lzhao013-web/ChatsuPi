import { readMediaError } from '../media-error'
import { modelProxyFetch, resolveProxyForUrl } from '../model-proxy'

export class DrawingHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export async function request(url: string | URL, signal: AbortSignal, init: RequestInit = {}, key?: string, proxyUrl?: string) {
  const effectiveProxy = resolveProxyForUrl(url, proxyUrl)
  const transport = effectiveProxy ? modelProxyFetch(effectiveProxy) : fetch
  const r = await transport(url, { ...init, signal, redirect: 'error' }).catch((error: unknown) => {
    if (effectiveProxy && !signal.aborted) {
      throw new Error('绘图服务代理请求失败，请检查网络代理配置。未改走直连。', { cause: error })
    }
    throw error
  })
  if (!r.ok) {
    const detail = await readMediaError(r, signal, key)
    throw new DrawingHttpError(r.status, `绘图服务返回 HTTP ${r.status}${detail ? `：${detail}` : '，请检查模型、凭据与服务状态。'}`)
  }
  return r
}
export async function bytes(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('绘图服务没有返回内容')
  const chunks: Uint8Array[] = []; let size = 0
  try { for (;;) { const part = await reader.read(); if (part.done) break
    size += part.value.byteLength
    if (size > limit) { await reader.cancel(); throw new Error('绘图服务响应过大') }
    chunks.push(part.value)
  } } finally { reader.releaseLock() }
  return Buffer.concat(chunks, size)
}
export const jsonBody = (value: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
export async function json(response: Response, limit = 24 * 1024 * 1024): Promise<unknown> {
  const body = await bytes(response, limit)
  try { return JSON.parse(body.toString('utf8')) }
  catch { throw new Error('绘图服务返回了无效的 JSON。') }
}
