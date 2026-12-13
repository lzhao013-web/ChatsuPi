import { z } from 'zod'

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

export interface DrawingLimits { minRefs: number; maxRefs: number; ratio: boolean; flexibleSize?: boolean; negative: boolean }
export function referenceSlot(value: unknown) {
  if (typeof value !== 'string') return null
  const match = /^%(ref|image)(\d+)(\?)?%$/.exec(value)
  if (!match) return null
  const optional = match[1] === 'image'
  const number = Number(match[2])
  if (optional !== !!match[3] || number < 1 || number > 8) throw new Error('参考图占位符须为 %ref1% 或 %image1?% 格式，编号范围为 1–8。')
  return { index: number - 1, optional }
}
export function inspectWorkflow(workflow: string, outputNode: string) {
  const wf = graph.parse(JSON.parse(workflow))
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
  return { wf, limits: { minRefs, maxRefs: refs.size, ratio: dimensions.size > 0, flexibleSize, negative } satisfies DrawingLimits }
}
export function referenceRange({ minRefs, maxRefs }: DrawingLimits) {
  return minRefs === maxRefs ? `${minRefs} 张` : `${minRefs}–${maxRefs} 张`
}
export function checkDrawingInputs(limits: DrawingLimits, count: number, ratio: string | undefined, negative: string, size?: { width: number; height: number }) {
  if (size && !limits.flexibleSize) throw new Error('此预设不接受自定义宽高。')
  if (size && ratio) throw new Error('不能同时指定宽高和画幅比例。')
  if (count < limits.minRefs || count > limits.maxRefs) throw new Error(`参考图数量不符：此预设接受 ${referenceRange(limits)}，本次选择了 ${count} 张。`)
  if (ratio && !limits.ratio) throw new Error('此预设不接受画幅设置，请取消画幅覆盖。')
  if (negative && !limits.negative) throw new Error('此预设不支持独立负面提示词，ComfyUI 工作流需要 %negative% 输入。')
}
