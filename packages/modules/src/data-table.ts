import type { ModuleDefinition } from '@chatsupi/core/modules'
import { tableIdentity, tableSchema, type TableConfig, type TableView } from '@chatsupi/core/data-table'

function records(fields: string[]): TableView {
  return { id: 'records', name: '当前记录', kind: 'rows', fields, where: [], model: false, publish: false }
}
const blank: TableConfig = {
  scope: 'session',
  fields: [{ id: 'name', name: '名称', kind: 'text', required: true }],
  initial: [],
  views: [records(['name']), { id: 'count', name: '记录数', kind: 'count', where: [], fields: [], publish: true, model: false }],
  actions: [],
}
const bag: TableConfig = {
  ...blank,
  fields: [
    { id: 'name', name: '物品', kind: 'text', required: true, unique: true },
    { id: 'quantity', name: '数量', kind: 'integer', min: 0, required: true, initial: 1 },
  ],
  views: [
    records(['name', 'quantity']),
    { id: 'stock', name: '库存总数', kind: 'sum', fields: ['quantity'], where: [], model: false, publish: true },
    {
      id: 'items',
      name: '随身物品',
      kind: 'list',
      fields: ['name', 'quantity'],
      where: [{ field: 'quantity', op: 'gt', value: 0 }],
      limit: 20,
      model: false,
      publish: true,
    },
  ],
  actions: [
    {
      id: 'new',
      name: '获得新物品',
      kind: 'create',
      mode: 'reply',
      model: false,
      where: [],
      changes: [
        { field: 'name', op: 'set' },
        { field: 'quantity', op: 'set' },
      ],
    },
    { id: 'add', name: '补充物品', kind: 'update', mode: 'reply', model: false, where: [], changes: [{ field: 'quantity', op: 'add' }] },
    { id: 'use', name: '消耗物品', kind: 'update', mode: 'direct', model: false, where: [], changes: [{ field: 'quantity', op: 'subtract' }] },
  ],
}
const active = { field: 'status', op: 'eq', value: '执行中' } as const
const tasks: TableConfig = {
  ...blank,
  fields: [
    { id: 'number', name: '编号', kind: 'text', required: true, unique: true },
    ...blank.fields,
    { id: 'day', name: '截止日', kind: 'integer', required: true, min: 1 },
    { id: 'status', name: '进度', kind: 'choice', required: true, options: ['执行中', '待验收', '已验收'], initial: '执行中' },
    { id: 'result', name: '行动结果', kind: 'text' },
  ],
  views: [
    records(['number', 'name', 'day', 'status', 'result']),
    { id: 'active', name: '在办数', kind: 'count', fields: [], where: [active], model: false, publish: true },
    {
      id: 'due',
      name: '最近到期的三单',
      kind: 'list',
      fields: ['number', 'name', 'day'],
      where: [active],
      order: 'day',
      limit: 3,
      model: false,
      publish: true,
    },
  ],
  actions: [
    {
      id: 'take',
      name: '接单',
      kind: 'create',
      mode: 'direct',
      model: false,
      where: [],
      changes: [
        { field: 'number', op: 'set' },
        { field: 'name', op: 'set' },
        { field: 'day', op: 'set' },
      ],
    },
    {
      id: 'submit',
      name: '报结案',
      kind: 'update',
      mode: 'reply',
      model: false,
      where: [active],
      changes: [
        { field: 'result', op: 'set' },
        { field: 'status', op: 'set', value: '待验收' },
      ],
    },
    {
      id: 'accept',
      name: '通过验收',
      kind: 'update',
      mode: 'direct',
      model: false,
      where: [{ ...active, value: '待验收' }],
      changes: [{ field: 'status', op: 'set', value: '已验收' }],
    },
  ],
}
export const dataTable: ModuleDefinition<TableConfig> = {
  ...tableIdentity,
  name: '数据表',
  scenePolicy: 'combine',
  repeatable: true,
  configSchema: tableSchema,
  defaultConfig: blank,
  dataTable: config => config,
  editor: {
    category: 'content',
    description: '保存同类记录，供其他模块按需引用。默认不发送给模型。',
    hints: [],
    variables: [],
    starts: [
      { name: '空白数据表', config: blank },
      { name: '物品与背包', config: bag },
      { name: '任务与委托', config: tasks },
    ],
    fields: [{ kind: 'data-table', key: 'fields', additionalKeys: ['scope', 'initial', 'views', 'actions'], label: '数据表' }],
  },
  publishContent: ({ views }, scope, instanceId) =>
    views
      .filter(v => v.publish && (!scope.tableMemberId || !v.members || v.members.includes(scope.tableMemberId)))
      .map(v => ({
        key: v.id,
        label: v.name,
        automatic: false,
        localOnly: !v.material,
        kind: v.kind === 'list' || v.kind === 'rows' ? v.kind : v.kind === 'exists' ? 'boolean' : 'number',
        get: () => scope.tableValue?.(instanceId, v.id) ?? { issue: '请在实际会话中查看数据表结果' },
      })),
}
