import { describe, expect, it } from 'vitest'
import { applyStatusChanges, evaluateStatusAction, matchesStatus, preserveStatusActionPermissions, replyActionDeclarationSchema, statusActionSlots, statusFieldAllowsModelAction, statusFieldEvolution, statusNumberMax, statusContextText, statusPanelSchema, statusValues, type StatusPanel } from './status-panel'

const panel: StatusPanel = {
  fields: [
    { id: 'hp', kind: 'number', label: '体力', initial: 72, min: 0, max: 100, model: true },
    { id: 'scene', kind: 'choice', label: '场景', initial: '日常', choices: ['日常', '战斗'], model: false },
  ],
  layout: { kind: 'grid', columns: 2, children: [{ kind: 'meter', field: 'hp' }, { kind: 'badge', field: 'scene' }] },
}

describe('状态面板配置与变更', () => {
  it('校验布局的字段绑定、条件和可用样式', () => {
    expect(statusPanelSchema.safeParse(panel).success).toBe(true)
    expect(statusPanelSchema.safeParse({ ...panel, layout: { kind: 'meter', field: 'scene' } }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, layout: { kind: 'value', field: 'unknown' } }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, layout: { kind: 'text', text: '正文', style: { background: 'url(https://example.test/image.png)' } } }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, layout: { kind: 'text', text: '正文', when: { field: 'scene', op: 'lt', value: '战斗' } } }).success).toBe(false)
  })

  it('接受独立样式表与节点类名，原有布局仍可直接使用', () => {
    const design = { ...panel, css: '.summary { display: flex }', layout: { ...panel.layout, className: 'summary' } }
    expect(statusPanelSchema.parse(design)).toEqual(design)
    expect(statusPanelSchema.parse(panel)).toEqual(panel)
    expect(statusPanelSchema.safeParse({ ...design, css: 'x'.repeat(32_769) }).success).toBe(false)
  })

  it('内容清单允许平铺超过 12 项，仍校验总规模、字段引用与动作来源', () => {
    const nodes = Array.from({ length: 16 }, () => ({ kind: 'value', field: 'hp' }))
    const parse = (kind: string, children: object[]) => statusPanelSchema.safeParse({ ...panel, layout: { kind, children } })
    expect(parse('group', nodes).success).toBe(true)
    expect(parse('column', nodes).success).toBe(false)
    expect(parse('group', [...nodes, { kind: 'value', field: 'unknown' }]).success).toBe(false)
    expect(parse('group', [...nodes, { kind: 'actions', source: 'fixed', ids: ['unknown'] }]).success).toBe(false)
    expect(parse('group', [...nodes, ...nodes, ...nodes, ...nodes]).success).toBe(false)
  })

  it('布局可按来源放置按钮和其余按钮，拒绝无效引用和重复放置', () => {
    const fixed = { kind: 'actions', source: 'fixed', ids: ['rest'] }
    const reply = { kind: 'actions', source: 'reply', ids: ['rest'] }
    const remaining = { kind: 'actions', source: 'reply' }
    const design = { ...panel, actions: [{ id: 'rest', label: '短休', effect: { kind: 'chat.generate' } }] }
    const parse = (children: object[]) => statusPanelSchema.safeParse({ ...design, layout: { kind: 'column', children } })
    const valid = parse([panel.layout, fixed, reply, remaining])
    expect(valid.success).toBe(true)
    if (valid.success) expect(statusActionSlots(valid.data.layout)).toEqual([fixed, reply, remaining])
    expect(parse([fixed, fixed]).error?.issues[0].message).toContain('只能放置一次')
    expect(parse([remaining, remaining]).error?.issues[0].message).toContain('剩余按钮')
    expect(parse([{ ...fixed, ids: ['unknown'] }]).error?.issues[0].message).toContain('不存在')
  })

  it('兼容旧的字段写权限，更新时省略按钮权限不会随自动结算开关改变', () => {
    expect(panel.fields.map(statusFieldAllowsModelAction)).toEqual([true, false])
    const changed = panel.fields.map(field => ({ ...field, model: !field.model }))
    const [health, scene] = preserveStatusActionPermissions(changed, panel.fields)
    expect(health).toMatchObject({ model: false, modelAction: true })
    expect(scene).toMatchObject({ model: true, modelAction: false })
    const edited = { ...health, modelAction: false }
    expect(preserveStatusActionPermissions([edited], panel.fields)).toEqual([edited])
  })

  it('限制递归规模，布局错误不使用半份设计', () => {
    let layout = panel.layout
    for (let depth = 0; depth < 1000; depth++) layout = { kind: 'column', children: [layout] }
    const result = statusPanelSchema.safeParse({ ...panel, layout })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0].message).toContain('7 层')
  })

  it('动作和联动只能绑定兼容的字段，动作不能重复写入同一字段', () => {
    const action = { id: 'walk', label: '赶路', event: '继续赶路', changes: [{ field: 'scene', delta: 1 }] }
    expect(statusPanelSchema.safeParse({ ...panel, actions: [action] }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, actions: [{ ...action, changes: [{ field: 'hp', delta: -2 }, { field: 'hp', value: 0 }] }] }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, contextRules: [{ when: { field: 'unknown', op: 'eq', value: '开始' }, text: '开始' }] }).success).toBe(false)
  })

  it('模型只能声明已开放的行为，改状态不能隐带生成或自写事件', () => {
    const parsed = (effect: object, allowed: Parameters<typeof replyActionDeclarationSchema>[0]) => replyActionDeclarationSchema(allowed).safeParse({ actions: [{ id: 'apply', label: '应用', effect }] }).success
    expect(parsed({ kind: 'chat.send', text: '查看报告' }, ['chat.send'])).toBe(true)
    expect(parsed({ kind: 'chat.draft', text: '查看报告' }, ['chat.send'])).toBe(false)
    expect(parsed({ kind: 'app.command', type: 'session.delete' }, ['chat.send'])).toBe(false)
    const changes = [{ field: 'hp', delta: 1 }]
    expect(parsed({ kind: 'status.change', changes, event: '伪造记录' }, ['status.change'])).toBe(false)
    expect(parsed({ kind: 'status.change', changes, generateReply: true }, ['status.change'])).toBe(false)
    expect(parsed({ kind: 'status.change', changes, generateReply: true }, ['status.change', 'chat.generate'])).toBe(true)
  })

  it('仅生成回复的动作可不改属性，但须说明玩家的选择', () => {
    const action = { id: 'inspect', label: '检查门缝', event: '玩家选择查看门缝。', changes: [] }
    expect(statusPanelSchema.safeParse({ ...panel, actions: [action] }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, actions: [{ ...action, generateReply: true, event: ' ' }] }).success).toBe(false)
    const design = statusPanelSchema.parse({ ...panel, actions: [{ ...action, generateReply: true }] })
    expect(evaluateStatusAction(design.fields, statusValues(design.fields), design.actions![0])).toEqual({ ok: true, changes: [] })
  })

  it('先评估每项变更，后一次性应用，可选限幅不会重复记录无变化字段', () => {
    const design = statusPanelSchema.parse({ ...panel, actions: [{
      id: 'walk', label: '赶路', event: '继续赶路', changes: [{ field: 'scene', value: '战斗' }, { field: 'hp', delta: -80 }],
      requirements: [{ when: { field: 'hp', op: 'gte', value: 70 }, reason: '先休息' }],
    }] })
    const action = design.actions![0]
    const base = statusValues(design.fields)
    expect(evaluateStatusAction(design.fields, { ...base, hp: 50 }, action)).toEqual({ ok: false, reason: '先休息' })
    expect(evaluateStatusAction(design.fields, base, action)).toEqual({ ok: false, reason: '「体力」将超出允许范围' })
    expect(base).toEqual({ hp: 72, scene: '日常' })
    if (!('changes' in action)) throw new Error('此用例使用旧版动作配置')
    const result = evaluateStatusAction(design.fields, { ...base, scene: '战斗' }, { ...action, changes: [action.changes[0], { field: 'hp', delta: -80, clamp: true }] })
    expect(result).toEqual({ ok: true, changes: [{ field: 'hp', before: 72, value: 0 }] })
  })

  it('列表操作不覆盖其他项，动作可以比较两个数值字段', () => {
    const design = statusPanelSchema.parse({ ...panel, fields: [
      { ...panel.fields[0], maxFrom: 'limit' }, panel.fields[1],
      { id: 'limit', label: '体力上限', kind: 'number', min: 1, max: 100, initial: 80, model: false },
      { id: 'tasks', label: '待办', kind: 'list', initial: ['未检查'], model: false },
    ], actions: [{ id: 'check', label: '记一项检查', event: '记录检查。',
      requirements: [{ when: { field: 'hp', op: 'lt', value: { field: 'limit' } }, reason: '已经满体力' }],
      changes: [{ field: 'tasks', append: '复查' }, { field: 'hp', delta: 20, clamp: true }],
    }] })
    const values = statusValues(design.fields, { limit: 75 })
    const result = evaluateStatusAction(design.fields, values, design.actions![0])
    expect(result).toEqual({ ok: true, changes: [
      { field: 'tasks', before: ['未检查'], value: ['未检查', '复查'] }, { field: 'hp', before: 72, value: 75 },
    ] })
    expect(matchesStatus({ tasks: ['未检查', '复查'] }, { field: 'tasks', op: 'contains', value: '复查' })).toBe(true)
    const field = design.fields[0]
    if (field.kind !== 'number') throw new Error('示例应为数值字段')
    expect(statusNumberMax(field, values)).toBe(75)
    expect(statusNumberMax(field, statusValues(design.fields, { limit: 90 }))).toBe(90)
    expect(() => applyStatusChanges(design.fields, values, [{ field: 'hp', value: 76 }], () => true)).toThrow('超出当前属性上限')
  })

  it('字段组可兼容追加字段或放宽约束，但不可让存量字段值失效', () => {
    const fields = statusPanelSchema.parse({ ...panel, fields: [...panel.fields, { id: 'memo', label: '备注', kind: 'text', initial: '', model: false }] }).fields
    expect(statusFieldEvolution(panel.fields, fields)).toBeNull()
    expect(statusFieldEvolution(panel.fields, fields.slice(1))).toContain('不能删除')
    const narrowed = statusPanelSchema.parse({ ...panel, fields: [{ ...panel.fields[0], max: 90 }, panel.fields[1]] }).fields
    expect(statusFieldEvolution(panel.fields, narrowed)).toContain('不能缩小')
    expect(statusFieldEvolution(narrowed, panel.fields)).toBeNull()
  })

  it('动作作为已发生事件注入，行为约定只在属性条件满足时出现', () => {
    const design = statusPanelSchema.parse({ ...panel, contextRules: [{ when: { field: 'hp', op: 'lte', value: 25 }, text: '动作放慢' }] })
    const text = statusContextText(design, { hp: 15, scene: '日常' }, [{ id: '0', label: '赶路', event: '已到驿站', changes: [] }])
    expect(text).toContain('已经生效，不要重复执行或结算')
    expect(text).toContain('已到驿站')
    expect(text).toContain('动作放慢')
    expect(statusContextText(design, statusValues(design.fields))).not.toContain('动作放慢')
  })

  it('仅应用完整且获准的一批变化，预览条件根据新值即时计算', () => {
    const base = statusValues(panel.fields)
    const allowed = (field: StatusPanel['fields'][number]) => field.model
    expect(() => applyStatusChanges(panel.fields, base, [{ field: 'hp', value: 18 }, { field: 'scene', value: '战斗' }], allowed)).toThrow('不允许修改')
    expect(() => applyStatusChanges(panel.fields, base, [{ field: 'hp', value: 18 }, { field: 'hp', value: 22 }], allowed)).toThrow('不能重复')
    expect(base).toEqual({ hp: 72, scene: '日常' })
    const next = applyStatusChanges(panel.fields, base, [{ field: 'hp', value: 18 }], allowed)
    expect(matchesStatus(next, { field: 'hp', op: 'lt', value: 25 })).toBe(true)
    expect(next.scene).toBe('日常')
  })
})
