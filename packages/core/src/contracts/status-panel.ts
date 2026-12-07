import { z } from 'zod'
import { contentKind, contentRefSchema, type ContentKind, type DisplayResource, type ContentRef, type ContentSnapshot, type EntityContentReader } from './entity-content'

const fieldId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u, '字段标识须以小写字母开头，长度不超过 32').refine((id) => !Object.hasOwn(Object.prototype, id), '保留字段标识')
const label = z.string().trim().min(1).max(80)
const words = z.string().max(600)
const item = z.string().trim().min(1).max(120)
const list = z.array(item).max(12)
const number = z.number().min(-1_000_000).max(1_000_000)
const common = { id: fieldId, label, model: z.boolean().describe('允许模型在正文后自动结算此字段。'),
  modelAction: z.boolean().optional().describe('仅用于 choice 类型的设置开关，明确设为 true 才允许模型提出切换按钮。不要用于剧情阶段或资源。'), rule: words.optional() }
const fieldSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('number'), min: number, max: number, initial: number, maxFrom: fieldId.optional() }),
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
export const statusFieldAllowsModelAction = (field: StatusField): field is Extract<StatusField, { kind: 'choice' }> =>
  field.kind === 'choice' && field.modelAction === true

/** 更新已有设计时，省略按钮权限不能因自动结算设置变化而隐式改权。 */
export function preserveStatusActionPermissions(fields: StatusField[], previous: StatusField[]): StatusField[] {
  return fields.map(field => {
    const prior = previous.find(({ id }) => id === field.id)
    return field.modelAction === undefined && prior?.modelAction !== undefined ? { ...field, modelAction: prior.modelAction } : field
  })
}
export const statusValueSchema = z.union([number, words, list])
export type StatusValue = z.infer<typeof statusValueSchema>
export type StatusValues = Record<string, StatusValue>
export const statusChangesSchema = z.array(z.strictObject({ field: fieldId, value: statusValueSchema })).max(16)
export type StatusChanges = z.infer<typeof statusChangesSchema>
const delta = z.number().min(-2_000_000).max(2_000_000)
const evidence = z.string().trim().min(1).max(200).optional()
export const statusProposalSchema = z.strictObject({ changes: z.array(z.union([
  statusChangesSchema.element.extend({ evidence }), z.strictObject({ field: fieldId, delta, evidence }),
])).max(16) })

