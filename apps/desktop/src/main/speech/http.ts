import { z } from 'zod'
import { mediaErrorDetail, readMediaError } from '../media-error'
import { modelProxyFetch, resolveProxyForUrl } from '../model-proxy'

export class SpeechRejected extends Error {}
export class SpeechOutcomeUnknown extends Error {}

export type SpeechHttp = { key: string; signal: AbortSignal; proxyUrl?: string }
export async function speechRequest(url: string, { key, signal, proxyUrl }: SpeechHttp, init: RequestInit) {
  signal.throwIfAborted()
  const proxy = resolveProxyForUrl(url, proxyUrl), transport = proxy ? modelProxyFetch(proxy) : fetch
  const response = await transport(url, { ...init, redirect: 'error', signal }).catch((error: unknown) => {
    signal.throwIfAborted()
    throw new SpeechOutcomeUnknown(proxy ? '语音服务代理请求失败，请检查网络代理配置。未改走直连。' : '未收到语音服务响应，请检查网络连接。', { cause: error })
  })
  if (!response.ok) {
    const detail = await readMediaError(response, signal, key)
    const Failure = response.status >= 500 || response.status === 408 ? SpeechOutcomeUnknown : SpeechRejected
    throw new Failure(`语音服务返回 HTTP ${response.status}${detail ? `：${detail}` : '，请检查凭据、模型和音色。'}`)
  }
  return response
}
export async function readBody(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('语音服务未返回内容。')
  const chunks: Uint8Array[] = []; let size = 0
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw new SpeechOutcomeUnknown('接收语音服务响应时连接中断。') })
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw new Error('语音服务返回的数据过大。')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, size)
}
export function parseSpeechJson(text: string): unknown {
  try {
    // MiniMax 文件编号是 int64。用原始数字文本传给复刻接口，不能经浮点数取整。
    return JSON.parse(text, (field: string, value: unknown, context?: { source?: string }) =>
      field === 'file_id' && typeof value === 'number' ? context?.source : value)
  } catch { throw new Error('语音服务未返回有效的 JSON。') }
}
const status = z.object({ base_resp: z.object({ status_code: z.number(), status_msg: z.string().nullish() }) })
export function checkMiniMax(body: unknown, key: string) {
  const result = status.safeParse(body)
  if (!result.success) throw new Error('MiniMax 未返回有效的状态。')
  const { status_code, status_msg } = result.data.base_resp
  if (status_code) {
    const detail = mediaErrorDetail(status_msg ?? undefined, key)
    const reason = status_code === 2061 ? '当前凭据的套餐不支持本次请求，请核对该项权限。' : detail || '请检查音色和账户。'
    throw new SpeechRejected(`MiniMax 请求失败（${status_code}）：${reason}`)
  }
}
