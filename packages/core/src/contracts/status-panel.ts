import { z } from 'zod'
import { checkSchema, inventorySchema, type InventoryChange } from './dice'
import type { ImageContent } from '@earendil-works/pi-ai'
import { contentRefSchema, type ContentKind, type ResourceSlot, type SlottedResource, type ContentDraft, type ContentRef, type ContentSnapshot, type EntityContentReader } from './entity-content'

import { parseStatusTemplate, fieldConditionSchema, statusConditionSchema as conditionSchema, statusContentSlots, statusIdentifier as fieldId, statusTemplateTagList, type StatusCondition } from './status-template'

export { describeStatusAutomaticResources, parseStatusTemplate, statusContentSlots, statusResourceAreas, statusResourcePresentation, resourceKinds, statusContentTag, type StatusCondition, type StatusTemplateNode } from './status-template'
const label = z.string().trim().min(1).max(80)
const textLimit = 600, itemLimit = 120, listLimit = 12
const words = z.string().max(textLimit)
const item = z.string().trim().min(1).max(itemLimit)
const list = z.array(item).max(listLimit)
const listFormat = `字符串数组，例如 ["事项一","事项二"]。最多 ${listLimit} 项，每项去掉首尾空白后为 1 至 ${itemLimit} 个字符`
const number = z.number().min(-1_000_000).max(1_000_000)
const common = { id: fieldId, label, model: z.boolean().describe('允许模型自动结算此字段。'),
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
// 兼容旧工具调用附带的引用，结算不再核对原文。
const evidence = z.string().max(200).optional()
export const statusProposalSchema = z.strictObject({ changes: z.array(z.union([
  statusChangesSchema.element.extend({ evidence }), z.strictObject({ field: fieldId, delta, evidence }),
])).max(16) })

const requirements = z.array(z.strictObject({ when: conditionSchema, reason: label })).max(8)
export const statusActionIdSchema = fieldId
const actionIdentity = { id: statusActionIdSchema, label }
const actionChanges = z.array(z.union([
  statusChangesSchema.element, z.strictObject({ field: fieldId, delta, clamp: z.boolean().optional() }),
  z.strictObject({ field: fieldId, append: item }), z.strictObject({ field: fieldId, remove: item }),
])).max(16)
const actionText = z.string().trim().min(1).max(4000)
const actionEvent = words.describe('记录点击后实际发生的事，不写待执行指令。')
const plainSend = z.strictObject({ kind: z.literal('chat.send'), text: actionText })
const sendEffect = plainSend.extend({ check: checkSchema.optional() })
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
  declaredActionSchema.extend({ requirements: requirements.optional(), openingOnly: z.boolean().optional() }),
  z.strictObject({ ...actionIdentity, requirements: requirements.optional(), event: actionEvent, generateReply: z.boolean().optional(), changes: actionChanges }),
])
const contextRuleSchema = z.strictObject({ when: fieldConditionSchema, text: words })
const behaviorShape = {
  actions: z.array(actionSchema).optional(), contextRules: z.array(contextRuleSchema).max(8).optional(),
  modelActions: z.array(effectKind).max(4).optional().describe('新设计只用 chat.send（开始下一轮）或 status.change（切换设置）。旧配置中的其他值不产生选项。'),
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

export function replyActionDeclarationSchema(allowed: ReplyActionKind[], withChecks = false) {
  const toggleEffect = z.strictObject({ kind: z.literal('status.change'),
    changes: z.tuple([z.strictObject({ field: fieldId, value: item })]),
  })
  const [first, ...other] = [withChecks ? sendEffect : plainSend, toggleEffect].filter(option => allowed.includes(option.shape.kind.value))
  if (!first) throw new Error('拟定选项至少需要一种已开放的行为')
  const effect = z.discriminatedUnion('kind', [first, ...other])
  return z.strictObject({ actions: z.array(z.strictObject({ ...actionIdentity, effect })).max(4)
    .refine(actions => new Set(actions.map(action => action.id)).size === actions.length, '按钮标识不可重复') })
}

const panelContent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), value: z.string().trim().min(1).max(4000) }),
  z.strictObject({ kind: z.literal('number'), value: z.number() }),
  z.strictObject({ kind: z.literal('boolean'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('list'), value: z.array(z.string().trim().min(1).max(400)).min(1).max(32) }),
])
export interface PanelCapabilities {
  withChecks?: boolean
  inventoryTarget?: string
  fields: StatusField[]
  protectedFields: string[]
  optionKinds?: ReplyActionKind[]
  slots?: readonly ResourceSlot[]
}
export const writableStatusField = (panel: PanelCapabilities, field: StatusField) => field.model && !panel.protectedFields.includes(field.id)
function panelUpdateShape(panel: PanelCapabilities) {
  const { optionKinds, slots } = panel
  const options = optionKinds?.length ? replyActionDeclarationSchema(optionKinds, panel.withChecks) : undefined
  const placement = slots?.length ? z.strictObject({
    slot: z.enum(slots.map(item => item.slot)),
    resourceId: z.uuid().optional().describe('可投递资源 ID。与 content 二选一。'),
    content: panelContent.optional().describe('仅直接投递文本、数值、是/否或列表，不改变状态。'),
  }).refine(item => (item.resourceId === undefined) !== (item.content === undefined), '请在 resourceId 和 content 中只填一项。') : undefined
  return {
    ...(panel.fields.some(field => writableStatusField(panel, field)) && { changes: statusProposalSchema.shape.changes.optional().describe(
      `每项用 field 指定字段 ID，value 和 delta 二选一。只有 number 能用 delta。value 按字段类型填写：number 用数字，choice 用 choices 中的原文，text 用最多 ${textLimit} 个字符的字符串，list 用${listFormat}。不要用换行分隔的字符串代替数组。`,
    ) }),
    ...(options && { actions: options.shape.actions.optional() }),
    ...(panel.inventoryTarget && { inventory: inventorySchema.optional() }),
    ...(placement && { placements: z.array(placement).optional() }),
  }
}
export function panelUpdateSchema(panel: PanelCapabilities) {
  return z.strictObject(panelUpdateShape(panel)).refine(proposal => Object.keys(proposal).length > 0, '请至少提交一项已开放的更新，没有变化时请传空数组。') as z.ZodType<PanelProposal>
}
export type PanelBatch = { updates: (PanelProposal & { panelId: string })[] }
export interface PanelTarget extends PanelCapabilities {
  instanceId: string; name: string; fixedActions?: string[]
}
export function panelBatchSchema(targets: readonly PanelTarget[]) {
  const variants = targets.map(t => z.strictObject({ panelId: z.literal(t.instanceId), ...panelUpdateShape(t) }))
  return z.strictObject({ updates: z.array(z.union(variants)).min(1).max(targets.length) }) as z.ZodType<PanelBatch>
}
export interface PanelPlacement { slot: string; resourceId?: string; content?: z.infer<typeof panelContent> }
export interface PanelProposal {
  inventory?: InventoryChange
  changes?: z.infer<typeof statusProposalSchema>['changes']
  actions?: DeclaredPanelAction[]
  placements?: PanelPlacement[]
}
export const panelToolName = 'update_panel'

