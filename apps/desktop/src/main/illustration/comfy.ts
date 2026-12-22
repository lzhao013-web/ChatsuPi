import { randomUUID, randomInt } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { checkDrawingInputs, inspectWorkflow, referenceSlot, resolveParams, imageSizes, maxDrawingBytes, resolveFrame, commonRatios, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'
import { bytes, json, jsonBody, request } from './http'

const history = z.record(z.string(), z.object({ status: z.object({ status_str: z.string() }).optional(), outputs: z.record(z.string(), z.unknown()) }))
const savedImages = z.object({ images: z.array(z.object({ filename: z.string(), subfolder: z.string(), type: z.literal('output') })).min(1) })
export function prepareWorkflow(preset: Extract<ImagePreset, { service: 'comfy' }>, d: Drawing) {
  const { wf, limits, originalDimensions } = inspectWorkflow(preset.workflow, preset.outputNode, preset.bindings)
  const params = resolveParams(preset, d.params)
  const { ratio, size: pixels } = resolveFrame({ ...limits, ratios: commonRatios }, preset, d)
  checkDrawingInputs(limits, d.references.length, ratio, d.negative, pixels)
  if (!pixels) for (const [b, original] of originalDimensions) wf[b.nodeId].inputs[b.field] = original
  const loaders = new Map<number, string>()
  const slots: { inputs: Record<string, unknown>; key: string; index: number }[] = []
  for (const { inputs } of Object.values(wf)) for (const [key, value] of Object.entries(inputs)) {
    if (value === '%prompt%') inputs[key] = d.prompt
    else if (value === '%negative%') inputs[key] = d.negative
    else if (value === '%width?%' || value === '%height?%') {
      inputs[key] = (value === '%width?%' ? pixels?.width : pixels?.height) ?? 0
    }
    else if (value === '%width%' || value === '%height%') {
      if (!ratio) throw new Error('工作流使用画幅占位符，请指定画幅。')
      inputs[key] = imageSizes[ratio][value === '%width%' ? 0 : 1]
    }
    else if (value === '%seed%') inputs[key] = params.seed ?? randomInt(2 ** 32)
    else {
      const slot = referenceSlot(value)
      if (!slot) continue
      const { index, optional } = slot
      if (!optional) { slots.push({ inputs, key, index }); continue }
      if (index >= d.references.length) { delete inputs[key]; continue }
      let id = loaders.get(index)
      if (!id) {
        id = `chatsupi_ref_${index + 1}`
        while (Object.hasOwn(wf, id)) id += '_'
        const loader = { image: '' }
        wf[id] = { class_type: 'LoadImage', inputs: loader }
        slots.push({ inputs: loader, key: 'image', index }); loaders.set(index, id)
      }
      inputs[key] = [id, 0]
    }
  }
  for (const c of preset.controls ?? []) if (Object.hasOwn(params, c.key)) wf[c.nodeId].inputs[c.field] = params[c.key]
  return { wf, slots }
}
interface ComfyObserver {
  clientId?: string
  submitting(): void
  accepted(promptId: string): void
  progress?(text: string): void
  downloading(): void
}
export class ComfyExecutionError extends Error {}

export async function comfyImage(preset: Extract<ImagePreset, { service: 'comfy' }>, d: Drawing, refs: Buffer[], signal: AbortSignal, observer?: ComfyObserver) {
  const base = `http://127.0.0.1:${preset.port}`, { wf, slots } = prepareWorkflow(preset, d)
  for (const [i, data] of refs.entries()) {
    const form = new FormData(); form.set('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), `${randomUUID()}.png`)
    const upload = z.object({ name: z.string(), subfolder: z.string() }).parse(await json(await request(`${base}/upload/image`, signal, { method: 'POST', body: form })))
    for (const slot of slots.filter(s => s.index === i)) slot.inputs[slot.key] = [upload.subfolder, upload.name].filter(Boolean).join('/')
  }
  observer?.submitting()
  const { prompt_id } = z.object({ prompt_id: z.uuid() }).parse(await json(await request(`${base}/prompt`, signal, jsonBody({ prompt: wf, client_id: observer?.clientId }))))
  observer?.accepted(prompt_id)
  return collectComfy(preset, prompt_id, signal, observer)
}

// 节点事件只用于进度。旧服务或代理不支持 WebSocket 时，仍以 history 的输出为准。
function watchProgress(port: number, promptId: string, observer: ComfyObserver) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?clientId=${observer.clientId}`)
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return
    let event: unknown
    try { event = JSON.parse(data) } catch { return }
    const parsed = progressEvent.safeParse(event)
    if (!parsed.success) return
    const { prompt_id, node, value, max } = parsed.data.data
    if (prompt_id !== promptId) return
    observer.progress?.(`节点 ${node}${value !== undefined && max !== undefined ? ` · ${value}/${max}` : ''}`)
  }
  return socket
}
const progressEvent = z.object({ type: z.enum(['executing', 'progress']), data: z.object({
  prompt_id: z.string(), node: z.string().max(80), value: z.number().optional(), max: z.number().optional(),
}) })

export async function collectComfy({ port, outputNode }: { port: number; outputNode: string }, promptId: string, signal: AbortSignal, observer?: ComfyObserver) {
  const base = `http://127.0.0.1:${port}`
  const socket = observer?.clientId && observer.progress ? watchProgress(port, promptId, observer) : undefined
  try {
    for (;;) {
      const entry = history.parse(await json(await request(`${base}/history/${promptId}`, signal)))[promptId]
      if (entry) {
        if (entry.status?.status_str === 'error') throw new ComfyExecutionError('ComfyUI 工作流执行失败，请检查本机服务日志。')
        const result = savedImages.safeParse(entry.outputs[outputNode])
        if (!result.success) throw new ComfyExecutionError('工作流未在指定节点输出图片')
        const output = result.data.images[0]
        observer?.downloading()
        return await bytes(await request(`${base}/view?${new URLSearchParams(output)}`, signal), maxDrawingBytes)
      }
      await setTimeout(750, undefined, { signal })
    }
  } finally { socket?.close() }
}
