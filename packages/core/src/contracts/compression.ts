import { z } from 'zod'
import type { ModelSettings } from './model'

export const compressionStepId = 'history-compression'
export const compressionSettingsSchema = z.strictObject({
  mode: z.enum(['notify', 'manual', 'auto']),
  trigger: z.number().int().min(2).max(100),
  target: z.number().int().min(1).max(99),
  keep: z.number().int().positive(),
  modelId: z.uuid().nullable(),
  instruction: z.string().trim().min(1).max(16000),
  archiveTools: z.boolean(),
}).refine(value => value.target < value.trigger, '目标占用必须低于触发比例')
export type CompressionSettings = z.infer<typeof compressionSettingsSchema>
export const defaultCompression: CompressionSettings = {
  mode: 'notify', trigger: 85, target: 60, keep: 12, modelId: null, archiveTools: false,
  instruction: '用原对话的语言简要记录目标、约束、关键事实、决定、未完成事项。涉及剧情时保留人物关系、时间地点、重要对白、伏笔和各人知情范围。区分事实与推测，不补写情节。',
}
export interface HistoryArchive {
  id: string; createdAt: string; automatic: boolean; model: string | null
  messageIds: string[]; digest: string; text: string
  tools: { id: string; anchor: string }[]
}
export interface CompressionState {
  settings: CompressionSettings; protectedIds: string[]; archives: HistoryArchive[]
}
export interface ContextBudget {
  output: number; overhead: number; remaining: number
  level: 'normal' | 'notice' | 'high' | 'full'
}

/** 预留只用于规划，不改写供应商的输出参数。Gemini 的窗口按输入上限计。 */
export function contextBudget(model: ModelSettings, capacity: number | null, input: number | null, tools: boolean): ContextBudget | null {
  if (capacity === null || input === null) return null
  const separate = model.provider.kind === 'google-gemini' || model.provider.kind === 'google-vertex'
  const output = separate ? 0 : Math.min(Math.ceil(capacity / 8), model.maxTokens ?? Infinity, model.capabilities?.maxOutputTokens ?? Infinity)
  const overhead = Math.ceil(capacity * (tools ? .03 : .01))
  const remaining = capacity - input - output - overhead
  return { output, overhead, remaining, level: input >= capacity ? 'full' : input >= capacity * .9 || remaining <= 0 ? 'high' : input >= capacity * .8 ? 'notice' : 'normal' }
}
