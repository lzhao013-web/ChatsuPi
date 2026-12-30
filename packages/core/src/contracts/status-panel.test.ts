import { describe, expect, it } from 'vitest'
import { applyStatusChanges, evaluateStatusAction, matchesStatus, preserveStatusActionPermissions, replyActionDeclarationSchema, inspectStatusStyle, statusPanelLibrarySchema, statusStyle, statusFieldAllowsModelAction, statusFieldEvolution, statusNumberMax, statusContextText, statusPanelSchema, statusValues, type StatusPanel } from './status-panel'

const panel: StatusPanel = {
  fields: [
    { id: 'hp', kind: 'number', label: '体力', initial: 72, min: 0, max: 100, model: true },
    { id: 'scene', kind: 'choice', label: '场景', initial: '日常', choices: ['日常', '战斗'], model: false },
  ],
  html: '<details><summary>属性</summary><panel-field view="meter" ref="hp"></panel-field><panel-field view="badge" ref="scene"></panel-field></details>',
}

describe('状态面板配置与变更', () => {
  it('接受标准 HTML 分组与原生折叠，验证绑定、阈值与动作插槽', () => {
    expect(statusPanelSchema.parse(panel)).toEqual(panel)
    const parse = (html: string) => statusPanelSchema.safeParse({ ...panel, html })
    expect(parse(`<section data-when='{"field":"hp","op":"lte","value":20}'>${panel.html}</section>`).success).toBe(true)
    expect(parse('<panel-field view="meter" ref="scene"></panel-field>').error?.issues[0].message).toContain('进度条只能绑定数值字段')
    expect(parse('<panel-field ref="unknown"></panel-field>').error?.issues[0].message).toContain('不存在')
    expect(parse(`<span data-when='{"field":"scene","op":"lt","value":"战斗"}'></span>`).success).toBe(false)
    expect(parse('<panel-actions source="reply"></panel-actions>'.repeat(2)).error?.issues[0].message).toContain('各只能有一个插槽')
    expect(statusPanelSchema.safeParse({ ...panel, layout: [{ kind: 'meter', field: 'hp' }] }).success).toBe(false)
  })

  it('数值来源可限制固定动作和本机显示，不能借上下文规则把结果传给模型', () => {
    const when = { slot: 'stock', op: 'gte', value: { field: 'hp' } } as const
    const html = `<panel-content slot="stock" type="number" label="补给"></panel-content><span data-when='${JSON.stringify(when)}'>足够</span>`
    expect(statusPanelSchema.safeParse({ ...panel, html }).success).toBe(true)
    expect(statusPanelSchema.safeParse({ ...panel, html: html.replace('number', 'list') }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, html, contextRules: [{ when, text: '补给充足' }] }).success).toBe(false)
    expect(matchesStatus({ hp: 10 }, when, { stock: { kind: 'number', value: 10 } })).toBe(true)
    expect(matchesStatus({ hp: 10 }, when, { stock: { issue: '来源已停用' } })).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, html: '<panel-resources type="rows" label="补给"></panel-resources>' }).success).toBe(false)
  })

  it('原生元素绑定字段、列表与动作，按作用域校验模板内容和引用', () => {
    const parse = (html: string) => statusPanelSchema.safeParse({ ...panel, fields: [...panel.fields,
      { id: 'items', kind: 'list', label: '随身物品', initial: [], model: false }], html })
    const actions = `<nav><template panel-each="actions.fixed"><button panel-action>
      <b panel-text="action.label"></b><small panel-text="action.description"></small></button></template></nav>`
    expect(parse(`<div panel-meter="hp"><span panel-text="field.hp"></span></div>
      <ol><template panel-each="field.items"><li panel-text="item"></li></template></ol>${actions}`).success).toBe(true)
    expect(parse(actions + '<panel-actions source="fixed"></panel-actions>').success).toBe(false)
    expect(parse('<span panel-text="field.unknown"></span>').success).toBe(false)
    expect(parse('<span panel-text="field.scene.max"></span>').success).toBe(false)
    expect(parse('<div panel-meter="scene"></div>').success).toBe(false)
    expect(parse('<template panel-each="field.hp"><li panel-text="item"></li></template>').success).toBe(false)
    expect(parse(actions.replace('action.label', 'item')).success).toBe(false)
    expect(parse(actions.replace('action.label', 'action.effect.text')).success).toBe(false)
    expect(parse(actions.replace('<b ', '<b onclick="alert(1)" ')).success).toBe(false)
    expect(parse(actions.replace('<b ', '<script></script><b ')).success).toBe(false)
    expect(parse(actions.replace('<b ', `${actions}<b `)).success).toBe(false)
  })

  it('资源内的自定义结构保留接管和投递约束，不接受伪造的资源地址', () => {
    const area = '<panel-resources type="image" slot="art" label="场景"><figure><panel-value></panel-value><figcaption panel-text="resource.label"></figcaption></figure></panel-resources>'
    const parse = (html: string) => statusPanelSchema.safeParse({ fields: [], html })
    expect(parse(area).success).toBe(true)
    const list = '<panel-content slot="tasks" type="list" label="清单"><ol><template panel-each="resource.items"><li panel-text="item"></li></template></ol></panel-content>'
    expect(parse(list).success).toBe(true)
    expect(parse(list.replace('type="list"', 'type="text"')).success).toBe(false)
    expect(parse(area + area).success).toBe(false)
    expect(parse(area.replace('slot=', 'sources="reply" slot=')).success).toBe(false)
    expect(parse(area.replace('<panel-value>', '<panel-value src="https://example.com">')).success).toBe(false)
    expect(parse(area.replace('<panel-value></panel-value>', '<b>不渲染资源</b>')).success).toBe(false)
  })

  it.each([
    '<button>伪造动作</button>', '<button panel-action></button>', '<span panel-text="action.label"></span>',
    '<template panel-each="actions.fixed"><button panel-action="send"></button></template>',
    '<template panel-each="actions.fixed"><button panel-action formaction="https://example.com"></button></template>',
    '<template panel-each="actions.fixed"><span panel-text="action.label"></span></template>',
    '<template panel-each="fields.__proto__"><b></b></template>', '<panel-value></panel-value>',
    '<script>console.log(1)</script>', '<a href="https://example.com">外链</a>', '<img src="https://example.com/img.png">',
    '<section onclick="alert(1)"></section>', '<section style="color:red"></section>', '<form></form>',
    '<panel-field ref="hp" />', '<panel-field ref="hp">伪造值</panel-field>',
  ])('拒绝超出模板边界的 HTML：%s', html => {
    expect(statusPanelSchema.safeParse({ ...panel, html }).success).toBe(false)
  })

  it('保留库中的不支持样式供修复，不影响同组有效样式读取', () => {
    const old = { id: 'bd9d3c21-48cb-459d-94bb-21d48a5bb427', name: '旧样式', layout: [{ kind: 'meter', field: 'hp' }] }
    const current = { id: 'b63af6de-94c3-4b69-82fc-a40c814e144a', name: '新样式', html: panel.html, css: '[data-layout-root] { display: flex }' }
    const library = statusPanelLibrarySchema.parse([{ id: '06528233-0157-4be0-8541-5c1f39a3b46e', fields: panel.fields, styles: [old, current] }])
    expect(library[0].styles[0]).toEqual(old)
    expect(inspectStatusStyle({ group: library[0], style: old }).error?.issues[0].message).toContain('不支持旧版状态面板布局')
    expect(statusStyle(library, old.id)).toBeUndefined()
    expect(statusStyle(library, current.id)?.style).toEqual(current)
  })


  it('设置开关必须是明确授权的选项字段，不继承自动结算权限', () => {
    expect(panel.fields.map(statusFieldAllowsModelAction)).toEqual([false, false])
    const previous = panel.fields.map(field => ({ ...field, modelAction: true }))
    const [health, scene] = preserveStatusActionPermissions(panel.fields, previous)
    expect(statusFieldAllowsModelAction(health)).toBe(false)
    expect(statusFieldAllowsModelAction(scene)).toBe(true)
    const edited = { ...scene, modelAction: false }
    expect(preserveStatusActionPermissions([edited], previous)).toEqual([edited])
  })


  it('动作和联动只能绑定兼容的字段，动作不能重复写入同一字段', () => {
    const action = { id: 'walk', label: '赶路', event: '继续赶路', changes: [{ field: 'scene', delta: 1 }] }
    expect(statusPanelSchema.safeParse({ ...panel, actions: [action] }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, actions: [{ ...action, changes: [{ field: 'hp', delta: -2 }, { field: 'hp', value: 0 }] }] }).success).toBe(false)
    expect(statusPanelSchema.safeParse({ ...panel, contextRules: [{ when: { field: 'unknown', op: 'eq', value: '开始' }, text: '开始' }] }).success).toBe(false)
  })

  it('模型选项只接受下一轮的用户输入或单项设置，不接受数值变化与原地执行剧情', () => {
    const parsed = (effect: object, allowed: Parameters<typeof replyActionDeclarationSchema>[0]) => replyActionDeclarationSchema(allowed).safeParse({ actions: [{ id: 'apply', label: '应用', effect }] }).success
    expect(parsed({ kind: 'chat.send', text: '查看报告' }, ['chat.send'])).toBe(true)
    expect(parsed({ kind: 'chat.draft', text: '查看报告' }, ['chat.send'])).toBe(false)
    expect(parsed({ kind: 'chat.generate' }, ['chat.send'])).toBe(false)
    expect(parsed({ kind: 'status.change', changes: [{ field: 'hp', delta: 1 }] }, ['status.change'])).toBe(false)
    expect(parsed({ kind: 'status.change', changes: [{ field: 'hp', value: 50 }] }, ['status.change'])).toBe(false)
    const changes = [{ field: 'scene', value: '日常' }]
    expect(parsed({ kind: 'status.change', changes }, ['status.change'])).toBe(true)
    expect(parsed({ kind: 'status.change', changes, event: '伪造记录' }, ['status.change'])).toBe(false)
    expect(parsed({ kind: 'status.change', changes, generateReply: true }, ['status.change'])).toBe(false)
    expect(evaluateStatusAction(panel.fields, statusValues(panel.fields), { id: 'apply', label: '切换', effect: { kind: 'status.change', changes } }, true))
      .toMatchObject({ ok: false, reason: expect.stringContaining('不允许修改字段') })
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
    expect(evaluateStatusAction(design.fields, base, action)).toEqual({ ok: false, reason: expect.stringMatching(/「体力」（hp）.*0 到 100.*-8/) })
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
    expect(() => applyStatusChanges(design.fields, values, [{ field: 'hp', value: 76 }], () => true)).toThrow(/「体力」（hp）.*76 超出当前属性上限 75.*limit/)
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

  it('字段报错指出实际类型、范围或可选值，不回显提交的长文本', () => {
    const fields: StatusPanel['fields'] = [...panel.fields, { id: 'memo', label: '备注', kind: 'text', initial: '', model: true }]
    const base = statusValues(fields)
    const change = (field: string, value: string | string[]) => () => applyStatusChanges(fields, base, [{ field, value }], () => true)
    expect(change('hp', '20')).toThrow(/「体力」（hp）.*0 到 100.*数字.*字符串/)
    expect(change('scene', '休息')).toThrow(/「场景」（scene）.*日常.*战斗/)
    expect(change('memo', ['内容'])).toThrow(/「备注」（memo）.*字符串.*数组/)
    expect(change('memo', '长'.repeat(601))).toThrow('「备注」（memo）：最多 600 个字符，实际 601 个')
    expect(change('missing', '')).toThrow('不存在字段「missing」')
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