export function panelUpdateInstructions(panel: PanelCapabilities) {
  const { fields, optionKinds, slots } = panel
  const writable = fields.filter(field => writableStatusField(panel, field))
  return [
    writable.length && `changes 只结算本轮确实发生的变化。遵守 rule，用 {field,value} 设值，明确增减量用 {field,delta}。不从含糊描写臆测数值。文本和列表描述当前状态，不累计历史。可写字段：${JSON.stringify(writable.map(field => ({ ...field, initial: undefined, modelAction: undefined })))}`,
    optionKinds?.length && `actions 只为回复末尾仍待用户决定的行动提供选项，最多四个。不要重复固定按钮或已发生的行动。chat.send 提交意图而不保证结果。允许类型：${optionKinds.join('、')}。`,
    panel.withChecks && optionKinds?.includes('chat.send') && '有风险的 chat.send 必须在 effect 内填写 check：ability 是六项属性之一，dc 是难度，goal 是行动目标，risk 是失败的具体后果。可选 skill 要与角色卡一致。damage 仅失败扣血，reward 仅成功收款，spend 和 consume 在尝试时扣除。不要替玩家掷骰或预先结算。普通行动省略 check。',
    panel.inventoryTarget && '本轮确实发生了检定以外的交易或借还物品时，用 inventory 提议记入角色卡。money 是本轮金钱增减量，add 和 remove 是实际收到和交出的物品名数组，每件写一次。不写余额、待支付的报酬或已结算的费用。由玩家确认后生效。',
    optionKinds?.includes('status.change') && `status.change 只能用一项 {field,value} 切换到另一已授权选项：${JSON.stringify(fields.filter(statusFieldAllowsModelAction).map(({ id, label, choices }) => ({ id, label, choices })))}`,
    slots?.length && `placements 用 {slot,resourceId} 或 {slot,content} 投递匹配类型的资源。不重复嵌入正文。可用位置：${JSON.stringify(slots)}`,
  ].filter(Boolean).join('\n')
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
export function resolvePanelContent(html: string, bindings: Record<string, ContentRef> | undefined, reader: Pick<EntityContentReader, 'read'>): ContentSnapshot | undefined {
  const slots = statusContentSlots(html)
  if (!slots.length) return undefined
  return Object.fromEntries(slots.map(({ slot, type }) => {
    const ref = bindings?.[slot]
    const result = ref ? reader.read(ref) : { issue: '未绑定内容来源' }
    return [slot, 'issue' in result || result.kind === type ? result : { issue: '来源类型不匹配，请重新绑定' }]
  }))
}

const fieldName = (field: StatusField) => `「${field.label}」（${field.id}）`

function valueType(value: unknown) {
  if (Array.isArray(value)) return '数组'
  if (value === null) return 'null'
  if (typeof value === 'string') return '字符串'
  if (typeof value === 'number') return '数字'
  if (typeof value === 'boolean') return '布尔值'
  return value === undefined ? 'undefined' : '对象'
}

export function statusValueIssue(field: StatusField, value: unknown): string | null {
  const name = fieldName(field)
  if (field.kind === 'number') {
    if (typeof value === 'number' && value >= field.min && value <= field.max) return null
    return `${name}：应为 ${field.min} 到 ${field.max} 之间的数字，实际收到${typeof value === 'number' ? ` ${value}` : valueType(value)}`
  }
  if (field.kind === 'choice') {
    if (typeof value === 'string' && field.choices.includes(value)) return null
    const reason = typeof value === 'string' ? '所填内容不在选项中' : `应为字符串，实际收到${valueType(value)}`
    return `${name}：${reason}。请填写以下选项之一：${JSON.stringify(field.choices)}`
  }
  if (field.kind === 'text') {
    if (typeof value !== 'string') return `${name}：应为字符串，实际收到${valueType(value)}`
    return value.length > textLimit ? `${name}：最多 ${textLimit} 个字符，实际 ${value.length} 个` : null
  }
  if (!Array.isArray(value)) return `${name}是列表字段，实际收到${valueType(value)}。请使用${listFormat}。`
  if (value.length > listLimit) return `${name}：列表最多 ${listLimit} 项，实际 ${value.length} 项`
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string') return `${name}：第 ${index + 1} 项应为字符串，实际收到${valueType(entry)}`
    const length = entry.trim().length
    if (!length) return `${name}：第 ${index + 1} 项不能为空或只含空白字符`
    if (length > itemLimit) return `${name}：第 ${index + 1} 项最多 ${itemLimit} 个字符，实际 ${length} 个`
  }
  return null
}

