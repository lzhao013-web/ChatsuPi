import { z } from 'zod'
import { modelHttpError, modelNetworkError } from './request-error'

export interface ModelListOptions { fetch?: typeof fetch; timeoutMilliseconds?: number; signal?: AbortSignal }
const responseLimit = 2 * 1024 * 1024
class ModelListError extends Error {}

/** 同一次刷新（含分页）共用取消信号和用户设置的总时限。 */
export function modelPageReader(options: ModelListOptions) {
  const ms = options.timeoutMilliseconds
  const timeout = ms === undefined ? undefined : AbortSignal.timeout(ms)
  const signal = timeout && options.signal ? AbortSignal.any([timeout, options.signal]) : timeout ?? options.signal
  return async <T>(url: URL, headers: Record<string, string>, schema: z.ZodType<T>, format: 'json' | 'text' = 'json'): Promise<T> => {
    try {
      const response = await (options.fetch ?? globalThis.fetch)(url.href, { headers, redirect: 'error', signal })
      if (!response.ok) { await response.body?.cancel(); throw new ModelListError(modelHttpError(response.status, '获取模型列表失败')) }
      const reader = response.body?.getReader()
      if (!reader) throw new ModelListError('模型列表格式不合法')
      const chunks: Uint8Array[] = []; let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > responseLimit) throw new ModelListError('模型列表响应过大')
          chunks.push(value)
        }
      } finally { await reader.cancel() }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      const text = new TextDecoder().decode(bytes)
      let data: unknown
      try { data = format === 'json' ? JSON.parse(text) : text } catch { throw new ModelListError('模型列表格式不合法') }
      const result = schema.safeParse(data)
      if (!result.success) throw new ModelListError('模型列表格式不合法')
      return result.data
    } catch (error) {
      if (timeout?.aborted) throw new Error(`获取模型列表达到 ${ms! / 1000} 秒超时上限`)
      if (signal?.aborted) throw new Error('已取消获取模型列表')
      if (error instanceof ModelListError) throw error
      throw new Error(`无法获取模型列表。${modelNetworkError(error)}`)
    }
  }
}
