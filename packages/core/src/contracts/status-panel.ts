import { z } from 'zod'

const fieldId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u, '字段标识须以小写字母开头，长度不超过 32').refine((id) => !Object.hasOwn(Object.prototype, id), '保留字段标识')
const label = z.string().trim().min(1).max(80)
const words = z.string().max(600)
const item = z.string().trim().min(1).max(120)
const list = z.array(item).max(12)
const number = z.number().min(-1_000_000).max(1_000_000)
const common = { id: fieldId, label, model: z.boolean(), rule: words.optional() }
const fieldSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('number'), min: number, max: number, initial: number }),
  z.strictObject({ ...common, kind: z.literal('text'), initial: words }),
  z.strictObject({ ...common, kind: z.literal('choice'), choices: z.array(item).min(2).max(12), initial: item }),
  z.strictObject({ ...common, kind: z.literal('list'), initial: list }),
]).superRefine((field, ctx) => {
  if (field.kind === 'number' && (field.min >= field.max || field.initial < field.min || field.initial > field.max)) {
    ctx.addIssue({ code: 'custom', path: ['initial'], message: '数值范围须有效，初始值须在范围内' })
  }
  if (field.kind === 'choice' && (!field.choices.includes(field.initial) || new Set(field.choices).size !== field.choices.length)) {
    ctx.addIssue({ code: 'custom', path: ['choices'], message: '选项不可重复，且须包含初始值' })
  }
})
export type StatusField = z.infer<typeof fieldSchema>
export const statusValueSchema = z.union([number, words, list])
export type StatusValue = z.infer<typeof statusValueSchema>
export type StatusValues = Record<string, StatusValue>
export const statusChangesSchema = z.array(z.strictObject({ field: fieldId, value: statusValueSchema })).max(16)
export type StatusChanges = z.infer<typeof statusChangesSchema>
export const statusProposalSchema = z.strictObject({ changes: z.array(z.union([
  statusChangesSchema.element, z.strictObject({ field: fieldId, delta: z.number().min(-2_000_000).max(2_000_000) }),
])).max(16) })