export function validStatusValue(field: StatusField, value: unknown): value is StatusValue {
  return statusValueIssue(field, value) === null
}

/** SDK 可能把 false 转成 0。先按原始类型检查可写字段，其余结构和权限仍由正式校验处理。 */
export function panelChangeInputIssue(panel: PanelCapabilities, raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || !('changes' in raw) || !Array.isArray(raw.changes)) return null
  for (const change of raw.changes as unknown[]) {
    if (!change || typeof change !== 'object' || !('field' in change)) continue
    const field = panel.fields.find(f => f.id === change.field)
    if (!field || !writableStatusField(panel, field)) continue
    if (('value' in change) === ('delta' in change)) return `${fieldName(field)}：value 和 delta 必须二选一`
    if ('value' in change) {
      const issue = statusValueIssue(field, change.value)
      if (issue) return issue
    } else if ('delta' in change) {
      if (field.kind !== 'number') return `${fieldName(field)}：只有数值字段可以用 delta 增减，请改用 value 设置完整值`
      if (typeof change.delta !== 'number') return `${fieldName(field)}：delta 应为数字，实际收到${valueType(change.delta)}`
    }
  }
  return null
}

const css = z.string().max(32_768, '面板 CSS 不能超过 32768 个字符').optional()
const htmlSchema = z.string('不支持旧版状态面板布局。请移除 layout 并提供 html 模板。')
  .trim().min(1, '请输入 HTML 模板').max(32_768, '面板 HTML 不能超过 32768 个字符')
  .describe('HTML 片段，用 panel-text、panel-meter、template panel-each 和 button panel-action 绑定数据与动作，布局由 HTML 和 CSS 定义。')
