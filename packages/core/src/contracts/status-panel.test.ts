import { describe, expect, it } from 'vitest'
import { applyStatusChanges, matchesStatus, statusPanelSchema, statusValues, type StatusPanel } from './status-panel'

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

  it('限制递归规模，布局错误不使用半份设计', () => {
    let layout = panel.layout
    for (let depth = 0; depth < 1000; depth++) layout = { kind: 'column', children: [layout] }
    const result = statusPanelSchema.safeParse({ ...panel, layout })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0].message).toContain('7 层')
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