const tone = z.union([z.enum(['accent', 'canvas', 'ink', 'muted', 'line', 'transparent']), z.string().regex(/^#[\da-fA-F]{6}(?:[\da-fA-F]{2})?$/u, '请使用 #RRGGBB 或 #RRGGBBAA')])
const size = z.int().min(0).max(40)
const styleSchema = z.strictObject({
  color: tone.optional(), background: tone.optional(), borderColor: tone.optional(), fill: tone.optional(),
  gradient: z.strictObject({ angle: z.int().min(0).max(360), from: tone, to: tone }).optional(),
  border: z.enum(['solid', 'dashed', 'dotted', 'none']).optional(), radius: size.optional(),
  padding: size.optional(), gap: size.optional(), fontSize: z.int().min(10).max(40).optional(),
  letterSpacing: z.number().min(-1).max(5).optional(),
  font: z.enum(['ui', 'dialogue', 'mono']).optional(), weight: z.enum(['normal', 'medium', 'bold']).optional(),
  align: z.enum(['start', 'center', 'end']).optional(), shadow: z.enum(['none', 'soft', 'inset']).optional(),
  texture: z.enum(['grid', 'lines', 'none']).optional(),
})
export type StatusStyle = z.infer<typeof styleSchema>
const conditionSchema = z.strictObject({ field: fieldId, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte']), value: z.union([number, words]) })
export type StatusCondition = z.infer<typeof conditionSchema>
const span = z.int().min(1).max(4)
const base = {
  className: z.string().max(160).optional(), style: styleSchema.optional(), span: span.optional(),
  when: conditionSchema.optional(),
  variants: z.array(z.strictObject({ when: conditionSchema, style: styleSchema })).max(6).optional(),
}
type NodeBase = z.infer<z.ZodObject<typeof base>>
export type StatusNode = NodeBase & (
  { kind: 'row' | 'column' | 'grid' | 'details'; children: StatusNode[]; columns?: number; narrow?: 'stack' | 'keep'; label?: string; open?: boolean; openWhen?: StatusCondition }
  | { kind: 'value' | 'badge' | 'meter'; field: string; label?: string; suffix?: string; showValue?: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'divider'; mark?: 'line' | 'ticks' | 'dots' }
)
const nodeSchema: z.ZodType<StatusNode> = z.lazy(() => z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.enum(['row', 'column', 'grid']), columns: span.optional(), narrow: z.enum(['stack', 'keep']).optional(), children: z.array(nodeSchema).min(1).max(12) }),
  z.strictObject({ ...base, kind: z.literal('details'), label, open: z.boolean().optional(), openWhen: conditionSchema.optional(), children: z.array(nodeSchema).min(1).max(12) }),
  z.strictObject({ ...base, kind: z.enum(['value', 'badge', 'meter']), field: fieldId, label: z.string().max(80).optional(), suffix: z.string().max(32).optional(), showValue: z.boolean().optional() }),
  z.strictObject({ ...base, kind: z.literal('text'), text: words }),
  z.strictObject({ ...base, kind: z.literal('divider'), mark: z.enum(['line', 'ticks', 'dots']).optional() }),
]))
const layoutSchema = z.unknown().superRefine((root, ctx) => {
  // 在递归校验前限制节点数量和深度，模型与导入数据均不能绕过。
  const pending: { node: unknown; depth: number }[] = [{ node: root, depth: 1 }]
  let count = 0
  while (pending.length) {
    const { node, depth } = pending.pop()!
    if (++count > 64 || depth > 7) {
      ctx.addIssue({ code: 'custom', message: '布局最多 64 个组件、7 层嵌套' }); return
    }
    if (node && typeof node === 'object' && 'children' in node && Array.isArray(node.children)) {
      if (node.children.length > 12) {
        ctx.addIssue({ code: 'custom', message: '每个布局组最多 12 个直接子组件' }); return
      }
      for (const child of node.children) pending.push({ node: child, depth: depth + 1 })
    }
  }
}).pipe(nodeSchema)

export function validStatusValue(field: StatusField, value: unknown): value is StatusValue {
  if (field.kind === 'number') return typeof value === 'number' && value >= field.min && value <= field.max
  if (field.kind === 'choice') return typeof value === 'string' && field.choices.includes(value)
  if (field.kind === 'text') return words.safeParse(value).success
  return list.safeParse(value).success
}

const css = z.string().max(32_768, '面板 CSS 不能超过 32768 个字符').optional()
export const statusLayoutDraftSchema = z.strictObject({ layout: layoutSchema, css })
export const statusPanelSchema = z.strictObject({
  fields: z.array(fieldSchema).min(1).max(16),
  ...statusLayoutDraftSchema.shape,
}).superRefine(({ fields, layout }, ctx) => {
  const byId = new Map(fields.map((field) => [field.id, field]))
  if (byId.size !== fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: '字段标识不可重复' })
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const check = (condition: StatusCondition, path: (string | number)[]) => {
    const field = byId.get(condition.field)
    const ordered = condition.op !== 'eq' && condition.op !== 'ne'
    if (!field || (ordered && field.kind !== 'number') || !validStatusValue(field, condition.value)) {
      issue(path, `条件不能用于字段「${condition.field}」或对应的值`)
    }
  }
  const visit = (node: StatusNode, path: (string | number)[]) => {
    if ('field' in node) {
      const field = byId.get(node.field)
      if (!field) issue([...path, 'field'], `字段「${node.field}」不存在`)
      else if (node.kind === 'meter' && field.kind !== 'number') issue([...path, 'field'], '进度条只能绑定数值字段')
    }
    if (node.when) check(node.when, [...path, 'when'])
    node.variants?.forEach(({ when }, index) => check(when, [...path, 'variants', index, 'when']))
    if ('children' in node) {
      if (node.openWhen) check(node.openWhen, [...path, 'openWhen'])
      node.children.forEach((child, index) => visit(child, [...path, 'children', index]))
    }
  }
  visit(layout, ['layout'])
})
export type StatusPanel = z.infer<typeof statusPanelSchema>
export const statusPanelModuleId = 'status-panel'
export const statusPanelConfigVersion = 2
export const statusPanelBindingSchema = z.strictObject({ styleId: z.uuid().nullable() })

// 同组样式共用一份字段定义。每款只保存外观，不复制字段或会话值。
export const statusPanelLibrarySchema = z.array(z.strictObject({
  id: z.uuid(), fields: statusPanelSchema.shape.fields,
  styles: z.array(z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(120), ...statusLayoutDraftSchema.shape })).min(1),
})).superRefine((groups, ctx) => {
  if (new Set(groups.map(({ id }) => id)).size !== groups.length) ctx.addIssue({ code: 'custom', message: '状态栏字段组 ID 重复' })
  const ids = new Set<string>()
  groups.forEach((group, index) => group.styles.forEach((style, styleIndex) => {
    if (ids.has(style.id)) ctx.addIssue({ code: 'custom', path: [index, 'styles', styleIndex, 'id'], message: '状态栏样式 ID 重复' })
    ids.add(style.id)
    const checked = statusPanelSchema.safeParse({ fields: group.fields, layout: style.layout })
    if (!checked.success) for (const issue of checked.error.issues) {
      const path = issue.path[0] === 'fields' ? [index, ...issue.path] : [index, 'styles', styleIndex, ...issue.path]
      ctx.addIssue({ code: 'custom', path, message: issue.message })
    }
  }))
})
export type StatusPanelGroup = z.infer<typeof statusPanelLibrarySchema>[number]
export type StatusPanelStyle = StatusPanelGroup['styles'][number]
export function statusStyle(library: StatusPanelGroup[], styleId: string) {
  for (const group of library) {
    const style = group.styles.find(({ id }) => id === styleId)
    if (style) return { group, style }
  }
  return undefined
}
export const statusStateKey = (instanceId: string, groupId: string) => `${instanceId}:${groupId}`
export const statusPanelImportLimit = 256 * 1024

