import { z } from 'zod'
import type { ImagePreset } from './illustration'
import type { DrawingLimits } from './comfy-workflow'
import { maxDrawingPixels, maxDrawingSide, resolvePixels } from './drawing-size'

export const seedreamSnapshot = /^doubao-seedream-(?:5-5|5-0-(?:pro|flash)|4-0)-\d{6}$/
export const standardRatios = ['1:1', '3:2', '2:3'] as const
export const commonRatios = [...standardRatios, '16:9', '9:16', '4:3', '3:4', '4:5', '5:4', '21:9']
const longRatios = [...commonRatios, '1:4', '4:1', '1:8', '8:1']
const levels = ['1K', '2K', '4K']
export const imageRatio = z.string().regex(/^[1-9]\d{0,4}(?:\.\d{1,3})?:[1-9]\d{0,4}(?:\.\d{1,3})?$/, '请填写宽高比，例如 16:9。')
export const resolution = z.string().regex(/^[1-9]\d{0,3}(?:\.\d{1,2})?K?$/, '请填写分辨率档位，例如 2K。')
const edge = z.int().min(1).max(maxDrawingSide)
const area = z.int().min(1).max(maxDrawingPixels)
export const requestSize = z.strictObject({ width: edge, height: edge }).refine(s => s.width * s.height <= maxDrawingPixels, '总计不能超过 3200 万像素。')
export const frameFields = { ratio: imageRatio.optional(), size: requestSize.optional(), tier: resolution.optional() }
export type Pixels = z.infer<typeof requestSize>
export interface DrawingFrame { ratio?: string; size?: Pixels; tier?: string }
export interface PixelLimits { minSide: number; maxSide: number; minPixels: number; maxPixels: number; step: number; maxAspect?: number }
export const modelCatalog = z.strictObject({
  model: z.string().min(1).max(200), ratios: z.array(imageRatio).max(64).optional(), resolutions: z.array(resolution).max(32).optional(),
  minRefs: z.int().min(0).max(8).optional(), maxRefs: z.int().min(0).max(8).optional(), pixels: z.boolean().optional(),
  quality: z.array(z.enum(['auto','low','medium','high','xhigh','max'])).max(6).optional(),
  formats: z.array(z.enum(['png','jpeg'])).max(2).optional(), seed: z.boolean().optional(),
})
export type ModelCatalog = z.infer<typeof modelCatalog>
export const capabilityOverrides = z.strictObject({
  mode: z.enum(['none', 'fixed', 'ratios', 'pixels']).optional(), ratios: z.string().max(1024).optional(),
  resolutions: z.string().max(256).optional(), sizes: z.string().max(1024).optional(),
  minSide: edge.optional(), maxSide: edge.optional(), step: edge.optional(), minPixels: area.optional(), maxPixels: area.optional(), maxAspect: z.number().min(1).max(maxDrawingSide).optional(),
  maxRefs: z.int().min(0).max(8).optional(), negative: z.boolean().optional(), followInput: z.boolean().optional(),
})
export type CapabilityOverrides = z.infer<typeof capabilityOverrides>
type Provider = Exclude<ImagePreset, { service: 'comfy' }>
type Pair = readonly [number, number]
export const imageSizes: Record<string, Pair> = { '1:1': [1024, 1024], '3:2': [1536, 1024], '2:3': [1024, 1536], '16:9': [1536, 864], '9:16': [864, 1536], '4:3': [1280, 960], '3:4': [960, 1280], '4:5': [1024, 1280], '5:4': [1280, 1024], '21:9': [1792, 768] }
const small: Record<string, Pair> = { ...imageSizes, '3:2': [1152, 768], '2:3': [768, 1152], '16:9': [1024, 576], '9:16': [576, 1024] }
const seedream = { '1:1': [2048, 2048], '3:2': [2496, 1664], '2:3': [1664, 2496], '16:9': [2560, 1440], '9:16': [1440, 2560], '4:3': [2304, 1728], '3:4': [1728, 2304], '4:5': [1792, 2240], '5:4': [2240, 1792], '21:9': [3024, 1296] } as const
const siliconQwen = { '1:1': [1328, 1328], '16:9': [1664, 928], '9:16': [928, 1664], '4:3': [1472, 1140], '3:4': [1140, 1472], '3:2': [1584, 1056], '2:3': [1056, 1584] } as const
const free: PixelLimits = { minSide: 1, maxSide: maxDrawingSide, minPixels: 1, maxPixels: maxDrawingPixels, step: 1 }
const openAI = { ...free, step: 16, maxSide: 3840, minPixels: 655360, maxPixels: 8294400, maxAspect: 3 }
export const sizeTemplates: Record<string, { label: string; values: CapabilityOverrides }> = {
  standard: { label: '标准三种尺寸', values: { mode: 'fixed', sizes: '1024x1024 1536x1024 1024x1536' } },
  openai: { label: 'GPT Image 自定义像素', values: { mode: 'pixels', ...openAI } },
  pixels: { label: '自由宽高', values: { mode: 'pixels' } },
  ratios: { label: '常用比例', values: { mode: 'ratios', ratios: commonRatios.join(' ') } },
  gemini: { label: '比例和分辨率', values: { mode: 'ratios', ratios: longRatios.join(' '), resolutions: '512 1K 2K 4K' } },
  none: { label: '由服务决定', values: { mode: 'none' } },
}
export function protocolSizes(p: Provider) {
  const ratios = p.service === 'google' || p.service === 'openrouter' || p.service === 'replicate' || p.service === 'compatible' && (p.protocol === 'gemini' || p.protocol === 'chat')
  const fixedOpenAI = p.service === 'openai' && /^(gpt-image-1(?:\.|-|$)|chatgpt-image-)/.test(p.model)
  return { ratios, pixels: (!ratios || p.service === 'openrouter') && !fixedOpenAI, resolution: ratios || p.service === 'seedream' || p.service === 'compatible' }
}
// generateContent 的档位不是长边长度。下表来自 Google 图像生成指南，不用比例推算原图尺寸。
const flashSizes: Record<string, string[]> = {
  '1:1': ['512x512','1024x1024','2048x2048','4096x4096'], '1:4': ['256x1024','512x2048','1024x4096','2048x8192'],
  '1:8': ['192x1536','384x3072','768x6144','1536x12288'], '2:3': ['424x632','848x1264','1696x2528','3392x5056'],
  '3:4': ['448x600','896x1200','1792x2400','3584x4800'], '4:5': ['464x576','928x1152','1856x2304','3712x4608'],
  '9:16': ['384x688','768x1376','1536x2752','3072x5504'], '21:9': ['792x168','1584x672','3168x1344','6336x2688'],
}
const bananaSizes: Record<string, string[]> = {
  '1:1': ['1024x1024','2048x2048','4096x4096'], '1:4': ['512x2048','1024x4096','2048x8192'],
  '1:8': ['352x2816','704x5632','1408x11264'], '2:3': ['832x1248','1664x2496','3328x4992'],
  '3:4': ['864x1152','1752x2336','3504x4672'], '4:5': ['895x1120','1817x2272','3634x4544'],
  '9:16': ['756x1344','1530x2720','3060x5440'], '21:9': ['1493x640','3061x1312','6122x2624'],
}
export function expectedOutput(limits: DrawingLimits, ratio?: string, level?: unknown): Pixels | undefined {
  if (!limits.outputTable || !ratio) return
  const index = ['512', ...levels].indexOf(String(level ?? '1K'))
  const reversed = ratio.split(':').reverse().join(':')
  const table = limits.outputTable === 'banana' ? bananaSizes : flashSizes
  const entry = (table[ratio] ?? table[reversed])?.[limits.outputTable === 'banana' ? index - 1 : index]
  if (!entry) return
  const { width, height } = parseDimensions(entry)
  return table[ratio] ? { width, height } : { width: height, height: width }
}
export function checkResolution(limits: DrawingLimits, frame: DrawingFrame, level?: unknown) {
  if (frame.size && level !== undefined) throw new Error('精确宽高不能与分辨率档位同时使用，请先清除分辨率设置。')
  const expected = expectedOutput(limits, frame.ratio, level)
  if (expected && !requestSize.safeParse(expected).success) throw new Error(`该组合预计输出 ${expected.width} × ${expected.height}，超过单边 ${maxDrawingSide} 像素上限，请调整画幅或分辨率。`)
  return expected
}
function gemini(model: string): Partial<DrawingLimits> | undefined {
  const id = model.replace(/-preview$/, '')
  if (id === 'gemini-2.5-flash-image') return { ratios: commonRatios, resolutions: [], maxRefs: 3 }
  if (id === 'gemini-3-pro-image') return { ratios: commonRatios, resolutions: levels, outputTable: 'flash' }
  if (id === 'gemini-3.1-flash-image') return { ratios: longRatios, resolutions: ['512', ...levels], outputTable: 'flash' }
  if (id === 'gemini-3.1-flash-lite-image') return { ratios: longRatios, resolutions: ['1K'] }
  if (id === 'gemini-nano-banana-2.1' || id === 'gemini-nano-banana-3') return { ratios: longRatios, resolutions: levels, outputTable: id === 'gemini-nano-banana-3' ? 'banana' : 'flash' }
}
export function routerCatalog(p: Provider) {
  return p.service === 'openrouter' && p.catalog?.model === p.model ? p.catalog : undefined
}
function builtIn(p: Provider): DrawingLimits {
  const { model, service } = p
  const basic = { minRefs: 0, maxRefs: 8, ratio: true, negative: false, ratios: standardRatios }
  const wide = { ...basic, ratios: commonRatios }
  const pixels = { ...wide, sizes: imageSizes, pixels: free }
  switch (service) {
    case 'openai': return /^gpt-image-(?:2|2\.[56]-(?:sunburst|flare))(?:-\d{4}-\d\d-\d\d)?$/.test(model) ? { ...pixels, pixels: openAI } : { ...basic, sizes: imageSizes }
    case 'google': return { ...basic, ...(gemini(model) ?? { ratios: model.startsWith('gemini-') ? commonRatios : standardRatios }) }
    case 'compatible': return { ...(protocolSizes(p).ratios ? { ...wide, resolutions: levels } : { ...basic, sizes: imageSizes }), maxRefs: p.edits ? 8 : 0 }
    case 'qwen': case 'dashscope': {
      const v2 = /^qwen-image-2\.0(?:-|$)/.test(model), v3 = /^qwen-image-3\.0(?:-|$)/.test(model), v21 = /^qwen-image-2\.1(?:-|$)/.test(model)
      if (!v2 && !v3 && !v21) return { ...basic, sizes: imageSizes, negative: true }
      return { ...pixels, negative: !v21, maxRefs: v21 ? 8 : 3, pixels: { ...free, minPixels: 512 ** 2, maxPixels: 2048 ** 2, maxAspect: v2 ? undefined : 8 },
        editHint: v2 ? '不指定尺寸时，按最后一张参考图的比例生成约 100 万像素。' : undefined }
    }
    case 'seedream': {
      const old = model.startsWith('doubao-seedream-4-0-')
      return { ...pixels, sizes: seedream, tiers: old ? levels : ['1K','1.5K','2K'], pixels: { ...free, minPixels: 921600, maxPixels: old ? 16777216 : model.startsWith('doubao-seedream-5-5-') ? 8294400 : 4624220, maxAspect: 16 } }
    }
    case 'siliconflow': {
      const edit = model.includes('-Edit'), qwen = model === 'Qwen/Qwen-Image'
      return { ...basic, minRefs: edit ? 1 : 0, maxRefs: edit ? (model.endsWith('-2509') ? 3 : 1) : Number(model === 'Kwai-Kolors/Kolors'), negative: true,
        ratio: !edit, ratios: edit ? [] : qwen ? Object.keys(siliconQwen) : standardRatios, sizes: qwen ? siliconQwen : small, pixels: edit ? undefined : free, defaultSize: edit ? undefined : qwen ? siliconQwen['1:1'] : small['1:1'] }
    }
    case 'openrouter': {
      const c = routerCatalog(p), google = model.startsWith('google/') ? gemini(model.slice(7)) : undefined
      const gpt = /^openai\/gpt-image-2(?:\.|$)/.test(model)
      return { ...wide, outputTable: google?.outputTable, ratios: c?.ratios ?? google?.ratios ?? (gpt ? [...commonRatios, '2:1','1:2','3:1','1:3'] : commonRatios),
        resolutions: c?.resolutions?.filter(v => !google?.outputTable || v !== '8K') ?? google?.resolutions ?? (gpt ? [] : levels), minRefs: c?.minRefs ?? 0, maxRefs: c?.maxRefs ?? google?.maxRefs ?? 8, pixels: c?.pixels ? free : undefined }
    }
    case 'replicate': return { ...wide, ratios: [...commonRatios, '9:21'], resolutions: ['0.25','1'], maxRefs: 0 }
    case 'fal': return { ...pixels, maxRefs: 0, defaultSize: [1024, 1024] }
    case 'bfl': return { ...pixels, pixels: { ...free, minSide: 64, step: 16, maxPixels: 4194304 } }
    case 'novelai': return { ...pixels, sizes: small, pixels: { ...free, step: 64, minSide: 64 }, maxRefs: 0, negative: true, defaultSize: [1024, 1024] }
    case 'webui': return { ...pixels, maxRefs: 1, negative: true, pixels: { ...free, minSide: 8, step: 8 } }
  }
}
function list(raw: string, pattern: z.ZodString, hint: string) {
  const values = [...new Set(raw.trim().split(/[\s,，]+/).filter(Boolean))]
  if (values.length > 64 || values.some(v => !pattern.safeParse(v).success)) throw new Error(hint)
  return values
}
export function providerLimits(p: Provider, references = 0): DrawingLimits {
  const base = builtIn(p), c = p.capabilities ?? {}, protocol = protocolSizes(p)
  const result: DrawingLimits = { ...base }
  if (base.minRefs > base.maxRefs) throw new Error('模型目录中的参考图数量范围无效，请重新选择模型。')
  if (c.negative && !base.negative) throw new Error('该接口不支持独立负面提示词。')
  if (c.maxRefs !== undefined && (c.maxRefs < base.minRefs || c.maxRefs > base.maxRefs)) throw new Error(`参考图上限应在 ${base.minRefs}–${base.maxRefs} 之间。`)
  result.negative = c.negative ?? base.negative
  result.maxRefs = c.maxRefs ?? base.maxRefs
  if ((c.followInput || c.mode === 'none') && base.defaultSize) throw new Error('该接口需要明确的图片尺寸。')
  if (c.mode === 'none' || c.followInput && references > 0) {
    return { ...result, ratio: false, ratios: [], resolutions: [], pixels: undefined, tiers: undefined, sizes: undefined, fixed: undefined }
  }
  if (c.mode === 'pixels' || c.mode === 'fixed') {
    if (!protocol.pixels || !base.ratio && !base.pixels) throw new Error('此接口不接受宽高。')
    if (c.mode === 'fixed') {
      const fixed = list(c.sizes ?? '', z.string().regex(/^[1-9]\d{0,3}x[1-9]\d{0,3}$/), '尺寸格式为 宽x高，例如 1024x1024。')
      if (!fixed.length) throw new Error('请至少填写一个固定尺寸。')
      for (const s of fixed) checkPixels(base.pixels ?? free, parseDimensions(s))
      return { ...result, fixed, ratios: [], ratio: false, pixels: undefined, tiers: undefined, resolutions: [] }
    }
    const hard = base.pixels ?? free
    const limits = { ...hard }
    for (const key of ['step','minSide','maxSide','minPixels','maxPixels','maxAspect'] as const) if (c[key] !== undefined) limits[key] = c[key]
    if (limits.minPixels > limits.maxPixels || limits.minSide > limits.maxSide || limits.step > limits.maxSide) throw new Error('请检查宽高、步长和总像素范围。')
    if (limits.minPixels < hard.minPixels || limits.maxPixels > hard.maxPixels || limits.minSide < hard.minSide || limits.maxSide > hard.maxSide || limits.step % hard.step || hard.maxAspect && limits.maxAspect && limits.maxAspect > hard.maxAspect) throw new Error('自定义尺寸不能放宽模型的边长、比例、步长或总像素限制。')
    if (limits.maxSide ** 2 < limits.minPixels || Math.max(limits.minSide, limits.step) ** 2 > limits.maxPixels) throw new Error('设定的边长范围与总像素限制冲突。')
    result.pixels = limits
    if (!protocol.ratios) { result.sizes = base.sizes ?? imageSizes; result.ratios = commonRatios }
  }
  if (c.mode === 'ratios' && !protocol.ratios) throw new Error('此接口不能直接发送比例。')
  if (c.mode === 'ratios') result.pixels = undefined
  if (c.ratios !== undefined) {
    if (!protocol.ratios) throw new Error('此接口不能直接发送比例。')
    result.ratios = list(c.ratios, imageRatio, '画幅比例格式为 16:9，多个比例用空格分隔。')
  }
  if (c.resolutions !== undefined) {
    if (!protocol.resolution) throw new Error('此接口不支持分辨率档位。')
    const choices = list(c.resolutions, p.service === 'replicate' ? z.string().regex(/^(?:1|0\.25)$/) : resolution, '请检查分辨率档位。')
    if (base.outputTable && choices.includes('8K')) throw new Error('8K 原图超过应用的 3200 万像素上限。')
    if (protocol.ratios) result.resolutions = choices
    else result.tiers = choices
  }
  if (result.pixels && result.sizes) {
    result.ratios = result.ratios?.filter(r => {
      const pair = result.sizes?.[r]
      if (!pair || !result.pixels) return false
      try { checkPixels(result.pixels, { width: pair[0], height: pair[1] }); return true } catch { return false }
    })
  }
  result.ratio = !!result.ratios?.length
  return result
}
// 已有预设的普通比例权限保持不变。新增尺寸由用户另行开放。
export function legacyToolRatios(p: ImagePreset): readonly string[] {
  const wide = p.service === 'webui' || p.service === 'dashscope' || p.service === 'openrouter' || p.service === 'replicate' || p.service === 'fal' || p.service === 'bfl'
    || p.service === 'google' && p.model.startsWith('gemini-') || p.service === 'compatible' && (p.protocol === 'chat' || p.protocol === 'gemini')
  return wide ? commonRatios : standardRatios
}
export function hasExtendedSizes(p: ImagePreset, limits: DrawingLimits) {
  const legacy = legacyToolRatios(p)
  return !!(limits.fixed || limits.pixels || limits.tiers?.length || limits.ratios?.some(r => !legacy.includes(r)))
}
export function parseDimensions(value: string): Pixels {
  const [width, height] = value.split('x').map(Number)
  return { width, height }
}
export function checkPixels(rule: PixelLimits, size: Pixels) {
  const { width: w, height: h } = size, { minSide, maxSide, step, minPixels, maxPixels, maxAspect } = rule
  if (![w, h].every(v => Number.isInteger(v) && v >= minSide && v <= maxSide && v % step === 0)) throw new Error(`宽高须为 ${minSide}–${maxSide} 像素${step > 1 ? `，且为 ${step} 的倍数` : '的整数'}。`)
  if (w * h < minPixels || w * h > maxPixels) throw new Error(`总像素须在 ${minPixels}–${maxPixels} 之间。`)
  if (maxAspect && Math.max(w, h) > Math.min(w, h) * maxAspect) throw new Error(`长短边之比不能超过 ${maxAspect}:1。`)
}
export function hasFrame(f: DrawingFrame) { return !!(f.ratio || f.size || f.tier) }
export function frameOf(f: DrawingFrame): DrawingFrame { return { ratio: f.ratio || undefined, size: f.size, tier: f.tier } }
export function resolveFrame(limits: DrawingLimits, fallback: DrawingFrame, override: DrawingFrame = {}): DrawingFrame {
  const { size, tier, ratio } = frameOf(hasFrame(override) ? override : fallback)
  if ([size, tier, ratio].filter(Boolean).length > 1) throw new Error('不能同时指定比例、精确宽高或独立分辨率档位。')
  if (limits.flexibleSize) {
    if (tier) throw new Error('工作流不接受分辨率档位。')
    const pixels = resolvePixels({ ...size, ratio })
    return pixels ? { size: pixels } : {}
  }
  if (size) {
    if (limits.fixed) {
      if (!limits.fixed.includes(`${size.width}x${size.height}`)) throw new Error('请从固定尺寸列表中选择宽高。')
    } else if (limits.pixels) checkPixels(limits.pixels, size)
    else throw new Error('此预设不接受自定义宽高。')
    return { size }
  }
  if (tier) {
    if (!limits.tiers?.includes(tier)) throw new Error(`该模型不接受 ${tier} 分辨率档位。`)
    return { tier }
  }
  if (ratio && (!limits.ratio || !limits.ratios?.includes(ratio))) throw new Error(`该模型不接受 ${ratio} 画幅，请重新选择。`)
  return ratio ? { ratio } : {}
}
export function framePixels(limits: DrawingLimits, frame: DrawingFrame): Pair | undefined {
  return frame.size ? [frame.size.width, frame.size.height] : frame.ratio ? limits.sizes?.[frame.ratio] : frame.tier ? undefined : limits.defaultSize
}
