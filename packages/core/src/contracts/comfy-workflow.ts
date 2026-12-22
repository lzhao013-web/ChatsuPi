import { z } from 'zod'
import type { PixelLimits } from './drawing-capabilities'

const graph = z.record(z.string(), z.looseObject({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) }))
const loaderInputs = new Map<string, readonly string[]>([
  ['CheckpointLoaderSimple', ['ckpt_name']], ['CheckpointLoader', ['ckpt_name']], ['ImageOnlyCheckpointLoader', ['ckpt_name']],
  ['UNETLoader', ['unet_name']], ['CLIPLoader', ['clip_name']], ['DualCLIPLoader', ['clip_name1', 'clip_name2']],
  ['TripleCLIPLoader', ['clip_name1', 'clip_name2', 'clip_name3']], ['QuadrupleCLIPLoader', ['clip_name1', 'clip_name2', 'clip_name3', 'clip_name4']],
  ['VAELoader', ['vae_name']], ['LoraLoader', ['lora_name']], ['LoraLoaderModelOnly', ['lora_name']],
  ['ControlNetLoader', ['control_net_name']],
])

/** 只把内置加载节点中的文件名作为选模位置。连线和其他节点输入保持原样。 */
export function comfyModelSlots(workflow: string) {
  let raw: unknown
  try { raw = JSON.parse(workflow) } catch { return [] }
  const parsed = graph.safeParse(raw)
  if (!parsed.success) return []
  return Object.entries(parsed.data).flatMap(([nodeId, node]) => (loaderInputs.get(node.class_type) ?? []).flatMap(field => {
    const current = node.inputs[field]
    return typeof current === 'string' ? [{ nodeId, nodeClass: node.class_type, field, current }] : []
  }))
}

export const comfyBinding = z.strictObject({ nodeId: z.string().min(1), field: z.string().min(1), role: z.enum(['prompt', 'negative', 'width', 'height', 'seed', 'ref1', 'ref2', 'ref3', 'ref4', 'ref5', 'ref6', 'ref7', 'ref8']) })
export type ComfyBinding = z.infer<typeof comfyBinding>
export interface ComfyInput { nodeId: string; nodeClass: string; field: string; value: string | number | boolean; placeholder: boolean }
export interface ComfyHint { min?: number; max?: number; step?: number; choices?: string[]; integer?: boolean }
export interface ComfyReport { issues: string[]; hints: Record<string, ComfyHint> }
export const inputKey = (i: Pick<ComfyInput, 'nodeId' | 'field'>) => JSON.stringify([i.nodeId, i.field])
function parseGraph(workflow: string) {
  let raw: unknown
  try { raw = JSON.parse(workflow) } catch { throw new Error('工作流不是有效的 JSON。') }
  const parsed = graph.safeParse(raw)
  if (!parsed.success || !Object.keys(parsed.data).length) throw new Error('请从 ComfyUI 导出 API 格式的工作流，不是画布文件。')
  return parsed.data
}
function placeholder(value: unknown) {
  return typeof value === 'string' && /^%(?:prompt|negative|seed|width\??|height\??|ref\d+|image\d+\?)%$/.test(value)
}
export function comfyInputs(workflow: string) {
  const wf = parseGraph(workflow), inputs: ComfyInput[] = [], outputs: string[] = []
  for (const [nodeId, node] of Object.entries(wf)) {
    if (node.class_type === 'SaveImage') outputs.push(nodeId)
    for (const [field, value] of Object.entries(node.inputs)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') inputs.push({ nodeId, nodeClass: node.class_type, field, value, placeholder: placeholder(value) })
    }
  }
  return { wf, inputs, outputs }
}

// 只建议无歧义的直接连接或唯一输入。用户确认前不改原始图。
export function suggestComfyBindings(workflow: string) {
  const { wf, inputs, outputs } = comfyInputs(workflow)
  const bindings: ComfyBinding[] = []
  const available = inputs.filter(i => !i.placeholder)
  const bind = (role: ComfyBinding['role'], candidates: ComfyInput[]) => {
    if (candidates.length !== 1 || inputs.some(i => i.value === `%${role}%`)) return
    const { nodeId, field } = candidates[0]
    bindings.push({ nodeId, field, role })
  }
  const texts = available.filter(i => typeof i.value === 'string' && /^(?:text|prompt)$/.test(i.field))
  const related = (name: string) => texts.filter(i => Object.values(wf).some(n => {
    const link = n.inputs[name]
    return Array.isArray(link) && link[0] === i.nodeId
  }))
  const positive = related('positive'), negative = related('negative')
  bind('prompt', (positive.length ? positive : texts).filter(i => !negative.includes(i)))
  bind('negative', negative.filter(i => !positive.includes(i)))
  bind('seed', available.filter(i => typeof i.value === 'number' && ['noise_seed', 'seed'].includes(i.field)))
  const dimensions = available.filter(i => i.field === 'width' && typeof i.value === 'number' && typeof wf[i.nodeId].inputs.height === 'number')
  if (dimensions.length === 1 && !inputs.some(i => i.placeholder && /width|height/.test(String(i.value)))) {
    bind('width', dimensions); bind('height', available.filter(i => i.nodeId === dimensions[0].nodeId && i.field === 'height'))
  }
  const files = available.filter(i => i.nodeClass === 'LoadImage' && i.field === 'image' && typeof i.value === 'string')
  if (!inputs.some(i => referenceSlot(i.value)) && files.length <= 8) files.forEach((f, i) => bind(comfyBinding.shape.role.parse(`ref${i+1}`), [f]))
  return { bindings, outputNode: outputs.length === 1 ? outputs[0] : '' }
}