const statusAppearanceSchema = z.strictObject({ html: htmlSchema, css })
export const statusAppearancePatchSchema = statusAppearanceSchema.partial().refine(value => value.html !== undefined || value.css !== undefined, '至少提供 html 或 css')
export const statusPanelSchema = z.strictObject({
  fields: z.array(fieldSchema).max(16),
  ...behaviorShape, ...statusAppearanceSchema.shape,
}).superRefine(({ fields, actions, contextRules, html }, ctx) => {
  const byId = new Map(fields.map((field) => [field.id, field]))
  if (byId.size !== fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: '字段标识不可重复' })
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const template = parseStatusTemplate(html)
  const check = (condition: StatusCondition, path: (string | number)[]) => {
    if ('slot' in condition) {
      if (!template.bindings.some(n => n.kind === 'panel-content' && n.binding.slot === condition.slot && n.binding.type === 'number') ||
        (typeof condition.value === 'object' && byId.get(condition.value.field)?.kind !== 'number')) issue(path, '只读条件须引用数值位置，与数字或数值字段比较')
      return
    }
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
  for (const problem of template.issues) issue(['html'], problem)
  if (template.issues.length) return
  for (const { ref, kind } of template.fields) {
    const field = byId.get(ref)
    if (!field) issue(['html'], `字段「${ref}」不存在`)
    else if (kind && field.kind !== kind) issue(['html'], `字段「${ref}」必须是${kind === 'list' ? '列表' : '数值'}字段`)
  }
  const kinds = new Set<ContentKind>()
  const slotTypes = new Map<string, ContentKind>()
  const placements = new Set<string>()
  const actionSlots = new Set<string>()
  for (const node of template.bindings) {
    if (node.kind === 'panel-field') {
      const { ref, view } = node.binding
      const field = byId.get(ref)
      if (!field) issue(['html'], `字段「${ref}」不存在`)
      else if (view === 'meter' && field.kind !== 'number') issue(['html'], '进度条只能绑定数值字段')
    } else if (node.kind === 'panel-content') {
      const { slot, type } = node.binding
      if (slotTypes.has(slot) && slotTypes.get(slot) !== type) issue(['html'], `内容位置「${slot}」的类型不一致`)
      slotTypes.set(slot, type)
    } else if (node.kind === 'panel-resources') {
      const { slot, type } = node.binding
      if (slot !== undefined) {
        if (placements.has(slot)) issue(['html'], `投递位置「${slot}」不可重复`)
        placements.add(slot)
      } else {
        if (kinds.has(type)) issue(['html'], '每种类型只能由一个资源区域接管')
        kinds.add(type)
      }
    } else {
      if (actionSlots.has(node.binding.source)) issue(['html'], '固定按钮和本轮按钮各只能有一个插槽')
      actionSlots.add(node.binding.source)
    }
  }
  if (!fields.length && !kinds.size && !slotTypes.size && !placements.size) issue(['fields'], '至少需要一个状态字段、只读内容位置或资源区域')
  for (const condition of template.conditions) check(condition, ['html', 'data-when'])
})
export type StatusPanel = z.infer<typeof statusPanelSchema>
export const statusPanelAuthoringGuide = [
  '把面板当作一个小网页来设计：html 写结构和阅读顺序，css 写排版、主题和响应式。用 section、header、div、标题、列表、表格、details/summary 等 HTML 标签自由嵌套。details 加 open 表示默认展开。只写 HTML 片段，不写 html/head/body、style 属性、脚本、表单、外链或外部资源。装饰图片可用 CSS 的 data: URL。',
  `普通 HTML 标签仅限 ${statusTemplateTagList}。另外支持下述绑定标签。所有绑定都要显式闭合。新设计用原生元素绑定数据，自行写完整 CSS，应用不添加组件样式、按钮分组或图标。不要写表达式或把样例值写死。`,
  '用 <b panel-text="field.hp"></b> 输出字段 hp 的实际值。panel-text 元素须为空。field.hp.label 是标题，数值可取 .min 和 .max。列表逐项渲染：<ul><template panel-each="field.bag"><li panel-text="item"></li></template></ul>。数值进度条自己画：<div class="bar" panel-meter="hp"><i></i></div>，CSS 用 .bar i { display:block; width:var(--status-meter-percent); height:4px; background:currentColor }。',
  '固定动作：<nav><template panel-each="actions.fixed"><button panel-action><b panel-text="action.label"></b><small panel-text="action.description"></small></button></template></nav>。本轮选项把 actions.fixed 换成 actions.reply。各最多一处。循环仅展开子节点，不生成包装元素，不允许嵌套。每个动作循环内须有一个 button panel-action，不能写动作 ID。只在这里允许 button。固定动作在 actions 定义 id、label、effect，可附 requirements。',
  'action.description 是发送或预填文字、变更说明或不可用原因，action.reason 只在不可用时有值，action.kind 是行为类型。请显示真实标签和本轮选项的说明，用 [data-generate-reply] 标出生成回复的动作，用 [aria-disabled="true"] 区分不可用动作。按钮数量和文案长度会变，说明应可换行。',
  '根据面板用途决定收纳哪些来源。自动接管用 <panel-resources type="image" label="会话插画" sources="reply"><figure><panel-value></panel-value><figcaption panel-text="resource.label"></figcaption></figure></panel-resources>，每种类型最多一处。sources 是空格分隔的来源列表：reply 是会话产出，module 是模块公开内容，avatar、portrait、background、library 分别是实体头像、立绘、氛围背景、图片素材（仅 image），name 是实体名称（仅 text）。例如 sources="portrait reply" 收立绘和会话插画，不收头像或背景。只有需要全部同类来源时才写 sources="all"。旧标记省略 sources 等同于 all。只调整外观时保留原有接管范围。不要用 CSS 隐藏不想接管的资源，未接管的产出留在原消息。',
  '绑定单个来源用 <panel-content slot="portrait" type="image" label="立绘"><panel-value></panel-value></panel-content>，在实体中选择来源。让正文模型逐项决定是否投递时，用 <panel-resources slot="scene_art" type="image" label="场景图"><panel-value></panel-value></panel-resources>。需要模型生成语音再投递时，用带 slot 的 type="audio" 区域。回复结束后自动配的语音用自动接管。有 slot 的资源区域不允许 sources，可以有多个同类型的位置，投递位置 ID 在面板内不能重复。两种标记都必须提供非空 label（最多 80 字符）。slot 须符合 ^[a-z][a-z0-9_]{0,31}$，不得使用保留名称。type 可为 text、image、audio、number、boolean、list。panel-content 还可用 rows 显示数据表所选列的第一页，内部用 panel-value。数值位置可用于 data-when 或固定动作 requirements，例如 {"slot":"balance","op":"gte","value":{"field":"cost"}}，不能用于 contextRules。纯资料面板可用 fields:[]，但须有内容或资源标记。',
  'panel-content 展开一次，panel-resources 按资源逐项展开，内部用一个空的 panel-value 输出实际内容，或者对列表用 <template panel-each="resource.items"><li panel-text="item"></li></template>。把 class 放在普通元素上。媒体由应用提供图片查看按钮和音频播放器，外观用 CSS 设置。',
  `任何元素都可用 data-when 属性按当前字段值条件渲染，例如 data-when='{"field":"energy","op":"lte","value":2}'，CSS 可用 :has() 感知它是否出现。op 为 eq/ne/lt/lte/gt/gte（大小比较只用于数值），列表用 contains/notContains。value 可用常量或 {"field":"另一个字段ID"}。`,
  'CSS 中 [data-layout-root] 是模板根，[data-field] 是字段（数值与选项有 data-value），[data-action="动作ID"] 是按钮。@container status-panel 可按面板宽度调整。主题变量有 --status-canvas、--status-ink、--status-muted、--status-line、--status-accent，html[data-theme] 可区分明暗。',
  '只改旧模板样式时保留原空标签：panel-field、panel-actions、panel-content、panel-resources。旧按钮区 [data-kind="actions"] 和 [data-kind="reply-actions"] 内的 .status-action-list 才是 [data-action-item] 的直接父级。改用新绑定会停用整张面板的旧组件样式，须一并改写布局和 CSS。',
  '固定动作的 chat.send 发送文字，chat.draft 预填草稿，chat.generate 直接生成，status.change 保存 changes，可加 generateReply:true。modelActions 只开放 chat.send（把行动意图送入下一轮）或 status.change（切换设置）。已发生的行为不出确认按钮。',
  '字段的 model 决定是否自动结算。modelAction 仅用于非剧情的 choice 设置字段，明确设为 true 才能切换，不继承 model。编辑已有字段时，省略 modelAction 保留原有授权。',
].join('\n')