export function statusDesignTransportSchema(layoutOnly: boolean) {
  // 接口的无递归形状约束。组件专属属性及深层节点交由正式面板契约校验。
  const branch = <T extends z.ZodType>(child: T) => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(['row', 'column', 'grid', 'details']), ...base,
      children: z.array(child).min(1).max(12), columns: span.optional(), narrow: z.enum(['stack', 'keep']).optional(),
      label: label.optional(), open: z.boolean().optional(), openWhen: conditionSchema.optional() }),
    z.strictObject({ kind: z.enum(['value', 'badge', 'meter']), ...base,
      field: fieldId, label: z.string().max(80).optional(), suffix: z.string().max(32).optional(), showValue: z.boolean().optional() }),
    z.strictObject({ kind: z.literal('text'), ...base, text: words }),
    z.strictObject({ kind: z.literal('divider'), ...base, mark: z.enum(['line', 'ticks', 'dots']).optional() }),
  ])
  const layout = branch(branch(branch(z.looseObject({}))))
  return layoutOnly ? z.strictObject({ layout, css }) : z.strictObject({ fields: statusPanelSchema.shape.fields, layout, css })
}
const characterTarget = z.strictObject({ entityId: z.uuid(), instanceId: z.uuid(), revision: z.int().positive(), globalRevision: z.int().positive().optional() })
export interface StatusDesignCharacter { target: z.infer<typeof characterTarget>; label: string; text: string }
export const statusDesignCharacterLimit = 24_000
const designRequest = { prompt: z.string().trim().min(1).max(4000), modelProfileId: z.uuid().optional(), structured: z.boolean().optional(), character: characterTarget.optional() }
export const statusDesignRequestSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...designRequest, mode: z.literal('create') }),
  z.strictObject({ ...designRequest, mode: z.enum(['layout', 'all']), current: statusPanelSchema }),
])
export type StatusDesignRequest = z.infer<typeof statusDesignRequestSchema>

export function statusValidationMessage(error: z.ZodError): string {
  return error.issues.slice(0, 4).map(({ path, message }) => `${path.length ? `${path.join('.')}：` : ''}${message}`).join('，')
}

export function applyStatusChanges(fields: StatusField[], base: StatusValues, changes: StatusChanges, allowed: (field: StatusField) => boolean): StatusValues {
  const next = { ...base }
  const seen = new Set<string>()
  for (const { field: key, value } of changes) {
    const field = fields.find(({ id }) => id === key)
    if (!field || !allowed(field)) throw new Error(`不允许修改字段「${key}」`)
    if (seen.has(key)) throw new Error(`同一批不能重复修改「${field.label}」`)
    if (!validStatusValue(field, value)) throw new Error(`「${field.label}」的值不符合字段规则`)
    seen.add(key)
    next[key] = value
  }
  return next
}

export function statusValues(fields: StatusField[], saved?: StatusValues): StatusValues {
  return Object.fromEntries(fields.map(({ id, initial }) => [id, saved?.[id] ?? initial]))
}

export function matchesStatus(values: StatusValues, { field, op, value }: StatusCondition): boolean {
  const current = values[field]
  if (op === 'eq') return current === value
  if (op === 'ne') return current !== value
  if (typeof current !== 'number' || typeof value !== 'number') return false
  switch (op) {
    case 'lt': return current < value
    case 'lte': return current <= value
    case 'gt': return current > value
    case 'gte': return current >= value
  }
}

export interface StatusTurnView {
  messageId: string; runId: string; base: StatusValues; values: StatusValues
  state: 'pending' | 'failed' | 'applied' | 'skipped'; issue?: string; retryable?: boolean
}
export interface StatusPanelView {
  instanceId: string; groupId: string; name: string; design: StatusPanel; values: StatusValues
  current: StatusTurnView | null; turns: StatusTurnView[]
}
