import { z } from 'zod'
import { connectionProvider, type GlobalConnection } from '../contracts/configuration'
import { googleGeminiEndpoint, googleGeminiModelId, isKeyless, type AvailableModel } from '../contracts/model'
import { chatGptModelCatalog, vertexModelCatalog } from './model-catalog'
import { modelPageReader, type ModelListOptions } from './model-list-http'
import { refreshOpenCodeGoCatalog, type SaveOpenCodeGoCatalog } from './opencode-go-catalog'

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

export async function listStandardModels(url: URL, format: 'openai' | 'anthropic' | 'google', headers: Record<string, string>, options: ModelListOptions): Promise<AvailableModel[]> {
  const read = modelPageReader(options), models = new Map<string, AvailableModel>(), cursors = new Set<string>()
  while (true) {
    let entries: { id: string; name?: string }[], cursor: string | null
    if (format === 'google') {
      const page = await read(url, headers, googlePageSchema)
      entries = (page.models ?? []).flatMap(model => {
        const id = googleGeminiModelId.safeParse(model.name.slice('models/'.length))
        return id.success && model.supportedGenerationMethods.includes('generateContent') ? [{ id: id.data, name: model.displayName }] : []
      })
      cursor = page.nextPageToken || null
    } else {
      const page = await read(url, headers, pageSchema)
      entries = page.data.map(model => ({ id: model.id, name: model.display_name?.trim() || model.name }))
      cursor = format === 'anthropic' && page.has_more ? page.last_id ?? '' : null
    }
    for (const model of entries) if (!models.has(model.id)) models.set(model.id, { id: model.id, name: (model.name?.trim() || model.id).slice(0, 120) })
    if (models.size > 10_000) throw new Error('模型列表过长，请手动添加模型')
    if (cursor === null) break
    if (!cursor || cursors.has(cursor) || (format === 'anthropic' && !entries.length)) throw new Error('模型列表分页信息不合法，请手动添加模型')
    if (models.size >= 10_000) throw new Error('模型列表过长，请手动添加模型')
    cursors.add(cursor); url.searchParams.set(format === 'google' ? 'pageToken' : 'after_id', cursor)
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/** 只接受已保存的连接。凭据由主进程按连接 ID 读取，不向渲染进程返回服务原始响应。 */
export async function listConnectionModels(connection: GlobalConnection, options: ModelListOptions & {
  apiKey?: string
  saveGoCatalog?: SaveOpenCodeGoCatalog
}): Promise<AvailableModel[]> {
  if (connection.kind === 'chatgpt-subscription') return structuredClone(chatGptModelCatalog)
  if (connection.kind === 'opencode-go') return refreshOpenCodeGoCatalog(options, options.saveGoCatalog)
  if (connection.kind === 'google-vertex') return structuredClone(vertexModelCatalog)
  const keyless = isKeyless(connectionProvider(connection, 'models'))
  if (!keyless && !options.apiKey) throw new Error('当前连接尚未保存凭据')
  const anthropic = connection.kind === 'anthropic', gemini = connection.kind === 'google-gemini'
  const url = new URL(anthropic ? 'https://api.anthropic.com/v1/models' : `${gemini ? googleGeminiEndpoint : connection.baseUrl!.replace(/\/+$/, '')}/models`)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (anthropic) { headers['x-api-key'] = options.apiKey!; headers['anthropic-version'] = '2023-06-01'; url.searchParams.set('limit', '1000') }
  else if (gemini) headers['x-goog-api-key'] = options.apiKey!
  else if (!keyless) headers.Authorization = `Bearer ${options.apiKey}`
  return listStandardModels(url, anthropic ? 'anthropic' : gemini ? 'google' : 'openai', headers, options)
}