export const statusPanelAuthoringExample = {
  fields: [{ id: 'progress', label: '进度', kind: 'number', min: 0, max: 100, initial: 0, model: false }],
  html: '<header>项目进度 <b panel-text="field.progress"></b>%</header><div class="bar" panel-meter="progress"><i></i></div>\n<nav><template panel-each="actions.fixed"><button panel-action><strong panel-text="action.label"></strong><small panel-text="action.description"></small></button></template></nav>',
  css: '[data-layout-root]{font:14px/1.5 var(--font-sans);color:var(--status-ink);overflow-wrap:anywhere}.bar{background:var(--status-line);margin:8px 0}.bar i{display:block;height:5px;width:var(--status-meter-percent);background:var(--status-accent)}nav,button{display:grid;gap:4px}button{padding:8px;text-align:start;color:inherit;background:var(--status-canvas);border:1px solid var(--status-line);font:inherit}button[data-generate-reply] strong::before{content:"✦ "}button[aria-disabled=true]{opacity:.6}',
  actions: [{ id: 'next_item', label: '查看下一项', effect: { kind: 'chat.send', text: '请介绍下一项。' } }],
} satisfies StatusPanel

export const statusPanelModuleId = 'status-panel'
export const statusPanelConfigVersion = 2
const contentBindings = z.record(fieldId, contentRefSchema).optional()
export const panelUpdateModeSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('tool') }),
  z.strictObject({ mode: z.literal('external'), model: z.uuid().nullable().describe('全局模型配置 ID，null 跟随本轮发言模型。') }),
])
export type PanelUpdateMode = z.infer<typeof panelUpdateModeSchema>
export const statusPanelBindingSchema = z.strictObject({ contentBindings, memberFields: z.array(fieldId).optional(), styleId: z.uuid().nullable(), initialValues: z.record(fieldId, statusValueSchema).optional(), update: panelUpdateModeSchema.optional() })

