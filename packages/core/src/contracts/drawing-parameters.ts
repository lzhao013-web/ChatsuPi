import { z } from 'zod'
import type { ImagePreset } from './illustration'
import { comfyInputs } from './comfy-workflow'
import { providerLimits, routerCatalog } from './drawing-capabilities'

const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/).refine(k => !Object.hasOwn(Object.prototype, k) && k !== 'prototype')
export const drawingParams = z.record(key, z.union([z.string().max(4096), z.number(), z.boolean()])).refine(v => Object.keys(v).length <= 64, '最多设置 64 个绘图参数。')
export type DrawingParams = z.infer<typeof drawingParams>
export const toolParams = z.array(key).max(64)
export const comfyControl = z.strictObject({
  key, label: z.string().trim().min(1).max(80), field: z.string().min(1), nodeId: z.string().min(1),
  kind: z.enum(['integer', 'number', 'slider', 'select', 'toggle', 'text']),
  min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional(),
  choices: z.array(z.string().max(4096)).min(1).max(256).optional(), manual: z.boolean().optional(),
})
export const customControl = comfyControl.omit({ nodeId: true, field: true })
export type ComfyControl = z.infer<typeof comfyControl>
export type DrawingField = Omit<ComfyControl, 'nodeId' | 'field'> & { initial?: string | number | boolean }
const choice = (key: string, label: string, ...choices: string[]): DrawingField => ({ key, label, kind: 'select', choices })
const integer = (key: string, label: string, min: number, max: number): DrawingField => ({ key, label, kind: 'integer', min, max })
const slider = (key: string, label: string, min: number, max: number, step: number): DrawingField => ({ key, label, kind: 'slider', min, max, step })
const flag = (key: string, label: string): DrawingField => ({ key, label, kind: 'toggle' })
const seed = integer('seed', '随机种子', 0, 2147483647)
const steps = (max: number) => integer('steps', '采样步数', 1, max)
const format = choice('output_format', '图片格式', 'png', 'jpeg')
const quality = choice('quality', '画质', 'auto', 'low', 'medium', 'high')
const compression = integer('output_compression', 'JPEG 压缩质量', 0, 100)
const watermark = flag('watermark', '可见水印')

