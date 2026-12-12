import { sanitizeFailureDetail } from '@chatsupi/core/pi'

const maxErrorBytes = 16 * 1024

async function errorBody(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return (text + decoder.decode()).trim()
      bytes += value.byteLength
      if (bytes > maxErrorBytes) return
      text += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel() }
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function errorMessage(body: unknown): string | undefined {
  const data = fields(body), error = fields(data.error), base = fields(data.base_resp)
  const detail = fields(Array.isArray(data.detail) ? data.detail[0] : data.detail)
  const message = [error.message, detail.message, detail.msg, base.status_msg, data.message, data.msg, data.detail, data.error, body]
    .find((item): item is string => typeof item === 'string' && !!item.trim())
  const code = [error.code, detail.status, base.status_code, data.code, error.type]
    .find(item => typeof item === 'number' || (typeof item === 'string' && !!item.trim()))
  if (code === undefined) return message
  return message ? `${code}：${message}` : String(code)
}

export function mediaErrorDetail(message: string | undefined, key?: string): string | undefined {
  return sanitizeFailureDetail(message, key)?.replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']+/gi, '$1?<已隐藏>')
}

export async function readMediaError(response: Response, signal: AbortSignal, key?: string): Promise<string | undefined> {
  const text = await errorBody(response).catch(() => { signal.throwIfAborted(); return undefined })
  if (!text) return
  let body: unknown
  try { body = JSON.parse(text) } catch {
    if (!/^text\/plain\b/i.test(response.headers.get('content-type') ?? '') || /^[{[<]/.test(text)) return
    return mediaErrorDetail(text.split(/\r?\n/, 1)[0], key)
  }
  return mediaErrorDetail(errorMessage(body), key)
}
