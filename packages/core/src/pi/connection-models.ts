import { z } from 'zod'
import { connectionProvider, type GlobalConnection } from '../contracts/configuration'
import { googleGeminiEndpoint, googleGeminiModelId, isKeyless, type AvailableModel } from '../contracts/model'
import { chatGptModelCatalog, opencodeGo, vertexModelCatalog } from './model-catalog'

const pageSchema = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1).max(200), name: z.string().optional(), display_name: z.string().optional() })).max(10_000),
  has_more: z.boolean().optional(), last_id: z.string().nullable().optional(),
})
const googlePageSchema = z.object({
  models: z.array(z.object({
    name: z.string().startsWith('models/'), displayName: z.string().optional(), supportedGenerationMethods: z.array(z.string()),
  })).max(10_000).optional(),
  nextPageToken: z.string().optional(),
})
const responseLimit = 2 * 1024 * 1024
class ModelListError extends Error {}

async function readPage<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const reader = response.body?.getReader()
  if (!reader) throw new ModelListError('模型列表格式不合法')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > responseLimit) throw new ModelListError('模型列表响应过大，请手动添加模型')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  let data: unknown
  try { data = JSON.parse(new TextDecoder().decode(bytes)) }
  catch { throw new ModelListError('模型列表格式不合法') }
  const result = schema.safeParse(data)
  if (!result.success) throw new ModelListError('模型列表格式不合法')
  return result.data
}

/** 只接受已保存的连接。凭据由主进程按连接 ID 读取，不向渲染进程返回服务原始响应。 */
export async function listConnectionModels(connection: GlobalConnection, options: { apiKey?: string; fetch?: typeof fetch; timeoutMilliseconds?: number }): Promise<AvailableModel[]> {
  if (connection.kind === 'chatgpt-subscription') return structuredClone(chatGptModelCatalog)
  if (connection.kind === 'opencode-go') return opencodeGo.getModels().map(({ id, name }) => ({ id, name }))
  if (connection.kind === 'google-vertex') return structuredClone(vertexModelCatalog)
  const keyless = isKeyless(connectionProvider(connection, 'models'))
  if (!keyless && !options.apiKey) throw new Error('当前连接尚未保存凭据')
  const anthropic = connection.kind === 'anthropic'
  const gemini = connection.kind === 'google-gemini'
  const url = new URL(anthropic ? 'https://api.anthropic.com/v1/models' : `${gemini ? googleGeminiEndpoint : connection.baseUrl!.replace(/\/+$/, '')}/models`)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (anthropic) { headers['x-api-key'] = options.apiKey!; headers['anthropic-version'] = '2023-06-01'; url.searchParams.set('limit', '1000') }
  else if (gemini) headers['x-goog-api-key'] = options.apiKey!
  else if (!keyless) headers.Authorization = `Bearer ${options.apiKey}`
  const models = new Map<string, AvailableModel>(), cursors = new Set<string>()
  const signal = options.timeoutMilliseconds === undefined ? undefined : AbortSignal.timeout(options.timeoutMilliseconds)
  const failIfTimedOut = () => { if (signal?.aborted) throw new Error(`获取模型列表达到 ${options.timeoutMilliseconds! / 1000} 秒超时上限`) }
  const transport = options.fetch ?? globalThis.fetch
  while (true) {
    let response: Response
    try { response = await transport(url.href, { headers, redirect: 'error', signal }) }
    catch { failIfTimedOut(); throw new Error(`无法获取模型列表，请检查连接和网络${options.fetch ? '代理' : ''}后重试，或手动添加模型`) }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`获取模型列表失败（HTTP ${response.status}），请检查接口和凭据，或手动添加模型`) }
    let entries: { id: string; name?: string }[], cursor: string | null
    try {
      if (gemini) {
        const page = await readPage(response, googlePageSchema)
        entries = (page.models ?? []).flatMap((model) => {
          const id = googleGeminiModelId.safeParse(model.name.slice('models/'.length))
          return id.success && model.supportedGenerationMethods.includes('generateContent') ? [{ id: id.data, name: model.displayName }] : []
        })
        cursor = page.nextPageToken || null
      } else {
        const page = await readPage(response, pageSchema)
        entries = page.data.map((model) => ({ id: model.id, name: model.display_name?.trim() || model.name }))
        cursor = anthropic && page.has_more ? page.last_id ?? '' : null
      }
    } catch (cause) {
      failIfTimedOut()
      if (cause instanceof ModelListError) throw cause
      throw new Error('无法读取模型列表，请重试或手动添加模型')
    }
    for (const model of entries) if (!models.has(model.id)) models.set(model.id, { id: model.id, name: (model.name?.trim() || model.id).slice(0, 120) })
    if (models.size > 10_000) throw new Error('模型列表过长，请手动添加模型')
    if (cursor === null) break
    if (!cursor || cursors.has(cursor) || (anthropic && !entries.length)) throw new Error('模型列表分页信息不合法，请手动添加模型')
    if (models.size >= 10_000) throw new Error('模型列表过长，请手动添加模型')
    cursors.add(cursor); url.searchParams.set(gemini ? 'pageToken' : 'after_id', cursor)
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}
