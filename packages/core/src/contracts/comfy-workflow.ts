import { z } from 'zod'

const graph = z.record(z.string(), z.looseObject({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) }))
export interface DrawingLimits { minRefs: number; maxRefs: number; ratio: boolean; negative: boolean }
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
  let minRefs = 0, prompt = false, negative = false, width = false, height = false
  const refs = new Set<number>()
  for (const node of Object.values(wf)) for (const value of Object.values(node.inputs)) {
    const slot = referenceSlot(value)
    if (slot) { refs.add(slot.index); if (!slot.optional) minRefs = Math.max(minRefs, slot.index + 1) }
    prompt ||= value === '%prompt%'; negative ||= value === '%negative%'
    width ||= value === '%width%'; height ||= value === '%height%'
  }
  if (!prompt) throw new Error('工作流缺少 %prompt% 输入')
  if (width !== height) throw new Error('工作流需同时包含 %width% 和 %height% 输入')
  if ([...refs].some(i => i >= refs.size)) throw new Error('参考图占位符必须从 1 开始连续编号')
  return { wf, limits: { minRefs, maxRefs: refs.size, ratio: width, negative } satisfies DrawingLimits }
}
export function referenceRange({ minRefs, maxRefs }: DrawingLimits) {
  return minRefs === maxRefs ? `${minRefs} 张` : `${minRefs}–${maxRefs} 张`
}
export function checkDrawingInputs(limits: DrawingLimits, count: number, ratio: string | undefined, negative: string) {
  if (count < limits.minRefs || count > limits.maxRefs) throw new Error(`参考图数量不符：此工作流接受 ${referenceRange(limits)}，本次选择了 ${count} 张。`)
  if (ratio && !limits.ratio) throw new Error('此工作流的画幅固定，请取消画幅覆盖。')
  if (negative && !limits.negative) throw new Error('此预设不支持独立负面提示词，ComfyUI 工作流需要 %negative% 输入。')
}
