import { z } from 'zod'

export const regexRuleSchema = z.object({
  id: z.uuid(), name: z.string().trim().min(1).max(120), enabled: z.boolean(),
  pattern: z.string().max(4096), flags: z.string().max(16), replacement: z.string().max(65536),
  target: z.enum(['display', 'context', 'both']), minDepth: z.number().int().nonnegative().nullable(), maxDepth: z.number().int().nonnegative().nullable(),
}).strict().refine((rule) => rule.minDepth === null || rule.maxDepth === null || rule.minDepth <= rule.maxDepth, '最小深度不能大于最大深度')
export type RegexRule = z.infer<typeof regexRuleSchema>
export const regexRulesSchema = z.array(regexRuleSchema).max(100).refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, '正则规则 ID 重复')
export const runtimeRegexRuleSchema = regexRuleSchema.safeExtend({ origin: z.string().max(240) })
export type RuntimeRegexRule = z.infer<typeof runtimeRegexRuleSchema>
export const regexInputLimit = 262144
export const regexOutputLimit = 1048576
export const regexBatchLimit = 4194304
export const regexRequestSchema = z.object({
  rules: z.array(runtimeRegexRuleSchema).max(100), scope: z.enum(['display', 'context']), trace: z.boolean().optional(),
  items: z.array(z.object({ id: z.string().min(1).max(100), text: z.string().max(regexInputLimit), depth: z.number().int().nonnegative() }).strict()).max(2000),
}).strict()
export type RegexRequest = z.infer<typeof regexRequestSchema>
export interface RegexResult {
  id: string; text: string; error?: string
  steps: { name: string; before: string; after: string; matches: number }[]
}
