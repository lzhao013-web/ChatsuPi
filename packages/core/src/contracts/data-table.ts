import { z } from 'zod'

export const tableIdentity = { moduleId: 'data-table', version: '1.0.0', configVersion: 1 } as const
const key = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .refine(s => !Object.hasOwn(Object.prototype, s))
const label = z.string().trim().min(1).max(80)
export const cellSchema = z.union([z.string().max(8192), z.number().finite(), z.boolean()])
export type Cell = z.infer<typeof cellSchema>
export const cellsSchema = z.record(key, cellSchema)
export type Cells = z.infer<typeof cellsSchema>
export const fieldKinds = { text: '文本', integer: '整数', decimal: '定点数', boolean: '是 / 否', choice: '单选', date: '日期' }
export const viewKinds = { rows: '记录', list: '文本列表', count: '计数', sum: '求和', exists: '是否存在' }
export const writeModes = { direct: '独立登记', reply: '随回复采用' }
export const tableScopes = { session: '每段会话独立', entity: '该实体跨会话共用', scene: '本场景共用', member: '场景内每位成员各一份' }
const field = z.strictObject({
  id: key,
  name: label,
  kind: z.enum(Object.keys(fieldKinds) as (keyof typeof fieldKinds)[]),
  required: z.boolean().optional(),
  unique: z.boolean().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  places: z.int().min(0).max(6).optional(),
  options: z.array(label).optional(),
  initial: cellSchema.optional(),
})
export type TableField = z.infer<typeof field>
const condition = z.strictObject({ field: key, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte']), value: cellSchema })
const named = { id: key, name: label, model: z.boolean(), members: z.array(z.uuid()).optional(), where: z.array(condition) }
const view = z.strictObject({
  ...named,
  kind: z.enum(['rows', 'list', 'count', 'sum', 'exists']),
  fields: z.array(key),
  order: key.optional(),
  descending: z.boolean().optional(),
  limit: z.int().min(1).max(100).optional(),
  publish: z.boolean(),
  material: z.boolean().optional(),
})
export const actionKinds = { create: '新增记录', update: '修改记录', archive: '归档记录' }
const action = z.strictObject({
  ...named,
  kind: z.enum(['create', 'update', 'archive']),
  mode: z.enum(['direct', 'reply']),
  changes: z.array(z.strictObject({ field: key, op: z.enum(['set', 'add', 'subtract']), value: cellSchema.optional() })),
})
export type TableView = z.infer<typeof view>
export type TableAction = z.infer<typeof action>
export type TableCondition = z.infer<typeof condition>
export interface TableRow {
  id: string
  revision: string
  values: Cells
  archived: boolean
  source: string
}
export interface TablePage {
  rows: TableRow[]
  total: number
  revision: number
}
export const numericField = (f: TableField) => f.kind === 'integer' || f.kind === 'decimal'
export const scaleOf = (f: TableField) => (f.kind === 'decimal' ? 10 ** (f.places ?? 2) : 1)
export function cellIssue(f: TableField, v: Cell): string | undefined {
  if (numericField(f)) {
    const scale = scaleOf(f)
    if (typeof v !== 'number' || !Number.isSafeInteger(Math.round(v * scale)) || Math.round(v * scale) / scale !== v)
      return `请填写${f.kind === 'integer' ? '整数' : `最多 ${f.places ?? 2} 位小数的数字`}`
    if (f.min !== undefined && v < f.min) return `不能小于 ${f.min}`
    if (f.max !== undefined && v > f.max) return `不能大于 ${f.max}`
  } else if (f.kind === 'boolean' ? typeof v !== 'boolean' : typeof v !== 'string') return '值的类型不符'
  else if (f.kind === 'choice' && !f.options?.includes(String(v))) return '请使用已有选项'
  else if (f.kind === 'date' && !z.iso.date().safeParse(v).success) return '请填写有效日期'
  if (f.required && typeof v === 'string' && !v.trim()) return '不能为空'
}
export function rowIssue(fields: TableField[], values: Cells): string | undefined {
  if (Object.keys(values).some(k => !fields.some(f => f.id === k))) return '记录中包含未知字段'
  for (const f of fields) {
    const value = values[f.id]
    const problem = value === undefined ? f.required && '必填' : cellIssue(f, value)
    if (problem) return `「${f.name}」${problem}`
  }
}
export const initialCells = (fields: TableField[]): Cells =>
  Object.fromEntries(fields.flatMap(f => (f.initial === undefined ? [] : [[f.id, f.initial]])))
export const tableSchema = z
  .strictObject({
    scope: z.enum(['session', 'entity', 'scene', 'member']),
    fields: z.array(field).min(1).max(64),
    initial: z.array(cellsSchema),
    views: z.array(view),
    actions: z.array(action),
  })
  .superRefine(({ fields, initial, views, actions }, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    for (const items of [fields, views, actions])
      if (new Set(items.map(i => i.id)).size !== items.length || new Set(items.map(i => i.name)).size !== items.length)
        fail('字段、视图或操作的名称和标识不能在同组内重复')
    const byId = new Map(fields.map(f => [f.id, f]))
    for (const f of fields) {
      if (f.kind === 'choice' && (!f.options?.length || new Set(f.options).size !== f.options.length)) fail(`「${f.name}」需要不重复的选项`)
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) fail(`「${f.name}」最小值超过最大值`)
      if (f.initial !== undefined && cellIssue(f, f.initial)) fail(`「${f.name}」默认值无效`)
      if (f.unique) {
        const values = initial.map(row => row[f.id]).filter(v => v !== undefined)
        if (new Set(values).size !== values.length) fail(`初始记录中「${f.name}」重复`)
      }
    }
    for (const row of initial) {
      const issue = rowIssue(fields, row)
      if (issue) fail(issue)
    }
    for (const item of [...views, ...actions])
      for (const test of item.where) {
        const f = byId.get(test.field)
        if (!f || cellIssue(f, test.value)) fail(`「${item.name}」的条件无效`)
      }
    for (const v of views) {
      if (v.fields.some(id => !byId.has(id)) || (v.order && !byId.has(v.order))) fail(`「${v.name}」引用的字段不存在`)
      if ((v.kind === 'list' || v.kind === 'rows') && !v.fields.length) fail(`「${v.name}」至少选择一列`)
      if (v.kind === 'sum' && (v.fields.length !== 1 || !fields.some(f => f.id === v.fields[0] && numericField(f))))
        fail(`「${v.name}」请选择一个数值字段求和`)
      if (v.kind === 'rows' && v.material) fail('记录表格仅供本机引用，请用文本列表或汇总提供模型材料')
    }
    for (const a of actions) {
      if (a.kind === 'create' && a.where.length) fail('新增操作不能筛选已有记录')
      if (a.kind === 'create')
        for (const f of fields) {
          if (f.required && f.initial === undefined && !a.changes.some(c => c.field === f.id))
            fail(`「${a.name}」没有为必填字段「${f.name}」提供值`)
        }
      if (a.kind === 'archive' ? a.changes.length : !a.changes.length) fail(`请检查「${a.name}」的变更字段`)
      if (new Set(a.changes.map(c => c.field)).size !== a.changes.length) fail(`「${a.name}」不能重复修改同一列`)
      for (const c of a.changes) {
        const f = byId.get(c.field)
        if (
          !f ||
          (c.op !== 'set' && (!numericField(f) || (a.kind === 'create' && f.initial === undefined))) ||
          (c.value !== undefined &&
            (c.op === 'set'
              ? cellIssue(f, c.value)
              : typeof c.value !== 'number' || c.value <= 0 || cellIssue({ ...f, min: undefined, max: undefined }, c.value)))
        )
          fail(`「${a.name}」的变更无效`)
      }
    }
  })
export type TableConfig = z.infer<typeof tableSchema>
export const matchesTableRow = (row: Cells, filters: TableCondition[]) =>
  filters.every(({ field, op, value }) => {
    const actual = row[field]
    if (actual === undefined) return false
    switch (op) {
      case 'eq':
        return actual === value
      case 'ne':
        return actual !== value
      case 'gt':
        return actual > value
      case 'gte':
        return actual >= value
      case 'lt':
        return actual < value
      case 'lte':
        return actual <= value
    }
  })

/** 不接受调用者传来的整行结果。固定字段、默认值和增减量由操作定义决定。 */
export function applyTableAction(config: TableConfig, action: TableAction, args: Cells, row?: Pick<TableRow, 'values' | 'archived'>): Cells {
  if (action.kind !== 'create' && (!row || row.archived || !matchesTableRow(row.values, action.where)))
    throw new Error('记录不可用或不满足操作条件')
  const values = row ? { ...row.values } : initialCells(config.fields)
  const unused = new Set(Object.keys(args))
  for (const change of action.changes) {
    const f = config.fields.find(f => f.id === change.field)!
    const value = change.value ?? args[f.id]
    if (change.value === undefined) unused.delete(f.id)
    if (value === undefined) throw new Error(`请提供「${f.name}」`)
    if (change.op === 'set') values[f.id] = value
    else {
      const old = values[f.id],
        scale = scaleOf(f)
      if (typeof old !== 'number' || typeof value !== 'number' || value <= 0 || cellIssue({ ...f, min: undefined, max: undefined }, value))
        throw new Error(`「${f.name}」需有原值，增减量须为有效正数`)
      values[f.id] = (Math.round(old * scale) + (change.op === 'add' ? 1 : -1) * Math.round(value * scale)) / scale
    }
  }
  if (unused.size) throw new Error('不能提交操作未开放的字段')
  const issue = rowIssue(config.fields, values)
  if (issue) throw new Error(issue)
  return values
}
