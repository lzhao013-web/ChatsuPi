import { readMediaError } from '../media-error'

export async function request(url: string | URL, signal: AbortSignal, init: RequestInit = {}, key?: string) {
  const r = await fetch(url, { ...init, signal, redirect: 'error' })
  if (!r.ok) {
    const detail = await readMediaError(r, signal, key)
    throw new Error(`绘图服务返回 HTTP ${r.status}${detail ? `：${detail}` : '，请检查模型、凭据与服务状态。'}`)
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
export async function json(response: Response): Promise<unknown> { return JSON.parse((await bytes(response, 24 * 1024 * 1024)).toString('utf8')) }
