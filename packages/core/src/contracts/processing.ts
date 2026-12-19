import { z } from 'zod'
import { contentRefSchema, type ContentResult } from './entity-content'

export type ProcessingStage = 'before' | 'after'
const ref = z.strictObject({ $instance: z.uuid() })
const key = z.string().trim().min(1).max(80).refine(s => !['__proto__', 'constructor', 'prototype'].includes(s), '字段名不可用')
export const fieldRefSchema = z.strictObject({ source: ref, key, previous: z.boolean() })
export const outputSchema = z.strictObject({ key, type: z.enum(['text', 'boolean', 'number', 'list']), to: z.enum(['field', 'system', 'tail', 'user', 'history', 'draft', 'display']), retain: z.boolean(), publish: z.boolean().optional() })
export const processingStepSchema = z.strictObject({
  instruction: z.string().trim().min(1, '请填写处理指令'), model: z.uuid().nullable(), privateText: z.string(),
  triggers: z.array(z.enum(['send', 'generate', 'regenerate', 'continue', 'retry'])).min(1), condition: fieldRefSchema.nullable(),
  contentInputs: z.array(contentRefSchema).optional(),
  user: z.boolean(), history: z.number().int().nonnegative(), modules: z.array(ref), raw: z.boolean(), draft: z.boolean(), fields: z.array(fieldRefSchema),
  outputs: z.array(outputSchema).min(1),
}).superRefine(({ outputs }, ctx) => {
  if (new Set(outputs.map(f => f.key)).size !== outputs.length) ctx.addIssue({ code: 'custom', message: '同一步骤的输出字段不能重名' })
  for (const f of outputs) if (f.to !== 'field' && f.type !== 'text') ctx.addIssue({ code: 'custom', message: '用于正文、附文或上下文的字段必须是文字' })
})
export type ProcessingStep = z.infer<typeof processingStepSchema>
export type FieldRef = z.infer<typeof fieldRefSchema>
export type Output = z.infer<typeof outputSchema>
export const destinations: Record<Output['to'], string> = { field: '仅处理器', system: '补充系统区', tail: '补充历史末尾', user: '替换本次用户输入', history: '替换所读历史', draft: '定稿正文', display: '仅展示附文' }
export function configSchemaFor(stage: ProcessingStage) {
  return z.strictObject({ step: processingStepSchema }).superRefine(({ step }, ctx) => {
    for (const f of step.outputs) {
      if (f.publish && stage !== 'after') ctx.addIssue({ code: 'custom', message: '只有应答后处理可以公开字段' })
      const allowed = stage === 'before' ? ['field', 'system', 'tail', 'user', 'history'] : ['field', 'display', 'draft']
      if (!allowed.includes(f.to)) ctx.addIssue({ code: 'custom', message: '此阶段不能使用这个结果去向' })
      if (f.to === 'user' && !step.user || f.to === 'history' && !step.history) ctx.addIssue({ code: 'custom', message: '替换前请先选择对应的输入来源' })
    }
    for (const target of ['draft', 'user', 'history'] as const) if (step.outputs.filter(f => f.to === target).length > 1) ctx.addIssue({ code: 'custom', message: `同一步骤只能有一个字段用于「${destinations[target]}」` })
    if (stage === 'before' && (step.raw || step.draft)) ctx.addIssue({ code: 'custom', message: '发送前没有应答正文' })
  })
}
export type FieldValue = string | boolean | number | string[]
export interface ProcessingDefinition { sources?: { label: string; result: ContentResult }[]; stage: ProcessingStage; step: ProcessingStep }
export interface PlannedStep extends ProcessingDefinition { id: string; name: string; profileId: string; modelName: string; connectionName: string }
export interface Material { label: string; value: FieldValue; entryId?: string }
export interface ProcessingAttempt {
  instanceId: string; name: string; stage: ProcessingStage; state: 'running' | 'skipped' | 'done' | 'failed'; note: string;
  profile: string; connection: string; instruction: string; material: Material[]; condition?: { key: string; value: boolean | null }; rawOutput?: string; outputs?: Record<string, FieldValue>;
  routes: Output[]; changes: { label: string; before: string; after: string }[]; milliseconds?: number; tokens?: { input: number; output: number; cacheRead: number }; request?: number
}
export interface ProcessingDetail { main?: { profile: string; connection: string }; requests?: import('./request-snapshot').RequestSnapshot[]; attempts: ProcessingAttempt[]; raw?: string; final?: string; mainRequests: number[]; adoptedRaw?: boolean }
export interface ProcessingSummary { usage: { input: number; output: number; hits: number; reported: number; missing: number }; adoptedRaw?: boolean; inputChanged: boolean; revised: boolean; checked: boolean; hold: boolean; recovery?: 'draft' | 'extra' | 'compression'; issue?: string; attachments: { instanceId?: string; label: string; text: string }[]; count: number }
export const processingTrialSchema = z.strictObject({ stage: z.enum(['before', 'after']), step: processingStepSchema, modelId: z.uuid(), sample: z.string() })
export type ProcessingTrial = z.infer<typeof processingTrialSchema>
