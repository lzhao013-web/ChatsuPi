import { z } from 'zod'
import { connectionProvider, type GlobalConnection } from '../contracts/configuration'
import { isKeyless, type AvailableModel } from '../contracts/model'

const pageSchema = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1).max(200), name: z.string().optional(), display_name: z.string().optional() })).max(10_000),
  has_more: z.boolean().optional(), last_id: z.string().nullable().optional(),
})
const responseLimit = 2 * 1024 * 1024
class ModelListError extends Error {}

async function readPage(response: Response): Promise<z.infer<typeof pageSchema>> {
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
  const result = pageSchema.safeParse(data)
  if (!result.success) throw new ModelListError('模型列表格式不合法')
  return result.data
}

/** 只接受已保存的连接。凭据由主进程按连接 ID 读取，不向渲染进程返回服务原始响应。 */
export async function listConnectionModels(connection: GlobalConnection, options: { apiKey?: string }): Promise<AvailableModel[]> {
  const keyless = isKeyless(connectionProvider(connection, 'models'))
  if (!keyless && !options.apiKey) throw new Error('当前连接尚未保存凭据')
  const anthropic = connection.kind === 'anthropic'
  const url = new URL(anthropic ? 'https://api.anthropic.com/v1/models' : `${connection.baseUrl!.replace(/\/+$/, '')}/models`)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (anthropic) { headers['x-api-key'] = options.apiKey!; headers['anthropic-version'] = '2023-06-01'; url.searchParams.set('limit', '1000') }
  else if (!keyless) headers.Authorization = `Bearer ${options.apiKey}`
  const models = new Map<string, AvailableModel>(), cursors = new Set<string>()
  const signal = AbortSignal.timeout(20_000)
  while (true) {
    let response: Response
    try { response = await fetch(url.href, { headers, redirect: 'error', signal }) }
    catch { throw new Error('无法获取模型列表，请检查连接和网络后重试，或手动添加模型') }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`获取模型列表失败（HTTP ${response.status}），请检查接口和凭据，或手动添加模型`) }
    let page: z.infer<typeof pageSchema>
    try { page = await readPage(response) }
    catch (cause) {
      if (cause instanceof ModelListError) throw cause
      throw new Error('无法读取模型列表，请重试或手动添加模型')
    }
    for (const model of page.data) if (!models.has(model.id)) models.set(model.id, { id: model.id, name: (model.display_name?.trim() || model.name?.trim() || model.id).slice(0, 120) })
    if (models.size > 10_000) throw new Error('模型列表过长，请手动添加模型')
    if (!anthropic || !page.has_more) break
    if (!page.last_id || cursors.has(page.last_id) || !page.data.length) throw new Error('模型列表分页信息不合法，请手动添加模型')
    if (models.size >= 10_000) throw new Error('模型列表过长，请手动添加模型')
    cursors.add(page.last_id); url.searchParams.set('after_id', page.last_id)
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}