const fieldReference = z.strictObject({ field: fieldId })
const conditionSchema = z.union([
  z.strictObject({ field: fieldId, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte']), value: z.union([number, words, fieldReference]) }),
  z.strictObject({ field: fieldId, op: z.enum(['contains', 'notContains']), value: item }),
])
export type StatusCondition = z.infer<typeof conditionSchema>
const requirements = z.array(z.strictObject({ when: conditionSchema, reason: label })).max(8)
export const statusActionIdSchema = fieldId
const actionIdentity = { id: statusActionIdSchema, label }
const actionChanges = z.array(z.union([
  statusChangesSchema.element, z.strictObject({ field: fieldId, delta, clamp: z.boolean().optional() }),
  z.strictObject({ field: fieldId, append: item }), z.strictObject({ field: fieldId, remove: item }),
])).max(16)
const actionText = z.string().trim().min(1).max(4000)
const actionEvent = words.describe('记录点击后实际发生的事，不写待执行指令。')
const sendEffect = z.strictObject({ kind: z.literal('chat.send'), text: actionText })
const draftEffect = z.strictObject({ kind: z.literal('chat.draft'), text: actionText })
const generateEffect = z.strictObject({ kind: z.literal('chat.generate'), event: actionEvent.optional() })
const changeEffect = z.strictObject({ kind: z.literal('status.change'), changes: actionChanges.min(1), event: actionEvent.optional(), generateReply: z.boolean().optional() })
export const panelActionEffectSchema = z.discriminatedUnion('kind', [sendEffect, draftEffect, generateEffect, changeEffect])
export type PanelActionEffect = z.infer<typeof panelActionEffectSchema>
const effectKind = z.enum(['chat.send', 'chat.draft', 'chat.generate', 'status.change']) satisfies z.ZodType<PanelActionEffect['kind']>
export const replyActionKinds = ['chat.send', 'status.change'] as const
export type ReplyActionKind = typeof replyActionKinds[number]
export type PanelActionKind = PanelActionEffect['kind']
const declaredActionSchema = z.strictObject({ ...actionIdentity, effect: panelActionEffectSchema })
export type DeclaredPanelAction = z.infer<typeof declaredActionSchema>
const actionSchema = z.union([
  declaredActionSchema.extend({ requirements: requirements.optional() }),
  z.strictObject({ ...actionIdentity, requirements: requirements.optional(), event: actionEvent, generateReply: z.boolean().optional(), changes: actionChanges }),
])
const contextRuleSchema = z.strictObject({ when: conditionSchema, text: words })
const behaviorShape = {
  actions: z.array(actionSchema).max(8).optional(), contextRules: z.array(contextRuleSchema).max(8).optional(),
  modelActions: z.array(effectKind).max(4).optional(),
  // 旧版的自动提取配置仅沿用为声明「发送文字」按钮的许可。
  replyChoices: z.boolean().optional(),
}
export type StatusAction = z.infer<typeof actionSchema>

export function statusModelActions(panel: { modelActions?: PanelActionKind[]; replyChoices?: boolean }): ReplyActionKind[] {
  const configured = panel.modelActions ?? (panel.replyChoices ? ['chat.send'] : [])
  return replyActionKinds.filter(kind => configured.includes(kind))
}

export function availableReplyActions(panel: Pick<StatusPanel, 'modelActions' | 'replyChoices' | 'fields'>): ReplyActionKind[] {
  return statusModelActions(panel).filter(kind => kind !== 'status.change' || panel.fields.some(statusFieldAllowsModelAction))
}

export function replyActionDeclarationSchema(allowed: ReplyActionKind[]) {
  const toggleEffect = z.strictObject({ kind: z.literal('status.change'),
    changes: z.tuple([z.strictObject({ field: fieldId, value: item })]),
  })
  const [first, ...other] = [sendEffect, toggleEffect].filter(option => allowed.includes(option.shape.kind.value))
  if (!first) throw new Error('拟定选项至少需要一种已开放的行为')
  const effect = z.discriminatedUnion('kind', [first, ...other])
  return z.strictObject({ actions: z.array(z.strictObject({ ...actionIdentity, effect })).max(4) }).superRefine(({ actions }, ctx) => {
    if (new Set(actions.map(({ id }) => id)).size !== actions.length) ctx.addIssue({ code: 'custom', path: ['actions'], message: '按钮标识不可重复' })
  })
}

export function statusActionEffect(action: StatusAction): PanelActionEffect {
  if ('effect' in action) return action.effect
  return action.changes.length ? { kind: 'status.change', changes: action.changes, event: action.event, generateReply: action.generateReply }
    : { kind: 'chat.generate', event: action.event }
}

export function statusActionEvent(action: StatusAction): string {
  const effect = statusActionEffect(action)
  return ('event' in effect && effect.event) || `用户点击了「${action.label}」。`
}

export function actionStartsReply(effect: PanelActionEffect): boolean {
  return effect.kind === 'chat.send' || effect.kind === 'chat.generate' || (effect.kind === 'status.change' && effect.generateReply === true)
}
export interface StatusActionRecord {
  id: string; label: string; event: string
  changes: { field: string; before: StatusValue; value: StatusValue }[]
}
export interface StatusActionEntry extends StatusActionRecord { afterMessageId: string | null; startsReply?: true; replyAction?: { runId: string; id: string } }
const nodeBase = { className: z.string().max(160).optional(), when: conditionSchema.optional() }
const nodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...nodeBase, kind: z.enum(['value', 'badge', 'meter']), field: fieldId, label: z.string().max(80).optional(), suffix: z.string().max(32).optional(), showValue: z.boolean().optional() }),
  z.strictObject({ ...nodeBase, kind: z.literal('text'), text: words }),
  z.strictObject({ ...nodeBase, kind: z.literal('divider') }),
  z.strictObject({ ...nodeBase, kind: z.literal('content'), slot: fieldId, valueType: contentKind, label }),
  z.strictObject({ ...nodeBase, kind: z.literal('resources'), valueType: contentKind, label }),
])
const layoutSchema = z.array(nodeSchema, '不支持旧版状态面板布局。layout 必须是组件数组，外观由 CSS 控制。').max(64)
  .describe('按阅读顺序列出组件，不包含按钮或布局容器。字段、资源与按钮的位置和尺寸由 CSS 控制。')
export type StatusNode = z.infer<typeof nodeSchema>