/** 旧装配未存调用方式。只投递资源的面板不应因升级多发请求。 */
export function panelUpdateMode(binding: StatusPanelBinding, group?: Pick<StatusPanel, 'fields' | 'modelActions' | 'replyChoices'>): PanelUpdateMode {
  if (binding.update) return binding.update
  return group && (group.fields.some(field => field.model) || availableReplyActions(group).length)
    ? { mode: 'external', model: null } : { mode: 'tool' }
}

export type StatusPanelBinding = z.infer<typeof statusPanelBindingSchema>

/** 旧场景只有一块公共面板，按成员保存的字段原先挂在场景上。 */
export function sceneMemberFields(instance: { config: Record<string, unknown> }, options?: { memberFields?: string[] }) {
  return statusPanelBindingSchema.safeParse(instance.config).data?.memberFields ?? options?.memberFields ?? []
}
export function isMemberStatusField(draft: ContentDraft, ref: ContentRef, legacy?: string[]) {
  const { source } = ref
  if (!legacy || source === 'entity' || !('$instance' in source)) return false
  const panel = draft.instances.find(i => i.instanceId === source.$instance && i.moduleId === statusPanelModuleId)
  return !!panel && sceneMemberFields(panel, { memberFields: legacy }).some(id => ref.key.endsWith(`:${id}`))
}

const styleIdentity = { id: z.uuid(), name: z.string().trim().min(1).max(120) }
// 旧 layout 只作为待修复的原始数据留在磁盘，不进入运行时契约。
const libraryStyle = z.strictObject({ ...styleIdentity, html: z.unknown().optional(), css, layout: z.unknown().optional() })
const libraryGroup = z.strictObject({
  id: z.uuid(), fields: statusPanelSchema.shape.fields, ...behaviorShape, styles: z.array(libraryStyle).min(1),
})
// 磁盘可以保留旧样式供修复，配置指南只展示允许写入的格式。
export const statusPanelLibraryAuthoringSchema = z.array(libraryGroup.extend({
  styles: z.array(z.strictObject({ ...styleIdentity, ...statusAppearanceSchema.shape })).min(1),
}))
export const statusPanelLibrarySchema = z.array(libraryGroup).superRefine((groups, ctx) => {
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

export function statusStyleSource({ group, style }: NonNullable<ReturnType<typeof statusStyleEntry>>) {
  const appearance = Object.fromEntries(Object.entries(style).filter(([key]) => key !== 'id' && key !== 'name'))
  return { fields: group.fields, actions: group.actions, contextRules: group.contextRules,
    modelActions: group.modelActions, replyChoices: group.replyChoices, ...appearance }
}

export function inspectStatusStyle(entry: NonNullable<ReturnType<typeof statusStyleEntry>>) {
  return statusPanelSchema.safeParse(statusStyleSource(entry))
}

export function statusStyle(library: StatusPanelGroup[], styleId: string) {
  const entry = statusStyleEntry(library, styleId)
  if (!entry) return undefined
  const result = inspectStatusStyle(entry)
  return result.success ? { group: entry.group, style: { ...entry.style, html: result.data.html } } : undefined
}
export const statusStateKey = (instanceId: string, groupId: string) => `${instanceId}:${groupId}`
export const statusPanelImportLimit = 256 * 1024

export function statusDesignTransportSchema(mode: StatusDesignRequest['mode']) {
  if (mode === 'appearance') return statusAppearanceSchema.partial()
  const appearance = mode === 'create' ? statusAppearanceSchema.shape : statusAppearanceSchema.partial().shape
  if (mode === 'behavior') return z.strictObject({ ...behaviorShape, ...appearance })
  return z.strictObject({ fields: statusPanelSchema.shape.fields, ...behaviorShape, ...appearance })
}
const characterTarget = z.strictObject({ entityId: z.uuid(), instanceId: z.uuid(), revision: z.int().positive(), globalRevision: z.int().positive().optional() })
export interface StatusDesignCharacter { target: z.infer<typeof characterTarget>; label: string; text: string }
export const statusDesignCharacterLimit = 24_000
export interface StatusPreviewSurface { width: number; height: number; visibleHeight: number; overflowPixels: number; x: number; y: number }
export type StatusPreviewTheme = 'light' | 'dark'
export interface StatusPreviewFeedback {
  surfaces: Omit<StatusPreviewSurface, 'x' | 'y'>[]; images: ImageContent[]
  /** 已绑定面板的实际渲染输入，仅供本机保留草稿，不随截图发送。 */
  design?: StatusPanel
}
export type RenderStatusPreview = (design: StatusPanel, theme: StatusPreviewTheme, images: boolean, signal: AbortSignal) => Promise<StatusPreviewFeedback>
const designRequest = { preview: z.strictObject({ theme: z.enum(['light', 'dark']), input: z.enum(['auto', 'metrics', 'images']) }).optional(), prompt: z.string().trim().min(1).max(4000), modelProfileId: z.uuid().optional(), structured: z.boolean().optional(), character: characterTarget.optional() }
export const statusDesignRequestSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...designRequest, mode: z.literal('create') }),
  z.strictObject({ ...designRequest, mode: z.enum(['appearance', 'behavior', 'all', 'evolve']), current: statusPanelSchema }),
])
export type StatusDesignRequest = z.infer<typeof statusDesignRequestSchema>