export function resolutionKey(p: ImagePreset) {
  if (p.service === 'replicate') return 'megapixels'
  if (p.service === 'openrouter') return 'resolution'
  if (p.service === 'google' || p.service === 'compatible' && p.protocol === 'gemini') return 'imageSize'
  if (p.service === 'compatible' && p.protocol === 'chat') return 'image_size'
}
export function drawingFields(p: ImagePreset, references = 0): DrawingField[] {
  const fields = protocolFields(p)
  const key = resolutionKey(p)
  if (key && p.service !== 'comfy') {
    const choices = providerLimits(p, references).resolutions
    if (choices?.length) fields.unshift(choice(key, key === 'megapixels' ? '总像素（百万）' : '分辨率', ...choices))
  }
  if (p.service === 'compatible' && p.controls?.length) {
    const extra = extraParameters(p.extra)
    for (const c of p.controls) {
      checkExtra(c.key)
      if (fields.some(f => f.key === c.key || f.label === c.label) || Object.hasOwn(extra, c.key)) throw new Error(`绘图控件与已有参数重复：${c.label}`)
      validateControl(c)
      for (const value of c.choices ?? []) checkExtra(c.key, value)
      fields.push(c)
    }
  }
  return fields
}
function validateControl(c: DrawingField) {
  if (c.kind === 'slider' && (c.min === undefined || c.max === undefined) || c.min !== undefined && c.max !== undefined && c.min >= c.max) throw new Error(`请检查「${c.label}」的范围。`)
  if (c.kind === 'select' && (!c.choices?.length || c.choices.some(v => !v.trim()) || new Set(c.choices).size !== c.choices.length)) throw new Error(`请填写「${c.label}」的选项。`)
}
function protocolFields(p: ImagePreset): DrawingField[] {
  switch (p.service) {
    case 'comfy': {
      const { inputs } = comfyInputs(p.workflow)
      const fields: DrawingField[] = p.bindings?.some(b => b.role === 'seed') || inputs.some(i => i.value === '%seed%') ? [seed] : []
      for (const c of p.controls ?? []) {
        const input = inputs.find(i => i.nodeId === c.nodeId && i.field === c.field)
        if (/^(?:(?:api|secret)[-_]?key|(?:api|access|auth|bearer|refresh)[-_]?token|token|password|authorization|client[-_]?secret)$/i.test(c.field)) throw new Error('不能把凭据字段设为绘图控件。')
        if (!input || input.placeholder || p.bindings?.some(b => b.nodeId === c.nodeId && b.field === c.field)) throw new Error(`「${c.label}」绑定的输入不可用或已被占用。`)
        if (fields.some(f => f.key === c.key) || fields.some(f => f.label === c.label)) throw new Error(`绘图控件名称或标识重复：${c.label}`)
        validateControl(c)
        const type = c.kind === 'toggle' ? 'boolean' : c.kind === 'text' || c.kind === 'select' ? 'string' : 'number'
        if (typeof input.value !== type) throw new Error(`「${c.label}」的控件类型与节点输入不符。`)
        fields.push({ ...c, initial: input.value })
      }
      return fields
    }
    case 'compatible':
      if (p.protocol === 'chat') return [choice('modalities', '输出模态', 'image', 'image,text')]
      if (p.protocol !== 'gemini') return [quality, format, choice('background', '背景', 'auto', 'opaque', 'transparent')]
      return []
    case 'openai': return [quality, format, compression, ...(/^(gpt-image-1|chatgpt-image-)/.test(p.model) ? [choice('background', '背景', 'auto', 'opaque', 'transparent')] : [])]
    case 'google': return []
    case 'openrouter': {
      const c = routerCatalog(p), fields: DrawingField[] = []
      if (c?.formats?.length) fields.push(choice('output_format', '图片格式', ...c.formats))
      else if (!c?.formats && !p.model.startsWith('google/gemini-')) fields.push(format)
      if (c?.seed ?? !/^(google\/gemini-|openai\/)/.test(p.model)) fields.push(seed)
      if (c?.quality?.length) fields.push(choice('quality', '画质', ...c.quality))
      else if (!c?.quality && p.model.startsWith('openai/')) fields.push(quality)
      return fields
    }
    case 'seedream': return [watermark]
    case 'siliconflow': return [seed, integer('num_inference_steps', '采样步数', 1, 100), slider('guidance_scale', '引导强度', 0, 20, 0.1)]
    case 'qwen': return /^qwen-image/.test(p.model) ? [seed, watermark] : []
    case 'dashscope': return [seed, watermark, flag('prompt_extend', '智能改写提示词')]
    case 'bfl': return p.model === 'flux-2-flex'
      ? [seed, format, steps(50), slider('guidance', '引导强度', 1.5, 10, 0.1), flag('prompt_upsampling', '增强提示词')]
      : [seed, format, flag('disable_pup', '禁用提示词增强')]
    case 'fal': return [seed, format, integer('num_inference_steps', '采样步数', 1, p.model.endsWith('schnell') ? 12 : 50), ...(p.model.endsWith('dev') ? [slider('guidance_scale', '引导强度', 1, 20, 0.1)] : [])]
    case 'replicate': return [seed, choice('output_format', '图片格式', 'png', 'jpg'), integer('num_inference_steps', '采样步数', 1, p.model.endsWith('schnell') ? 4 : 50)]
    case 'novelai': return [seed, steps(50), slider('scale', '提示词引导强度', 0, 10, 0.1), slider('cfg_rescale', '引导修正', 0, 1, 0.01),
      choice('sampler', '采样器', 'k_euler_ancestral', 'k_euler', 'k_dpmpp_2m', 'k_dpmpp_2s_ancestral', 'k_dpmpp_sde'), choice('noise_schedule', '噪声调度', 'native', 'karras', 'exponential', 'polyexponential')]
    case 'webui': return [seed, steps(150), slider('cfg_scale', '提示词引导强度', 1, 30, 0.1), { key: 'sampler_name', kind: 'text', label: '采样器' }, { key: 'scheduler', kind: 'text', label: '调度器' }, slider('denoising_strength', '图生图重绘幅度', 0, 1, 0.01)]
  }
}

export function parameterSchema(f: DrawingField): z.ZodType<string | number | boolean> {
  if (f.kind === 'toggle') return z.boolean()
  if (f.kind === 'text') return z.string().max(4096)
  if (f.kind === 'select') return z.enum(f.choices ?? [])
  let n = f.kind === 'integer' ? z.number().int() : z.number()
  if (f.min !== undefined) n = n.min(f.min)
  if (f.max !== undefined) n = n.max(f.max)
  const step = f.step
  return step ? n.refine(v => {
    const intervals = (v - (f.min ?? 0)) / step
    return Math.abs(intervals - Math.round(intervals)) < 1e-7
  }) : n
}