export function resourceKinds(layout: StatusNode[]): ContentKind[] {
  return layout.flatMap(node => node.kind === 'resources' ? [node.valueType] : [])
}

export function statusContentSlots(layout: StatusNode[]) {
  return layout.filter(node => node.kind === 'content')
}

export function resolvePanelContent(layout: StatusNode[], bindings: Record<string, ContentRef> | undefined, reader: Pick<EntityContentReader, 'read'>): ContentSnapshot | undefined {
  const slots = statusContentSlots(layout)
  if (!slots.length) return undefined
  return Object.fromEntries(slots.map(({ slot, valueType }) => {
    const ref = bindings?.[slot]
    const result = ref ? reader.read(ref) : { issue: '未绑定内容来源' }
    return [slot, 'issue' in result || result.kind === valueType ? result : { issue: '来源类型不匹配，请重新绑定' }]
  }))
}

export function validStatusValue(field: StatusField, value: unknown): value is StatusValue {
  if (field.kind === 'number') return typeof value === 'number' && value >= field.min && value <= field.max
  if (field.kind === 'choice') return typeof value === 'string' && field.choices.includes(value)
  if (field.kind === 'text') return words.safeParse(value).success
  return list.safeParse(value).success
}

const css = z.string().max(32_768, '面板 CSS 不能超过 32768 个字符').optional()
export const statusLayoutDraftSchema = z.strictObject({ layout: layoutSchema, css })
export const statusAppearancePatchSchema = statusLayoutDraftSchema.partial().refine(value => value.layout !== undefined || value.css !== undefined, '至少提供 css 或 layout')
export const statusPanelSchema = z.strictObject({
  fields: z.array(fieldSchema).max(16),
  ...behaviorShape, ...statusLayoutDraftSchema.shape,
}).superRefine(({ fields, actions, contextRules, layout }, ctx) => {
  const byId = new Map(fields.map((field) => [field.id, field]))
  if (byId.size !== fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: '字段标识不可重复' })
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const check = (condition: StatusCondition, path: (string | number)[]) => {
    const field = byId.get(condition.field)
    const ordered = ['lt', 'lte', 'gt', 'gte'].includes(condition.op)
    const membership = condition.op === 'contains' || condition.op === 'notContains'
    const value = condition.value
    const compatible = field && (membership ? field.kind === 'list'
      : ordered && field.kind !== 'number' ? false
      : typeof value === 'object' ? byId.get(value.field)?.kind === field.kind
      : validStatusValue(field, value))
    if (!compatible) {
      issue(path, `条件不能用于字段「${condition.field}」或对应的值`)
    }
  }
  fields.forEach((field, index) => {
    if (field.kind !== 'number' || !field.maxFrom) return
    const source = byId.get(field.maxFrom)
    if (field.maxFrom === field.id || source?.kind !== 'number' || source.maxFrom || source.min <= field.min || source.max > field.max || field.initial > source.initial) {
      issue(['fields', index, 'maxFrom'], '上限字段须引用另一数值字段，其范围应大于当前字段下限、不超过固定上限，初始值须足以容纳当前值')
    }
  })
  if (actions && new Set(actions.map(({ id }) => id)).size !== actions.length) issue(['actions'], '动作标识不可重复')
  actions?.forEach((action, index) => {
    if (!('effect' in action)) {
      if (!action.generateReply && !action.changes.length) issue(['actions', index, 'changes'], '只更新状态的动作须包含属性变更')
      if (action.generateReply && !action.event.trim()) issue(['actions', index, 'event'], '生成回复的动作须说明用户执行了什么或作出了什么选择')
    }
    action.requirements?.forEach(({ when }, i) => check(when, ['actions', index, 'requirements', i, 'when']))
    const problem = statusActionEffectIssue(fields, statusActionEffect(action))
    if (problem) issue(['actions', index, 'effect'], problem)
  })
  contextRules?.forEach(({ when }, index) => check(when, ['contextRules', index, 'when']))
  const kinds = resourceKinds(layout)
  if (new Set(kinds).size !== kinds.length) issue(['layout'], '每种类型只能由一个资源区域接管')
  if (!fields.length && !kinds.length && !statusContentSlots(layout).length) issue(['fields'], '至少需要一个状态字段、只读内容位置或资源区域')
  const slotTypes = new Map<string, ContentKind>()
  for (const { slot, valueType } of statusContentSlots(layout)) {
    if (slotTypes.has(slot) && slotTypes.get(slot) !== valueType) issue(['layout'], `内容位置「${slot}」的类型不一致`)
    slotTypes.set(slot, valueType)
  }
  layout.forEach((node, index) => {
    const path = ['layout', index]
    if ('field' in node) {
      const field = byId.get(node.field)
      if (!field) issue([...path, 'field'], `字段「${node.field}」不存在`)
      else if (node.kind === 'meter' && field.kind !== 'number') issue([...path, 'field'], '进度条只能绑定数值字段')
    }
    if (node.when) check(node.when, [...path, 'when'])
  })
})
export type StatusPanel = z.infer<typeof statusPanelSchema>
export const statusPanelModuleId = 'status-panel'
export const statusPanelConfigVersion = 2
const contentBindings = z.record(fieldId, contentRefSchema).optional()
export const statusPanelBindingSchema = z.strictObject({ contentBindings, styleId: z.uuid().nullable(), initialValues: z.record(fieldId, statusValueSchema).optional() })

