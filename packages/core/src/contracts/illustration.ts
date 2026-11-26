import { z } from 'zod'
import { inspectWorkflow, type DrawingLimits } from './comfy-workflow'
export { inspectWorkflow, referenceSlot, referenceRange, checkDrawingInputs, type DrawingLimits } from './comfy-workflow'
import type { EntityAppearance } from './appearance'

export const imageServices = { comfy: '本机 ComfyUI', openai: 'OpenAI Images', google: 'Google Gemini', qwen: 'Qwen Token Plan（北京）' } as const
export const cloudService = z.enum(['openai', 'google', 'qwen'])
const name = z.string().trim().min(1).max(120)
export const imageRatio = z.enum(['1:1', '3:2', '2:3'])
export const imageSizes = { '1:1': [1024, 1024], '3:2': [1536, 1024], '2:3': [1024, 1536] } as const
const common = { id: z.uuid(), name, ratio: imageRatio.optional(), draftModelProfileId: z.uuid().optional() }
export const imagePresetSchema = z.discriminatedUnion('service', [
  z.strictObject({ ...common, service: z.literal('comfy'), port: z.int().min(1).max(65535), workflow: z.string().min(1).max(1_000_000), outputNode: z.string().min(1) }),
  z.strictObject({ ...common, service: cloudService, model: z.string().regex(/^[\w.-]+$/).max(200) }),
])
export type ImagePreset = z.infer<typeof imagePresetSchema>
export function drawingLimits(p: ImagePreset): DrawingLimits {
  return p.service === 'comfy' ? inspectWorkflow(p.workflow, p.outputNode).limits : { minRefs: 0, maxRefs: 8, ratio: true, negative: p.service === 'qwen' }
}
export const imageLibrarySchema = z.array(z.strictObject({ id: z.uuid(), name }))
export type ImageLibrary = z.infer<typeof imageLibrarySchema>
export const illustrationConfig = z.strictObject({ presetId: z.union([z.uuid(), z.literal('')]), ratio: z.union([z.literal(''), imageRatio]).default(''), model: z.string().regex(/^[\w.-]*$/).max(200), permanent: z.string(), extras: z.array(z.string()) })
export type IllustrationConfig = z.infer<typeof illustrationConfig>
export function selectedPreset(config: IllustrationConfig, presets: ImagePreset[]) {
  const p = presets.find(x => x.id === config.presetId)
  if (!p) throw new Error('请在实体的生图模块选择有效的全局绘图预设。')
  if (config.model && p.service === 'comfy') throw new Error('ComfyUI 使用工作流指定的模型，请清空实体模型覆盖。')
  const preset = config.model && p.service !== 'comfy' ? { ...p, model: config.model } : p
  return config.ratio ? { ...preset, ratio: config.ratio } : preset
}
export function imageSources(assets: ImageLibrary, appearance?: EntityAppearance) {
  return [...(appearance?.avatar ? [{ id: appearance.avatar, name: '角色头像' }] : []), ...(appearance?.portrait ? [{ id: appearance.portrait, name: '角色立绘' }] : []), ...assets]
}
export const drawingSchema = z.strictObject({ ratio: imageRatio.optional(), prompt: z.string().trim().min(1).max(100_000), negative: z.string().max(10000), references: z.array(z.uuid()).max(8) })
export type Drawing = z.infer<typeof drawingSchema>
export function promptText(permanent: string, extras: string[], scene: string) { return [permanent, ...extras, scene].filter(t => t.trim()).join('\n\n') }
export const imageTarget = z.strictObject({ sessionId: z.uuid(), version: z.int().positive(), messageId: z.uuid(), instanceId: z.uuid(), entityRevision: z.int().positive(), globalRevision: z.int().positive() })
export type ImageTarget = z.infer<typeof imageTarget>
export interface Illustration extends Drawing { id: string; messageId: string; runId: string | null; greetingIndex: number; source: 'user' | 'tool'; service: string; model: string }
export interface IllustrationApi {
  cancel(sessionId: string): Promise<void>
  draft(target: ImageTarget, hint: string, modelProfileId?: string): Promise<string>
  draw(target: ImageTarget, drawing: Drawing): Promise<void>
  saveKey(service: z.infer<typeof cloudService>, key: string): Promise<void>
}
