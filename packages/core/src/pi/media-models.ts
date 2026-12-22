import { z } from 'zod'
import { imageModelId, imageModels, imageRatio, resolution, modelCatalog, seedreamSnapshot, type ModelCatalog } from '../contracts/illustration'
import { localSpeechRoot, mediaRoot } from '../contracts/media-endpoint'
import type { MediaModel, MediaModelTarget } from '../contracts/media-models'
import { googleGeminiEndpoint, type AvailableModel } from '../contracts/model'
import { speechModels, speechRoots } from '../contracts/speech-providers'
import { listStandardModels } from './connection-models'
import { modelPageReader, type ModelListOptions } from './model-list-http'

const id = z.string().trim().min(1).max(200)
const arkPage = z.object({ data: z.array(z.object({ id, name: z.string().optional(), modalities: z.object({ output_modalities: z.array(z.string()) }).optional() })).max(10_000) })
const elevenPage = z.array(z.object({ model_id: id, name: z.string().optional(), can_do_text_to_speech: z.boolean().optional() })).max(10_000)

const enumeration = z.object({ type: z.literal('enum'), values: z.array(z.string()).max(128) })
const references = z.object({ min: z.int().nonnegative().optional(), max: z.int().nonnegative() })
const routerModel = z.object({ id, name: z.string().optional(), supported_parameters: z.record(z.string(), z.unknown()).optional(),
  input_modalities: z.array(z.object({ type: z.string(), supported_inputs: z.object({ references: references.optional() }).optional() })).optional() })
function routerEntry(m: z.infer<typeof routerModel>): MediaModel {
  const result: MediaModel = { id: m.id, name: m.name || m.id }, params = m.supported_parameters ?? {}
  const catalog: ModelCatalog = { model: m.id }
  const options = <T extends string>(key: string, schema: z.ZodType<T>) => {
    const list = enumeration.safeParse(params[key])
    if (list.success) return [...new Set(list.data.values.flatMap(value => {
      const parsed = schema.safeParse(value)
      return parsed.success ? [parsed.data] : []
    }))]
  }
  const image = m.input_modalities?.find(i => i.type === 'image')
  const count = references.safeParse(params.input_references).data, constraint = image?.supported_inputs?.references
  const min = constraint?.min ?? count?.min, max = constraint?.max ?? count?.max
  if (min && (min > 8 || max !== undefined && min > max)) return { ...result, unavailable: '参考图数量要求超出应用支持范围' }
  if (min) catalog.minRefs = min
  if (max !== undefined) catalog.maxRefs = Math.min(8, max)
  else if (m.input_modalities?.length && !image) catalog.maxRefs = 0
  const ratios = options('aspect_ratio', imageRatio), resolutions = options('resolution', resolution)
  if (ratios) catalog.ratios = ratios
  if (resolutions) catalog.resolutions = resolutions
  if (z.object({ type: z.literal('boolean') }).safeParse(params.size).success) catalog.pixels = true
  const formats = options('output_format', z.enum(['png','jpeg'])), quality = options('quality', z.enum(['auto','low','medium','high','xhigh','max']))
  if (formats) catalog.formats = formats
  if (quality) catalog.quality = quality
  if (Object.hasOwn(params, 'seed')) catalog.seed = true
  // 完整的图片输出声明与仅提供部分字段的目录不同，未列出的选项不可用。
  if (Object.hasOwn(params, 'n') || Object.hasOwn(params, 'input_references')) {
    catalog.resolutions ??= []; catalog.ratios ??= []; catalog.formats ??= []; catalog.quality ??= []; catalog.seed ??= false
  }
  if (Object.keys(catalog).length > 1 && modelCatalog.safeParse(catalog).success) result.catalog = catalog
  return result
}

const speechEntry = z.object({ id, name: z.string().optional(), input_modalities: z.array(z.object({ type: z.string() })).optional(),
  output_modalities: z.array(z.object({ type: z.string(), supported_parameters: z.record(z.string(), z.unknown()).optional() })) })
function routerSpeech(m: z.infer<typeof speechEntry>): MediaModel[] {
  const output = m.output_modalities.find(o => o.type === 'speech')
  if (!output || m.input_modalities && !m.input_modalities.some(i => i.type === 'text')) return []
  const params = output.supported_parameters ?? {}, formats = enumeration.safeParse(params.response_format).data
  const speed = z.object({ type: z.literal('range'), min: z.number().positive(), max: z.number().positive() }).safeParse(params.speed).data
  return [{ id: m.id, name: m.name || m.id, unavailable: formats && !formats.values.includes('pcm') ? '模型不支持 PCM 输出' : undefined,
    speechCatalog: { model: m.id, instructions: Object.hasOwn(params, 'instructions'), ...(speed && speed.min <= speed.max && { speed: [speed.min, speed.max] }) } }]
}

