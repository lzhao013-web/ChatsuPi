import { describe, expect, it } from 'vitest'
import { fieldAt, listing, patchSettings } from './settings-path'

describe('向导的设置字段修改', () => {
  it('按实例 ID 修改字段，显式空值不等于移除，原快照保留', () => {
    const base = { instances: [{ instanceId: 'b', config: { text: '不动' } }, { instanceId: 'a', config: { text: '原文', optional: null } }] }
    const { next, lines } = patchSettings(base, [{ op: 'set', path: ['instances','a','config','text'], value: '' }, { op: 'remove', path: ['instances','a','config','optional'] }], ['instances'])
    expect(next.instances).toEqual([base.instances[0], { instanceId: 'a', config: { text: '' } }]); expect(base.instances[1].config.text).toBe('原文')
    expect(lines[0]).toContain('原值："原文"'); expect(lines[1]).toContain('（未设置）')
  })
  it('缺省资源列表可以追加，新增 ID 可在提议内引用但不能跨提议重用', () => {
    const apply = () => patchSettings({}, [{ op: 'append', path: ['personas'], value: { id: '$new:用户', name: '用户' } }, { op: 'set', path: ['defaultUserPersonaId'], value: '$new:用户' }], ['personas','defaultUserPersonaId'])
    const { next } = apply(); expect(next.defaultUserPersonaId).toMatch(/^[a-f0-9-]{36}$/)
    expect(listing(next.personas)).toEqual([{ index: 0, id: next.defaultUserPersonaId, name: '用户' }]); expect(apply().next.defaultUserPersonaId).not.toBe(next.defaultUserPersonaId)
  })
  it('同一提议可以按别名继续修改新增成员，不改写原始参数', () => {
    const value = { id: '$new:用户', description: 'true', name: '用户' }
    const { next, lines } = patchSettings({}, [
      { op: 'append', path: ['personas'], value },
      { op: 'set', path: ['personas', '$new:用户', 'name'], value: '新称呼' },
    ], ['personas'])
    expect(next.personas).toEqual([{ id: expect.stringMatching(/^[a-f0-9-]{36}$/), description: 'true', name: '新称呼' }])
    expect(value).toEqual({ id: '$new:用户', description: 'true', name: '用户' })
    expect(lines[0]).not.toContain('新称呼')
  })
  it('不会按未找到的 ID、越界下标或保留字段写入', () => {
    const base = { rules: [{ id: 'one' }] }
    for (const key of ['two','2']) expect(() => fieldAt(base,['rules',key])).toThrow(`「${key}」的成员。请用 mode: "list"`)
    for (const key of ['constructor','prototype','__proto__']) expect(() => fieldAt(base,['rules',key])).toThrow(`「${key}」是保留字段`)
    expect(() => patchSettings(base, [{ op: 'set', path: ['rules','one','__proto__','x'], value: true }], ['rules'])).toThrow('保留字段「__proto__」')
    expect(() => patchSettings(base, [{ op: 'append', path: ['rules'], value: { config: [{ ['__proto__']: {} }] } }], ['rules'])).toThrow('保留字段')
    expect(() => patchSettings(base, [{ op: 'set', path: ['revision'], value: 3 }], ['rules'])).toThrow(/\["revision"\].*mode: "schema"、path: \[\]/)
    expect(() => patchSettings({}, [{ op: 'append', path: ['image-presets'], value: {} }], ['imagePresets'])).toThrow('请改用「imagePresets」')
  })
})