export const statusAssemblyTargetSchema = z.strictObject({ instanceId: z.uuid().optional().describe('多块面板时指定要读取或修改的实例 ID。'), kind: z.enum(['entity', 'session']).describe('entity 指实体，session 仅指单聊。多人会话请使用目标成员的实体 ID。'), target: z.string().trim().min(1).max(120).describe('优先用用户引用或本任务工具结果中的 ID。kind=entity 用 entityId，只配置实体默认面板。kind=session 用 sessionId，同时纳入该单聊。没有 ID 时才用对应对象的准确名称。') })
const draftId = z.uuid().optional().describe('本会话本成员预览返回的草稿 ID，与 design 二选一。')
const exactlyOneDesign = ({ design, draftId }: { design?: StatusPanel; draftId?: string }) => (design === undefined) !== (draftId === undefined)
const designChoice = '请在 design 和 draftId 中只提供一项。'
export const statusAssemblySchema = statusAssemblyTargetSchema.extend({
  create: z.literal(true).optional().describe('追加独立面板时传 true，不传 instanceId。'),
  name: z.string().trim().min(1).max(120), draftId,
  design: statusPanelSchema.optional().describe(`不传 draftId 时须提供完整的 fields 和 html。修改时，省略 actions、contextRules、modelActions、replyChoices 或 css 会沿用当前值。传 [] 清空对应的动作或联动数组，传 css:"" 清空样式表。停用本轮选项传 modelActions:[]，同时覆盖旧版 replyChoices 的许可。按 draftId 装配时，若沿用现有配置会改变草稿，请把需保留或清空的配置写进草稿重新预览。
基于原草稿调整：preview_status_panel({source:{kind:"draft",draftId,patch:{css:"..."}}})。patch 按 design 顶层字段替换，数组须完整提供。装配时使用最新预览返回的 draftId，不传 patch。
${statusPanelAuthoringGuide}
完整示例：${JSON.stringify(statusPanelAuthoringExample)}`),
  contentBindings: contentBindings.describe('按 HTML 中 panel-content 的 slot 绑定本实体公开内容，来源为 entity 或 {$instance: 实例ID} 或 {$image: 素材ID}。按 slot 合并，省略或传 {} 不删除已有键。要解除绑定，用 inspect_status_panel 返回的 instanceId，通过 update_app_settings 移除 instances / instanceId / config / contentBindings / slot。'),
  initialValues: statusPanelBindingSchema.shape.initialValues.describe('实体基准值。按字段 ID 合并，省略或传 {} 不删除已有键。要恢复字段定义的默认初值，用 inspect_status_panel 返回的 instanceId，通过 update_app_settings 移除 instances / instanceId / config / initialValues / 字段 ID。'),
  basedOn: z.strictObject({ globalRevision: z.int().positive(), entityRevision: z.int().positive() }).optional()
    .describe('已有面板必须先读取并带回修订号。新面板省略。'),
}).refine(exactlyOneDesign, designChoice)
export type StatusAssemblyTarget = z.infer<typeof statusAssemblyTargetSchema>
// 工具在进入审批前解析草稿引用。运行时始终收到完整设计，同时保留引用以核验合并结果。
export type StatusAssembly = z.infer<typeof statusAssemblySchema> & { design: StatusPanel }

