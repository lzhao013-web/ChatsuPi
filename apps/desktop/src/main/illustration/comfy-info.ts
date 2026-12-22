import { z } from 'zod'
import { comfyInputs, inputKey, type ComfyReport } from '@chatsupi/core/illustration'
import { json, request } from './http'

const infoSchema = z.record(z.string(), z.object({ input: z.object({
  required: z.record(z.string(), z.unknown()).optional(), optional: z.record(z.string(), z.unknown()).optional(),
}).optional() }))
const numberSpec = z.object({ min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional() })

export async function inspectComfy(port: number, workflow: string, signal: AbortSignal): Promise<ComfyReport> {
  const { wf, inputs } = comfyInputs(workflow)
  const response = await request(`http://127.0.0.1:${port}/object_info`, signal)
  const info = infoSchema.safeParse(await json(response))
  if (!info.success) throw new Error('无法读取 ComfyUI 节点定义。请检查端口和版本。')
  const { data } = info, report: ComfyReport = { issues: [], hints: {} }
  for (const [id, node] of Object.entries(wf)) {
    const spec = data[node.class_type]?.input
    if (!spec) { report.issues.push(`节点 ${id}：本机缺少 ${node.class_type}`); continue }
    for (const field of Object.keys(spec.required ?? {})) {
      if (!Object.hasOwn(node.inputs, field)) report.issues.push(`节点 ${id}：缺少必填输入 ${field}`)
    }
  }
  for (const i of inputs) {
    const spec = data[i.nodeClass]?.input, item = spec?.required?.[i.field] ?? spec?.optional?.[i.field]
    if (!Array.isArray(item) || i.placeholder) continue
    const [type, meta] = item
    if (type === 'INT' || type === 'FLOAT') {
      const range = numberSpec.safeParse(meta)
      report.hints[inputKey(i)] = { ...(range.success && range.data), integer: type === 'INT' }
    }
    const options: unknown = Array.isArray(type) ? type : type === 'COMBO' ? meta?.options : undefined
    if (!Array.isArray(options) || !options.every(v => typeof v === 'string')) continue
    if (options.length && options.length <= 256 && options.every(v => v.length <= 4096)) report.hints[inputKey(i)] = { choices: options }
    if (typeof i.value === 'string' && !options.includes(i.value) && i.nodeClass !== 'LoadImage') report.issues.push(`节点 ${i.nodeId} · ${i.field}：本机没有「${i.value}」选项`)
  }
  return report
}
