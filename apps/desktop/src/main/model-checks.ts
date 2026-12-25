import { randomUUID } from 'node:crypto'
import { globalConnectionSchema } from '@chatsupi/core/configuration'
import { connectionProbeUrl, executeOnce, type ExecuteInput } from '@chatsupi/core/pi'
import { modelProxyFetch } from './model-proxy'

export class ModelRequests {
  private jobs = new Map<string, AbortController>()
  async run<T>(id: string = randomUUID(), request: (signal: AbortSignal) => Promise<T>) {
    if (this.jobs.has(id)) throw new Error('模型请求已在进行中。')
    const controller = new AbortController()
    this.jobs.set(id, controller)
    try { return await request(controller.signal) }
    finally { this.jobs.delete(id) }
  }
  cancel(id: string) { this.jobs.get(id)?.abort() }
  cancelAll() { for (const job of this.jobs.values()) job.abort() }
}

function requestSignal(signal: AbortSignal, milliseconds?: number) {
  return milliseconds === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(milliseconds)])
}

// 允许检查未保存的地址，但绝不读取凭据或跟随重定向。
export async function checkConnection(input: unknown, signal: AbortSignal, milliseconds?: number) {
  const parsed = globalConnectionSchema.safeParse(input)
  if (!parsed.success) throw new Error('请检查连接名称、地址、代理和远程 HTTP 授权。')
  const connection = parsed.data
  const request = connection.proxyUrl ? modelProxyFetch(connection.proxyUrl) : fetch
  const combined = requestSignal(signal, milliseconds)
  try {
    const response = await request(connectionProbeUrl(connection), { signal: combined, redirect: 'manual' })
    void response.body?.cancel().catch(() => {})
    return response.status
  } catch (cause) {
    if (signal.aborted) throw new Error('已取消测试连接。')
    if (combined.aborted) throw new Error('测试连接超时，请检查网络或调整模型列表超时。')
    const code = (cause as { cause?: { code?: string } })?.cause?.code
    const detail = code === 'ENOTFOUND' ? '无法解析域名' : code === 'ECONNREFUSED' ? '连接被拒绝' : '请检查地址、网络和代理'
    throw new Error(`无法连接，${detail}。`)
  }
}

export async function checkModel(prepared: Pick<ExecuteInput, 'model' | 'options' | 'streamFn' | 'diagnosticKey'>, signal: AbortSignal, milliseconds?: number) {
  const combined = requestSignal(signal, milliseconds)
  let http: number | undefined
  const request = prepared.options.fetch ?? fetch
  const result = await executeOnce({ ...prepared, signal: combined, requireReplyText: true,
    messages: [{ role: 'user', content: '请只回复 OK。', timestamp: Date.now() }],
    // 只记录服务状态码，不把供应商的错误正文或请求信息传给界面。
    options: { ...prepared.options, fetch: async (input, init) => {
      const response = await request(input, init)
      if (!response.ok) http = response.status
      return response
    } },
    onFailure: undefined,
  })
  if (signal.aborted) throw new Error('已取消测试模型。')
  if (combined.aborted) throw new Error('测试模型超时，请检查单次模型请求超时设置。')
  if (result.status === 'succeeded') return result.text
  if (http) {
    const hint = http === 401 || http === 403 ? '请检查凭据和模型访问权限。'
      : http === 404 ? '请检查接口地址和模型 ID。' : http === 429 ? '请检查额度或稍后重试。'
        : http >= 500 ? '服务异常，请稍后重试。' : '请检查模型 ID、参数和请求方式。'
    throw new Error(`模型请求失败（HTTP ${http}），${hint}`)
  }
  if (result.status === 'failed') {
    if (result.error === 'provider' && result.hint) throw new Error(result.hint)
    if (result.error === 'output-limit') throw new Error('回复达到输出上限，请调高最大输出后重试。')
    if (result.error === 'missing-reply') throw new Error('模型没有返回正文。')
    if (result.error === 'unsupported-response') throw new Error('模型没有按预期返回文本。')
  }
  throw new Error('模型请求失败，请检查网络、凭据、模型 ID 和请求方式。')
}