const qwenGuide = 'https://help.aliyun.com/zh/model-studio/token-plan-image-generation.md'
function qwenPlanModels(markdown: string): AvailableModel[] {
  const lines = markdown.split(/\r?\n/).map(line => line.trim())
  const start = lines.findIndex(line => /^##\s+支持的模型(?:\s|$)/.test(line))
  const section = lines.slice(start + 1), end = section.findIndex(line => /^#{1,2}\s/.test(line))
  const rows = section.slice(0, end < 0 ? undefined : end).filter(line => line.startsWith('|'))
  const invalid = () => new Error('未能识别阿里云文档中的图像模型表，请查看套餐文档或手填模型 ID。')
  if (start < 0 || rows.length < 3 || !/^\|\s*模型\s*\|\s*说明\s*\|$/.test(rows[0])) throw invalid()
  return rows.slice(2).map(row => {
    const cells = /^\|\s*`?([\w.-]+)`?\s*\|\s*([^|]+?)\s*\|$/.exec(row)
    if (!cells || !imageModelId.safeParse(cells[1]).success) throw invalid()
    return { id: cells[1], name: cells[2] }
  })
}

const comfyNode = z.object({ input: z.object({ required: z.record(z.string(), z.unknown()).optional(), optional: z.record(z.string(), z.unknown()).optional() }) })
const files = z.array(z.string().min(1).max(4096)).max(10_000)
const combo = z.union([z.tuple([files]).rest(z.unknown()).transform(([values]) => values),
  z.tuple([z.literal('COMBO'), z.object({ options: files })]).rest(z.unknown()).transform(([, spec]) => spec.options)])

export async function listMediaModels(target: MediaModelTarget, key: string, options: ModelListOptions): Promise<MediaModel[]> {
  const { provider } = target, read = modelPageReader(options)
  if (provider === 'comfy') {
    const url = new URL(`http://127.0.0.1:${target.port}/object_info/${encodeURIComponent(target.nodeClass)}`)
    const nodes = await read(url, { Accept: 'application/json' }, z.record(z.string(), comfyNode))
    const input = nodes[target.nodeClass]?.input
    const values = combo.safeParse(input?.required?.[target.field] ?? input?.optional?.[target.field])
    if (!values.success) throw new Error(`本机 ComfyUI 未提供 ${target.nodeClass}.${target.field} 的模型选项。`)
    return [...new Set(values.data)].map(file => ({ id: file, name: file }))
  }
  if (provider === 'qwen') {
    const text = await read(new URL(qwenGuide), { Accept: 'text/markdown' }, z.string(), 'text')
    return qwenPlanModels(text)
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  const gemini = provider === 'google' || provider === 'compatible' && target.kind === 'drawing' && target.gemini
  if (gemini && key) headers['x-goog-api-key'] = key
  else if (provider === 'elevenlabs') headers['xi-api-key'] = key
  else if (key && provider !== 'local') headers.Authorization = `Bearer ${key}`
  let models: MediaModel[], adapted: readonly string[] | undefined
  if (provider === 'openrouter' && target.kind === 'speech') {
    const page = await read(new URL(`${speechRoots.openrouter}/audio/speech/models`), headers, z.object({ data: z.array(speechEntry).max(10000) }))
    models = page.data.flatMap(routerSpeech)
  } else if (provider === 'openrouter') {
    const page = await read(new URL('https://openrouter.ai/api/v1/images/models'), headers, z.object({ data: z.array(routerModel).max(10000) }))
    models = page.data.map(routerEntry)
  } else if (provider === 'seedream') {
    const page = await read(new URL('https://ark.cn-beijing.volces.com/api/v3/models'), headers, arkPage)
    adapted = imageModels.seedream
    models = page.data.filter(m => m.modalities ? m.modalities.output_modalities.includes('image') : /^doubao-seedream-/.test(m.id))
      .map(m => ({ id: m.id, name: m.name || m.id }))
  } else if (provider === 'elevenlabs') {
    const page = await read(new URL(`${speechRoots.elevenlabs}/models`), headers, elevenPage)
    models = page.filter(m => m.can_do_text_to_speech === true).map(m => ({ id: m.model_id, name: m.name || m.model_id }))
  } else {
    const root = provider === 'compatible' ? mediaRoot(target.baseUrl) : provider === 'local' ? localSpeechRoot(target.baseUrl)
      : provider === 'google' ? googleGeminiEndpoint : provider === 'siliconflow' ? 'https://api.siliconflow.cn/v1' : speechRoots[provider]
    const url = new URL(`${root}/models`)
    if (provider === 'siliconflow') {
      url.searchParams.set('type', target.kind === 'speech' ? 'audio' : 'image')
      adapted = target.kind === 'speech' ? speechModels.siliconflow : imageModels.siliconflow
    }
    models = await listStandardModels(url, gemini ? 'google' : 'openai', headers, options)
    // 通用目录不提供接口类型，用已知命名系列筛选候选项，不从 ID 推断额外能力。
    if (provider === 'google' && target.kind === 'speech') { models = models.filter(m => /-tts(?:-|$)/i.test(m.id)); adapted = speechModels.google }
    if (provider === 'google' && target.kind === 'drawing') models = models.filter(m => /^gemini-(?:.*-image(?:-|$)|nano-banana-)/i.test(m.id))
    if (provider === 'openai' && target.kind === 'drawing') models = models.filter(m => /^(?:gpt-image-|chatgpt-image-)/.test(m.id))
    if (provider === 'openai' && target.kind === 'speech') {
      models = models.filter(m => /(?:^|-)tts(?:-|$)/.test(m.id))
    }
    if (provider === 'minimax') { models = models.filter(m => /^speech-/i.test(m.id)); adapted = speechModels.minimax }
  }
  const unique = new Map<string, MediaModel>()
  for (const m of models) {
    const unavailable = m.unavailable ?? (adapted && !adapted.includes(m.id) && !(provider === 'seedream' && seedreamSnapshot.test(m.id)) ? '尚未适配此模型的参数'
      : target.kind === 'drawing' && !imageModelId.safeParse(m.id).success ? '此 ID 不符合绘图接口格式' : undefined)
    if (!unique.has(m.id)) unique.set(m.id, { id: m.id, name: (m.name.trim() || m.id).slice(0, 120), ...(unavailable && { unavailable }), ...(m.catalog && { catalog: m.catalog }), ...(m.speechCatalog && { speechCatalog: m.speechCatalog }) })
  }
  return [...unique.values()].sort((a, b) => a.id.localeCompare(b.id))
}