export function resolveParams(p: ImagePreset, overrides: DrawingParams = {}, source: 'manual' | 'tool' | 'preset' | 'stored' = 'preset', referenceCount?: number): DrawingParams {
  const fields = drawingFields(p, referenceCount)
  // 旧目录允许的选项仍须能读入；保存修改、使用预设和出网前按当前模型重新检查。
  if (source === 'stored' && (p.service === 'google' || p.service === 'openrouter') && !p.capabilities && !p.catalog) {
    if (p.service === 'openrouter') fields.push(format, seed)
    if (p.service === 'openrouter' || p.model.startsWith('gemini-3')) {
      const k = p.service === 'openrouter' ? 'resolution' : 'imageSize'
      const current = fields.find(f => f.key === k)
      if (current) current.choices = [...new Set([...(current.choices ?? []), '1K', '2K', '4K'])]
      else fields.push(choice(k, '分辨率', '1K', '2K', '4K'))
    }
  }
  for (const k of p.toolParams ?? []) {
    if (referenceCount && p.service !== 'comfy' && p.capabilities?.followInput && k === resolutionKey(p)) continue
    const f = fields.find(item => item.key === k)
    if (!f || f.kind === 'text') throw new Error(`此预设不能向角色开放参数 ${k}。`)
  }
  const values = { ...p.params, ...overrides }
  if (p.service === 'webui' && referenceCount === 0 && values.denoising_strength !== undefined) throw new Error('重绘幅度需要一张参考图。')
  for (const [k, value] of Object.entries(values)) {
    const f = fields.find(item => item.key === k)
    if (!f) throw new Error(`当前模型或工作流不支持参数 ${k}，请先清除。`)
    if (Object.hasOwn(overrides, k) && (source === 'tool' && !p.toolParams?.includes(k) || source === 'manual' && f.manual === false)) throw new Error(`未开放「${f.label}」调整权限。`)
    if (p.service === 'compatible' && p.controls?.some(c => c.key === k)) checkExtra(k, value)
    if (!parameterSchema(f).safeParse(value).success) throw new Error(`请检查「${f.label}」的类型和取值范围。`)
  }
  if (p.service === 'comfy' && referenceCount === undefined && (source === 'preset' || source === 'stored')) {
    for (const v of p.variants ?? []) for (const [k, value] of Object.entries(v.params)) {
      const field = fields.find(f => f.key === k)
      if (!field || !parameterSchema(field).safeParse(value).success) throw new Error(`参数方案「${v.name}」中的「${field?.label ?? k}」已不适用，请修改控件或移除方案。`)
    }
  }
  if (p.service === 'openai' && values.output_compression !== undefined && values.output_format !== 'jpeg') throw new Error('设置 JPEG 压缩质量时，请将图片格式选为 jpeg。')
  if ((p.service === 'openai' || p.service === 'compatible') && values.background === 'transparent' && values.output_format === 'jpeg') throw new Error('透明背景请使用 PNG 格式。')
  return values
}

// 兼容协议只允许额外标量，不允许覆盖应用控制的请求内容、鉴权和投递方式。
const reserved = /^(?:model(?:id|name)?|prompt|negativeprompt|input|contents?|messages?|generationconfig|modalities|image.*|initimages|inputreferences|references|mask|stream.*|n|count|batch.*|(?:num|n|numberof)(?:images|outputs|samples|pictures|generations)|samples?|candidatecount|responsemodalities|numimagesperprompt|niter|size|width|height|aspectratio|quality|background|outputformat|responseformat|tools?|user|headers?|constructor|prototype)$/i
function checkExtra(k: string, value?: unknown) {
  const name = k.replaceAll('_', '')
  if (reserved.test(name) || /key|token|auth|secret|passw|cookie|credential|webhook|callback|url|script|path|file|proxy|endpoint|address|host/i.test(name) || typeof value === 'string' && /^(?:Bearer |sk-|data:|https?:\/\/)/i.test(value.trim())) throw new Error(`额外参数不允许使用 ${k} 或其值。`)
}
export function extraParameters(raw?: string): DrawingParams {
  if (!raw?.trim()) return {}
  let data: unknown
  try { data = JSON.parse(raw) } catch { throw new Error('额外参数须为 JSON 对象。') }
  const parsed = drawingParams.safeParse(data)
  if (!parsed.success) throw new Error('额外参数只接受英文标识符和字符串、数字或布尔值。')
  for (const [k, value] of Object.entries(parsed.data)) checkExtra(k, value)
  return parsed.data
}