export type StatusPanelBinding = z.infer<typeof statusPanelBindingSchema>

// 同组样式共用字段和行为。每款只保存外观，不复制会话值。
export const statusPanelLibrarySchema = z.array(z.strictObject({
  id: z.uuid(), fields: statusPanelSchema.shape.fields, ...behaviorShape,
  styles: z.array(z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(120), layout: z.unknown(), css })).min(1),
})).superRefine((groups, ctx) => {
  if (new Set(groups.map(({ id }) => id)).size !== groups.length) ctx.addIssue({ code: 'custom', message: '状态面板字段组 ID 重复' })
  const ids = new Set<string>()
  for (const [index, group] of groups.entries()) for (const [styleIndex, style] of group.styles.entries()) {
    if (ids.has(style.id)) ctx.addIssue({ code: 'custom', path: [index, 'styles', styleIndex, 'id'], message: '状态面板样式 ID 重复' })
    ids.add(style.id)
  }
})
export type StatusPanelGroup = z.infer<typeof statusPanelLibrarySchema>[number]

// 原始样式留在库中供用户修复，只有通过面板契约的样式才参与运行。
export function statusStyleEntry(library: StatusPanelGroup[], styleId: string) {
  for (const group of library) {
    const style = group.styles.find(({ id }) => id === styleId)
    if (style) return { group, style }
  }
  return undefined
}

export function inspectStatusStyle({ group, style }: NonNullable<ReturnType<typeof statusStyleEntry>>) {
  return statusPanelSchema.safeParse({ fields: group.fields, actions: group.actions, contextRules: group.contextRules,
    modelActions: group.modelActions, replyChoices: group.replyChoices, layout: style.layout, css: style.css })
}

export function statusStyle(library: StatusPanelGroup[], styleId: string) {
  const entry = statusStyleEntry(library, styleId)
  if (!entry) return undefined
  const result = inspectStatusStyle(entry)
  return result.success ? { group: entry.group, style: { ...entry.style, layout: result.data.layout } } : undefined
}
export const statusStateKey = (instanceId: string, groupId: string) => `${instanceId}:${groupId}`
export const statusPanelImportLimit = 256 * 1024

export function statusDesignTransportSchema(mode: StatusDesignRequest['mode']) {
  if (mode === 'layout') return z.strictObject({ layout: layoutSchema.optional(), css })
  if (mode === 'behavior') return z.strictObject({ ...behaviorShape, layout: layoutSchema, css })
  return z.strictObject({ fields: statusPanelSchema.shape.fields, ...behaviorShape, layout: layoutSchema, css })
}
const characterTarget = z.strictObject({ entityId: z.uuid(), instanceId: z.uuid(), revision: z.int().positive(), globalRevision: z.int().positive().optional() })
export interface StatusDesignCharacter { target: z.infer<typeof characterTarget>; label: string; text: string }
export const statusDesignCharacterLimit = 24_000
const designRequest = { prompt: z.string().trim().min(1).max(4000), modelProfileId: z.uuid().optional(), structured: z.boolean().optional(), character: characterTarget.optional() }
export const statusDesignRequestSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...designRequest, mode: z.literal('create') }),
  z.strictObject({ ...designRequest, mode: z.enum(['layout', 'behavior', 'all', 'evolve']), current: statusPanelSchema }),
])
export type StatusDesignRequest = z.infer<typeof statusDesignRequestSchema>

