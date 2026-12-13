import { randomUUID, randomInt } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { checkDrawingInputs, inspectWorkflow, referenceSlot, imageSizes, resolvePixels, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'
import { bytes, json, jsonBody, request } from './http'

const history = z.record(z.string(), z.object({ status: z.object({ status_str: z.string() }).optional(), outputs: z.record(z.string(), z.unknown()) }))
const savedImages = z.object({ images: z.array(z.object({ filename: z.string(), subfolder: z.string(), type: z.literal('output') })).min(1) })
export function prepareWorkflow(preset: Extract<ImagePreset, { service: 'comfy' }>, d: Drawing) {
  const { wf, limits } = inspectWorkflow(preset.workflow, preset.outputNode)
  const ratio = d.ratio ?? (d.size ? undefined : preset.ratio)
  checkDrawingInputs(limits, d.references.length, ratio, d.negative, d.size)
  const pixels = limits.flexibleSize ? d.size ?? resolvePixels({ ratio }) : undefined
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
    else if (value === '%seed%') inputs[key] = randomInt(2 ** 32)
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
  return { wf, slots }
}
export async function comfyImage(preset: Extract<ImagePreset, { service: 'comfy' }>, d: Drawing, refs: Buffer[], signal: AbortSignal) {
  const base = `http://127.0.0.1:${preset.port}`, { wf, slots } = prepareWorkflow(preset, d)
  for (const [i, data] of refs.entries()) {
    const form = new FormData(); form.set('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), `${randomUUID()}.png`)
    const upload = z.object({ name: z.string(), subfolder: z.string() }).parse(await json(await request(`${base}/upload/image`, signal, { method: 'POST', body: form })))
    for (const slot of slots.filter(s => s.index === i)) slot.inputs[slot.key] = [upload.subfolder, upload.name].filter(Boolean).join('/')
  }
  const { prompt_id } = z.object({ prompt_id: z.uuid() }).parse(await json(await request(`${base}/prompt`, signal, jsonBody({ prompt: wf }))))
  for (;;) {
    const entry = history.parse(await json(await request(`${base}/history/${prompt_id}`, signal)))[prompt_id]
    if (entry) {
      if (entry.status?.status_str === 'error') throw new Error('ComfyUI 工作流执行失败，请检查本机服务日志。')
      const result = savedImages.safeParse(entry.outputs[preset.outputNode])
      if (!result.success) throw new Error('工作流未在指定节点输出图片')
      const output = result.data.images[0]
      return bytes(await request(`${base}/view?${new URLSearchParams(output)}`, signal), 16 * 1024 * 1024)
    }
    await setTimeout(750, undefined, { signal })
  }
}
