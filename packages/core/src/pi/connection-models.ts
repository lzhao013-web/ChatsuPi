import { z } from 'zod'
import { connectionProvider, type GlobalConnection } from '../contracts/configuration'
import { vertexEndpoint, googleGeminiEndpoint, googleGeminiModelId, isKeyless, type AvailableModel } from '../contracts/model'
import { chatGptEndpoint, chatGptModelCatalog, vertexModelCatalog } from './model-catalog'
import { modelPageReader, type ModelListOptions } from './model-list-http'
import { goCatalogUrl, refreshOpenCodeGoCatalog, type SaveOpenCodeGoCatalog } from './opencode-go-catalog'

// 各服务的输入声明是可选扩展。字段缺失或格式不符不等于仅文本，也不应使整页模型不可用。
const inputs = z.array(z.string().trim().min(1)).nonempty().optional().catch(undefined)
const flag = z.boolean().optional().catch(undefined)
const inputFields = z.object({
  input_modalities: inputs, inputModalities: inputs, supports_vision: flag,
  architecture: z.object({ input_modalities: inputs }).optional().catch(undefined),
  modalities: z.object({ input: inputs, input_modalities: inputs }).optional().catch(undefined),
  capabilities: z.object({
    vision: flag, image_input: z.union([z.boolean(), z.object({ supported: z.boolean() })]).optional().catch(undefined),
  }).optional().catch(undefined),
})

function reportedImageInput(model: z.infer<typeof inputFields>): AvailableModel['imageInput'] {
  const image = model.capabilities?.image_input
  const declarations = new Set<boolean>()
  for (const value of [typeof image === 'boolean' ? image : image?.supported, model.capabilities?.vision, model.supports_vision]) {
    if (value !== undefined) declarations.add(value)
  }
  for (const list of [model.input_modalities, model.inputModalities, model.architecture?.input_modalities, model.modalities?.input, model.modalities?.input_modalities]) {
    if (list) declarations.add(list.some(value => /^image(?:\/.+)?$/i.test(value)))
  }
  return declarations.size > 1 ? null : declarations.values().next().value
}

const pageSchema = z.object({
  data: z.array(inputFields.extend({ id: z.string().trim().min(1).max(200), name: z.string().optional(), display_name: z.string().optional() })).max(10_000),
  has_more: z.boolean().optional(), last_id: z.string().nullable().optional(),
})
const googlePageSchema = z.object({
  models: z.array(inputFields.extend({
    name: z.string().startsWith('models/'), displayName: z.string().optional(), supportedGenerationMethods: z.array(z.string()),
  })).max(10_000).optional(),
  nextPageToken: z.string().optional(),
})

export async function listStandardModels(url: URL, format: 'openai' | 'anthropic' | 'google', headers: Record<string, string>, options: ModelListOptions): Promise<AvailableModel[]> {
  const read = modelPageReader(options), models = new Map<string, AvailableModel>(), cursors = new Set<string>()
  while (true) {
    let entries: { id: string; name?: string; imageInput?: boolean | null }[], cursor: string | null
    if (format === 'google') {
      const page = await read(url, headers, googlePageSchema)
      entries = (page.models ?? []).flatMap(model => {
        const id = googleGeminiModelId.safeParse(model.name.slice('models/'.length))
        return id.success && model.supportedGenerationMethods.includes('generateContent') ? [{ id: id.data, name: model.displayName, imageInput: reportedImageInput(model) }] : []
      })
      cursor = page.nextPageToken || null
    } else {
      const page = await read(url, headers, pageSchema)
      entries = page.data.map(model => ({ id: model.id, name: model.display_name?.trim() || model.name, imageInput: reportedImageInput(model) }))
      cursor = format === 'anthropic' && page.has_more ? page.last_id ?? '' : null
    }
    for (const { id, name, imageInput } of entries) {
      const item: AvailableModel = models.get(id) ?? { id, name: (name?.trim() || id).slice(0, 120) }
      if (imageInput !== undefined) item.imageInput = item.imageInput === undefined || item.imageInput === imageInput ? imageInput : null
      models.set(id, item)
    }
    if (models.size > 10_000) throw new Error('模型列表过长，请手动添加模型')
    if (cursor === null) break
    if (!cursor || cursors.has(cursor) || (format === 'anthropic' && !entries.length)) throw new Error('模型列表分页信息不合法，请手动添加模型')
    if (models.size >= 10_000) throw new Error('模型列表过长，请手动添加模型')
    cursors.add(cursor); url.searchParams.set(format === 'google' ? 'pageToken' : 'after_id', cursor)
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function connectionProbeUrl(connection: GlobalConnection) {
  switch (connection.kind) {
    case 'anthropic': return 'https://api.anthropic.com/v1/models'
    case 'google-gemini': return `${googleGeminiEndpoint}/models`
    case 'openai-compatible': return `${connection.baseUrl!.replace(/\/+$/, '')}/models`
    case 'google-vertex': return vertexEndpoint(connection.vertex!)
    case 'chatgpt-subscription': return `${chatGptEndpoint}/models`
    case 'opencode-go': return goCatalogUrl
  }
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
  const url = new URL(connectionProbeUrl(connection))
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (anthropic) { headers['x-api-key'] = options.apiKey!; headers['anthropic-version'] = '2023-06-01'; url.searchParams.set('limit', '1000') }
  else if (gemini) headers['x-goog-api-key'] = options.apiKey!
  else if (!keyless) headers.Authorization = `Bearer ${options.apiKey}`
  return listStandardModels(url, anthropic ? 'anthropic' : gemini ? 'google' : 'openai', headers, options)
}
