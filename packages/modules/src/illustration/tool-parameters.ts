import { z } from 'zod'
import { aspectRatio, expectedOutput, parameterSchema, pixelSize, requestSize, resolutionKey, isToolDrawingField, type DrawingField, type DrawingLimits, type ImagePreset } from '@chatsupi/core/illustration'

const steps = '控制去噪迭代次数。步数越多通常越慢。'
const guidance = '数值越高，画面通常越贴近提示词，过高可能失真。'
const effects: Record<string, string> = {
  seed: '固定随机起点，方便在其他参数相同时对比画面。',
  steps, num_inference_steps: steps,
  scale: guidance, cfg_scale: guidance, guidance_scale: guidance, guidance,
  cfg_rescale: '缓解高引导强度造成的过曝，0 表示不修正。',
  sampler: '选择逐步去噪的算法。',
  noise_schedule: '控制噪声随采样步数变化的方式。',
  sampler_name: '指定去噪算法，填写本机 WebUI 已安装的采样器名称，不确定时省略。',
  scheduler: '控制各步噪声水平，填写本机 WebUI 支持的调度器名称，不确定时省略。',
  denoising_strength: '仅在提供一张参考图时使用。越低越保留原图，越高改动越大。',
  quality: '控制生成细节，不改变画幅。高画质可能增加耗时和费用。',
  output_format: '指定图片编码。PNG 无损，JPEG 通常文件更小。',
  output_compression: '仅在 output_format=jpeg 时可用。数值越高，保留的细节通常越多。',
  background: '透明背景选 transparent，搭配 output_format=png，不能搭配 jpeg。',
  watermark: '是否在成图上添加可见水印。',
  prompt_extend: '是否让绘图服务改写、扩充提示词。',
  prompt_upsampling: '是否让绘图服务补充提示词细节。',
  disable_pup: '设为 true 时关闭绘图服务的提示词增强。',
  modalities: 'image 仅请求图片，image,text 同时请求文字。工具只保存图片。',
}

function resolutionGuide(limits: DrawingLimits) {
  let text = '可与 ratio 搭配。'
  if (limits.pixels) text += '不能与精确宽高同传。'
  if (limits.outputTable) {
    for (const level of limits.resolutions ?? []) {
      const invalid = limits.ratios?.filter(ratio => {
        const size = expectedOutput(limits, ratio, level)
        return size && !requestSize.safeParse(size).success
      })
      if (invalid?.length) text += `${invalid.join('、')} 不可选 ${level}，原图会超限。`
    }
  }
  return text
}

function fieldEffect(p: ImagePreset, limits: DrawingLimits, { key, custom }: DrawingField) {
  if (!custom) return key === resolutionKey(p) ? resolutionGuide(limits) : effects[key]
  if (custom === 'request') return '自定义请求参数。'
  const { nodeClass, field } = custom
  if (nodeClass === 'KSampler' || nodeClass === 'KSamplerAdvanced') {
    if (field === 'steps') return steps
    if (field === 'cfg') return guidance
    if (field === 'sampler_name') return effects.sampler
    if (field === 'scheduler') return effects.noise_schedule
    if (field === 'denoise') return '控制重绘幅度，数值越小越保留输入特征。'
  }
  if (nodeClass === 'LoraLoader' || nodeClass === 'LoraLoaderModelOnly') {
    if (field === 'strength_model') return '控制 LoRA 对生成模型的影响，0 表示不施加影响。'
    if (field === 'strength_clip') return '控制 LoRA 对文本编码器的影响，0 表示不施加影响。'
  }
  return '工作流自定义控件。'
}

function fieldGuide(p: ImagePreset, limits: DrawingLimits, f: DrawingField) {
  let text = `${f.label}。${fieldEffect(p, limits, f)}`
  if (f.step) text += `从 ${f.min ?? 0} 起按步长 ${f.step} 取值。`
  const value = p.params?.[f.key]
  if (!f.custom && f.kind !== 'text' && value !== undefined) text += `当前默认值：${value}。`
  return text
}

export function toolOptions(p: ImagePreset, limits: DrawingLimits, fields: DrawingField[]) {
  const options = fields.filter(f => isToolDrawingField(f) && !(p.service === 'webui' && f.key === 'denoising_strength' && !limits.maxRefs))
  if (!options.length) return {}
  const shape = Object.fromEntries(options.map(f => [f.key, parameterSchema(f).describe(fieldGuide(p, limits, f)).optional()]))
  return { params: z.strictObject(shape).describe('只填写本次需要改变的绘图参数。省略的项沿用实体、预设或服务默认值。').optional() }
}

export const flexibleFields = {
  ratio: aspectRatio.describe('宽高比，如 16:9 或 9:16。按约 2048 × 2048 的像素总量计算，两边对齐到 32。不能与 width、height 同传。').optional(),
  width: pixelSize.shape.width.describe('指定宽度（像素），与 height 同传，两边均为 32 的倍数，总计不超过 3200 万像素。').optional(),
  height: pixelSize.shape.height.describe('指定高度（像素），与 width 同传。').optional(),
}

export function toolFrame(p: ImagePreset, limits: DrawingLimits) {
  if (limits.flexibleSize) return flexibleFields
  const ratio = limits.ratio && limits.ratios?.length ? z.enum(limits.ratios).describe('画幅宽高比。不能同时指定精确宽高或独立档位。') : undefined
  const rule = limits.pixels
  const edge = rule && z.int().min(rule.minSide).max(rule.maxSide).multipleOf(rule.step)
  return {
    ...(ratio && { ratio: p.service === 'comfy' && !p.ratio ? ratio : ratio.optional() }),
    ...(edge && rule && {
      width: edge.describe(`宽度（像素），与 height 同传。${rule.step > 1 ? `两边必须是 ${rule.step} 的倍数。` : ''}总像素 ${rule.minPixels}–${rule.maxPixels}${rule.maxAspect ? `，长短边比不超过 ${rule.maxAspect}:1` : ''}。不能与比例或分辨率档位同传。`).optional(),
      height: edge.describe('高度（像素），与 width 同传，遵循相同的边长和步长限制。').optional(),
    }),
    ...(limits.fixed && { dimensions: z.enum(limits.fixed).describe('从固定列表中选择一组宽x高（像素）。').optional() }),
    ...(limits.tiers?.length && { tier: z.enum(limits.tiers).describe('独立分辨率档位，不能与宽高或比例同时指定。').optional() }),
  }
}

export function frameGuide(p: ImagePreset, limits: DrawingLimits) {
  if (p.service !== 'comfy' && p.capabilities?.followInput && limits.maxRefs) return '传参考图时请省略尺寸、比例和分辨率。'
  const fallback = p.size ? `${p.size.width} × ${p.size.height}` : p.ratio || p.tier
  if (limits.flexibleSize) return `指定比例时传 ratio，指定像素时传 width 和 height。未指定时省略三项，${fallback ? `沿用 ${fallback}` : '由工作流自动决定尺寸'}。`
  if (fallback) return `未指定画幅时沿用 ${fallback}。`
  return limits.maxRefs && limits.editHint ? `使用参考图时，${limits.editHint}` : ''
}