export const statusPreviewSchema = z.strictObject({
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('draft'), draftId,
      design: statusPanelSchema.optional().describe('完整草稿，字段格式与 assemble_status_panel 的 design 一致。按提交内容渲染，不合并已保存的 CSS、动作或其他设置。修改已有面板时，请把预期沿用的配置放进草稿。'),
      patch: z.strictObject(statusPanelSchema.shape).partial().optional(),
    }).refine(exactlyOneDesign, designChoice).refine(source => !source.patch || !!source.draftId, 'patch 只能与 draftId 一起使用。'),
    statusAssemblyTargetSchema.extend({ target: statusAssemblyTargetSchema.shape.target.describe('用户指定的实体 ID 或单聊 ID。没有 ID 时使用准确名称。') }),
  ]),
  theme: z.enum(['light', 'dark']).optional().describe('预览主题，省略时使用当前应用主题。'),
})
export interface StatusPreviewRequest { source: StatusAssemblyTarget | { kind: 'draft'; design: StatusPanel }; theme?: StatusPreviewTheme }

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
  for (const field of fields) {
    if (field.kind !== 'number' || !field.maxFrom) continue
    const max = statusNumberMax(field, values)
    if (Number(values[field.id]) > max) return `${fieldName(field)}：${values[field.id]} 超出当前属性上限 ${max}（由 ${field.maxFrom} 决定）`
  }
  return null
}

export function applyStatusChanges(fields: StatusField[], base: StatusValues, changes: StatusChanges, allowed: (field: StatusField) => boolean): StatusValues {
  const next = { ...base }
  const seen = new Set<string>()
  for (const { field: key, value } of changes) {
    const field = fields.find(({ id }) => id === key)
    if (!field) throw new Error(`当前面板不存在字段「${key}」，请核对字段 ID`)
    if (!allowed(field)) throw new Error(`本轮不允许修改字段${fieldName(field)}，请只提交可写字段`)
    if (seen.has(key)) throw new Error(`同一批不能重复修改${fieldName(field)}，请合并为一项变更`)
    const issue = statusValueIssue(field, value)
    if (issue) throw new Error(issue)
    if (JSON.stringify(next[key]) === JSON.stringify(value)) continue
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

export function matchesStatus(values: StatusValues, condition: StatusCondition, sources?: ContentSnapshot): boolean {
  const { op, value } = condition
  const source = 'slot' in condition ? sources?.[condition.slot] : undefined
  const current = 'field' in condition ? values[condition.field] : source && 'kind' in source && source.kind === 'number' ? source.value : undefined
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
    if ('value' in change) {
      const issue = statusValueIssue(field, change.value)
      if (issue) return issue
    } else if ('delta' in change) {
      if (field.kind !== 'number') return `${fieldName(field)}：只有数值字段可以用 delta 增减`
      if (!change.delta) return `${fieldName(field)}：动作的 delta 不能为 0`
    } else if (field.kind !== 'list') return `${fieldName(field)}：只有列表字段可以用 append 或 remove 增删项目`
  }
  return undefined
}

export function evaluateStatusAction(fields: StatusField[], values: StatusValues, action: StatusAction, modelOnly = false, sources?: ContentSnapshot):
  { ok: true; changes: StatusActionRecord['changes'] } | { ok: false; reason: string } {
  const unmet = action.requirements?.find(({ when }) => !matchesStatus(values, when, sources))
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
  for (const field of fields) {
    const reason = statusValueIssue(field, next[field.id])
    if (reason) return { ok: false, reason }
  }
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
  resources?: SlottedResource[]
  content?: ContentSnapshot
  messageId: string; runId: string; base: StatusValues; values: StatusValues
  state: 'pending' | 'failed' | 'applied' | 'skipped'; issue?: string; previousIssues?: string[]; retryable?: boolean; actions?: StatusActionRecord[]; optionsIssue?: string
}
export interface StatusPanelView {
  previousTurn?: Pick<StatusTurnView, 'state' | 'issue'>
  memberId?: string
  hasMemberFields?: boolean
  resources?: SlottedResource[]
  content?: ContentSnapshot
  instanceId: string; groupId: string; entityRevision: number; name: string; label: string; design: StatusPanel; values: StatusValues
  current: StatusTurnView | null; turns: StatusTurnView[]; actions?: StatusActionRecord[]; replyActions?: DeclaredPanelAction[]
}
