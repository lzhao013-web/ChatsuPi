import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { evaluateVisuals, visualDesignSchema, type VisualDesign } from './visuals'
import { imageSources } from './illustration'
import { entityContentReader } from '../modules/entity-content'
import { currentResources } from './entity-content'

const id = randomUUID(), other = randomUUID(), ref = { source: { $instance: randomUUID() }, key: '情绪' }
const library = [{ id, name: '微笑', uses: ['visual' as const] }, { id: other, name: '旧素材' }]
const design: VisualDesign = { scenes: [{ name: '雨夜', set: { portrait: { $image: other }, background: { $image: other }, effect: 'rain' } }], rules: [
  { name: '近景', when: [{ ref, op: 'eq', value: '开心' }, { ref: { ...ref, key: '信任' }, op: 'gte', value: 80 }], set: { portrait: { $image: id }, motion: 'close' } },
  { name: '地点', when: [], scene: '雨夜', set: {} },
] }
it('逐项取首条匹配结果，复用方案，失效引用不抢占其他规则', () => {
  const result = evaluateVisuals(visualDesignSchema.parse(design), library, r => r.key === '情绪' ? { kind: 'text', value: '开心' } : { kind: 'number', value: 84 })
  expect(result.look).toEqual({ portrait: { $image: id }, background: { $image: other }, motion: 'close', effect: 'rain' })
  expect(result.winners.portrait).toBe('近景')
  expect(result.conflicts).toEqual(['立绘已由「近景」决定，跳过「地点」的这一项'])
  const unavailable = evaluateVisuals(design, library, () => ({ issue: '来源停用' }))
  expect(unavailable.look.portrait).toEqual({ $image: other })
  expect(unavailable.issues.join()).toContain('来源停用')
  const missing = evaluateVisuals(design, [library[1]], r => r.key === '情绪' ? { kind: 'text', value: '开心' } : { kind: 'number', value: 90 })
  expect(missing.look.portrait).toEqual({ $image: other })
  expect(missing.look.motion).toBe('close')
  expect(missing.issues.length).toBeGreaterThan(0)
})
it('否定条件要求来源有效，列表按完整成员匹配，停用的规则不读取来源', () => {
  const rules = visualDesignSchema.parse({ scenes: [], rules: [
    { name: '已停用', enabled: false, when: [{ ref: { ...ref, key: '忽略' }, op: 'eq', value: true }], set: { effect: 'lights' } },
    { name: '未携带', when: [{ ref, op: 'notContains', value: '伞' }], set: { effect: 'rain' } },
    { name: '其余', when: [], set: { effect: 'none' } },
  ] })
  const run = (items?: string[]) => evaluateVisuals(rules, [], input => {
    expect(input.key).toBe(ref.key)
    return items ? { kind: 'list', value: items } : { issue: '字段已停用' }
  })
  expect(run(['雨伞']).look.effect).toBe('rain')
  expect(run(['伞']).look.effect).toBe('none')
  expect(run().look.effect).toBe('none')
  expect(run().issues).toHaveLength(1)
})
it('拒绝任意样式、无效方案引用和非法素材 ID', () => {
  for (const set of [{ css: 'display:none' }, { portrait: { $image: '../face' } }, { motion: 'script' }]) {
    expect(visualDesignSchema.safeParse({ scenes: [], rules: [{ name: '规则', when: [], set }] }).success).toBe(false)
  }
  expect(visualDesignSchema.safeParse({ ...design, scenes: [] }).success).toBe(false)
  expect(visualDesignSchema.safeParse({ scenes: [], rules: [{ ...design.rules[0], when: [{ ref, op: 'lt', value: '很低' }] }] }).success).toBe(false)
})
it('仅视觉素材不进入绘图候选或自动图集，已有素材保留原用途', () => {
  expect(imageSources(library, { avatar: null, cover: null, portrait: id })).toEqual([{ id: other, name: '旧素材' }])
  const reader = entityContentReader({ name: '测试实体', appearance: { avatar: null, cover: null, portrait: id }, imageLibrary: library, instances: [] }, undefined, () => undefined)
  expect(currentResources(reader, ['image']).map(r => r.content.value)).toEqual([other])
  expect(reader.read({ source: { $image: id }, key: 'image' })).toEqual({ kind: 'image', value: id })
})