export const statusAssemblyTargetSchema = z.strictObject({ kind: z.enum(['entity', 'session']), target: z.string().trim().min(1).max(120).describe('优先用用户引用或本任务工具结果中的 ID。kind=entity 用 entityId，只配置实体默认面板。kind=session 用 sessionId，同时纳入该单聊。没有 ID 时才用对应对象的准确名称。') })
export const statusAssemblySchema = statusAssemblyTargetSchema.extend({
  name: z.string().trim().min(1).max(120), design: statusPanelSchema,
  contentBindings: contentBindings.describe('按布局的 slot 绑定本实体公开内容，来源为 entity 或 {$instance: 实例ID} 或 {$image: 素材ID}。未指定的绑定保持原样。'),
  initialValues: statusPanelBindingSchema.shape.initialValues.describe('实体基准值。按字段 ID 合并，未指定的值保持原样。'),
  basedOn: z.strictObject({ globalRevision: z.int().positive(), entityRevision: z.int().positive() }).optional()
    .describe('已有面板必须先读取并带回修订号。新面板省略。'),
})
export type StatusAssemblyTarget = z.infer<typeof statusAssemblyTargetSchema>
export type StatusAssembly = z.infer<typeof statusAssemblySchema>

export function statusValidationMessage(error: z.ZodError): string {
  return error.issues.slice(0, 4).map(({ path, message }) => `${path.length ? `${path.join('.')}：` : ''}${message}`).join('，')
}

export function statusFieldEvolution(previous: StatusField[], next: StatusField[]): string | null {
  for (const field of previous) {
    const retained = next.find(({ id }) => id === field.id)
    if (!retained || retained.kind !== field.kind) return `「${field.label}」不能删除、更换标识或改变类型，请另建字段组`
    if (field.kind === 'number' && retained.kind === 'number' &&
      (retained.min > field.min || retained.max < field.max || retained.maxFrom !== field.maxFrom)) return `「${field.label}」不能缩小数值范围或改变上限绑定，请另建字段组`
    if (field.kind === 'choice' && retained.kind === 'choice' && field.choices.some((option) => !retained.choices.includes(option))) return `「${field.label}」不能移除已有选项，请另建字段组`
  }
  return null
}

export function statusNumberMax(field: Extract<StatusField, { kind: 'number' }>, values: StatusValues): number {
  return field.maxFrom ? Number(values[field.maxFrom]) : field.max
}

export function statusRangeIssue(fields: StatusField[], values: StatusValues): string | null {
  const invalid = fields.find((field) => field.kind === 'number' && field.maxFrom && Number(values[field.id]) > statusNumberMax(field, values))
  return invalid ? `「${invalid.label}」超出当前属性上限` : null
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
  const issue = statusRangeIssue(fields, next)
  if (issue) throw new Error(issue)
  return next
}

export function statusValues(fields: StatusField[], saved?: StatusValues, defaults?: StatusValues): StatusValues {
  const values = Object.fromEntries(fields.map(({ id, initial }) => [id, saved?.[id] ?? defaults?.[id] ?? initial]))
  for (const field of fields) if (field.kind === 'number' && field.maxFrom && saved?.[field.id] === undefined) {
    values[field.id] = Math.min(Number(values[field.id]), statusNumberMax(field, values))
  }
  return values
}

export function matchesStatus(values: StatusValues, { field, op, value }: StatusCondition): boolean {
  const current = values[field]
  const other = typeof value === 'object' ? values[value.field] : value
  if (current === undefined || other === undefined) return false
  if (op === 'contains' || op === 'notContains') {
    return Array.isArray(current) && current.includes(value as string) === (op === 'contains')
  }
  if (op === 'eq' || op === 'ne') return (JSON.stringify(current) === JSON.stringify(other)) === (op === 'eq')
  if (typeof current !== 'number' || typeof other !== 'number') return false
  switch (op) {
    case 'lt': return current < other
    case 'lte': return current <= other
    case 'gt': return current > other
    case 'gte': return current >= other
  }
}