export interface DrawingLimits {
  minRefs: number; maxRefs: number; ratio: boolean; flexibleSize?: boolean; negative: boolean; ratios?: readonly string[]
  pixels?: PixelLimits; fixed?: string[]; sizes?: Record<string, readonly [number, number]>; defaultSize?: readonly [number, number]
  tiers?: string[]; resolutions?: string[]; editHint?: string; outputTable?: 'flash' | 'banana'
}
export function referenceSlot(value: unknown) {
  if (typeof value !== 'string') return null
  const match = /^%(ref|image)(\d+)(\?)?%$/.exec(value)
  if (!match) return null
  const optional = match[1] === 'image'
  const number = Number(match[2])
  if (optional !== !!match[3] || number < 1 || number > 8) throw new Error('参考图占位符须为 %ref1% 或 %image1?% 格式，编号范围为 1–8。')
  return { index: number - 1, optional }
}
export function inspectWorkflow(workflow: string, outputNode: string, bindings: ComfyBinding[] = []) {
  const wf = parseGraph(workflow)
  const originalDimensions = new Map<ComfyBinding, number>()
  for (const b of bindings) {
    const inputs = wf[b.nodeId]?.inputs, value = inputs?.[b.field]
    if (!inputs || !Object.hasOwn(inputs, b.field) || Array.isArray(value)) throw new Error(`节点 ${b.nodeId} 的 ${b.field} 不存在或已经是连线。`)
    if (placeholder(value)) throw new Error(`节点 ${b.nodeId} 的 ${b.field} 已绑定。`)
    const dimension = b.role === 'width' || b.role === 'height'
    if (typeof value !== (dimension || b.role === 'seed' ? 'number' : 'string')) throw new Error(`节点 ${b.nodeId} 的 ${b.field} 输入类型不符。`)
    if (dimension) originalDimensions.set(b, Number(value))
    inputs[b.field] = `%${b.role}${dimension ? '?' : ''}%`
  }
  if (wf[outputNode]?.class_type !== 'SaveImage') throw new Error('请指定工作流中的 SaveImage 输出节点 ID')
  let minRefs = 0, prompt = false, negative = false
  const dimensions = new Set<string>()
  const refs = new Set<number>()
  for (const node of Object.values(wf)) for (const value of Object.values(node.inputs)) {
    const slot = referenceSlot(value)
    if (slot) { refs.add(slot.index); if (!slot.optional) minRefs = Math.max(minRefs, slot.index + 1) }
    prompt ||= value === '%prompt%'; negative ||= value === '%negative%'
    if (typeof value === 'string' && /^%(width|height)\??%$/.test(value)) dimensions.add(value)
  }
  if (!prompt) throw new Error('工作流缺少 %prompt% 输入')
  const flexibleSize = dimensions.has('%width?%') || dimensions.has('%height?%')
  if (flexibleSize) {
    if (dimensions.size !== 2 || !dimensions.has('%width?%') || !dimensions.has('%height?%')) throw new Error('可变尺寸需成对使用 %width?% 和 %height?%，不能与固定画幅占位符混用。')
  } else if (dimensions.size === 1) throw new Error('工作流需同时包含 %width% 和 %height% 输入')
  if ([...refs].some(i => i >= refs.size)) throw new Error('参考图占位符必须从 1 开始连续编号')
  return { wf, originalDimensions, limits: { minRefs, maxRefs: refs.size, ratio: dimensions.size > 0, flexibleSize, negative } satisfies DrawingLimits }
}
export function referenceRange({ minRefs, maxRefs }: DrawingLimits) {
  return minRefs === maxRefs ? `${minRefs} 张` : `${minRefs}–${maxRefs} 张`
}
export function checkDrawingInputs(limits: DrawingLimits, count: number, ratio: string | undefined, negative: string, size?: { width: number; height: number }) {
  if (size && !limits.flexibleSize && !limits.pixels && !limits.fixed) throw new Error('此预设不接受自定义宽高。')
  if (size && ratio) throw new Error('不能同时指定宽高和画幅比例。')
  if (count < limits.minRefs || count > limits.maxRefs) throw new Error(`参考图数量不符：此预设接受 ${referenceRange(limits)}，本次选择了 ${count} 张。`)
  if (ratio && !limits.ratio) throw new Error('此预设不接受画幅设置，请取消画幅覆盖。')
  if (ratio && limits.ratios && !limits.ratios.includes(ratio)) throw new Error(`该模型不接受 ${ratio} 画幅，请重新选择。`)
  if (negative && !limits.negative) throw new Error('此预设不支持独立负面提示词，ComfyUI 工作流需要 %negative% 输入。')
}