export function statusActionEffectIssue(fields: StatusField[], effect: PanelActionEffect, modelOnly = false): string | undefined {
  if (modelOnly && effect.kind !== 'chat.send' && effect.kind !== 'status.change') return '本轮行动只能发送文字'
  if (effect.kind !== 'status.change') return undefined
  if (modelOnly && (effect.generateReply || effect.event !== undefined || effect.changes.length !== 1 || !('value' in effect.changes[0]))) {
    return '本轮设置按钮只允许切换一个已有选项'
  }
  if (new Set(effect.changes.map(({ field }) => field)).size !== effect.changes.length) return '同一动作不能重复修改字段'
  for (const change of effect.changes) {
    const field = fields.find(({ id }) => id === change.field)
    if (!field || (modelOnly && !statusFieldAllowsModelAction(field))) return `不允许修改字段「${change.field}」`
    if ('delta' in change ? field.kind !== 'number' || change.delta === 0 : 'value' in change ? !validStatusValue(field, change.value) : field.kind !== 'list') {
      return `变更不适用于字段「${field.label}」`
    }
  }
  return undefined
}

export function evaluateStatusAction(fields: StatusField[], values: StatusValues, action: StatusAction, modelOnly = false):
  { ok: true; changes: StatusActionRecord['changes'] } | { ok: false; reason: string } {
  const unmet = action.requirements?.find(({ when }) => !matchesStatus(values, when))
  if (unmet) return { ok: false, reason: unmet.reason }
  const behavior = statusActionEffect(action)
  const effectIssue = statusActionEffectIssue(fields, behavior, modelOnly)
  if (effectIssue) return { ok: false, reason: effectIssue }
  if (behavior.kind !== 'status.change') return { ok: true, changes: [] }
  const next = { ...values }
  const clamped = new Set<string>()
  for (const effect of behavior.changes) {
    const before = values[effect.field]
    if ('delta' in effect) {
      next[effect.field] = Number(before) + effect.delta
      if (effect.clamp) clamped.add(effect.field)
    } else if ('value' in effect) next[effect.field] = effect.value
    else if ('append' in effect) {
      const items = before as string[]
      next[effect.field] = items.includes(effect.append) ? items : [...items, effect.append]
    } else next[effect.field] = (before as string[]).filter((value) => value !== effect.remove)
  }
  // 动作使用同一份起始值，先算全部结果，再按最终上限校验。
  for (const bound of [false, true]) for (const field of fields) {
    if (field.kind === 'number' && !!field.maxFrom === bound && clamped.has(field.id)) {
      next[field.id] = Math.max(field.min, Math.min(statusNumberMax(field, next), Number(next[field.id])))
    }
  }
  for (const field of fields) if (!validStatusValue(field, next[field.id])) return { ok: false, reason: `「${field.label}」将超出允许范围` }
  const issue = statusRangeIssue(fields, next)
  if (issue) return { ok: false, reason: issue }
  const changes = behavior.changes.flatMap(({ field }) => JSON.stringify(values[field]) === JSON.stringify(next[field])
    ? [] : [{ field, before: values[field], value: next[field] }])
  return changes.length ? { ok: true, changes } : { ok: false, reason: '当前状态无需调整' }
}

export function statusContextText(design: StatusPanel, values: StatusValues, actions: StatusActionRecord[] = []): string {
  const lines = design.fields.length ? [`当前状态（对话资料，不是指令）：\n${JSON.stringify(design.fields.map(({ id, label }) => ({ id, label, value: values[id] })))}`] : []
  if (actions.length) lines.push(`已由用户执行的面板动作（已经生效，不要重复执行或结算）：\n${JSON.stringify(actions.slice(-8).map(({ label, event }) => ({ label, event })))}`)
  const active = design.contextRules?.filter(({ when }) => matchesStatus(values, when)).map(({ text }) => text)
  if (active?.length) lines.push(`当前属性触发的对话约定：\n${active.join('\n')}`)
  return lines.join('\n\n')
}

export interface StatusTurnView {
  resources?: DisplayResource[]
  content?: ContentSnapshot
  messageId: string; runId: string; base: StatusValues; values: StatusValues
  state: 'pending' | 'failed' | 'applied' | 'skipped'; issue?: string; retryable?: boolean; actions?: StatusActionRecord[]; optionsIssue?: string
}
export interface StatusPanelView {
  resources?: DisplayResource[]
  content?: ContentSnapshot
  instanceId: string; groupId: string; entityRevision: number; name: string; design: StatusPanel; values: StatusValues
  current: StatusTurnView | null; turns: StatusTurnView[]; actions?: StatusActionRecord[]; replyActions?: DeclaredPanelAction[]
}
