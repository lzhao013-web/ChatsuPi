import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { VisualDesign } from '@chatsupi/core/visuals'
import { visualSummary } from './visual-summary'

it('概览按画面项目应用覆盖，仅提示仍引用不可用素材的方案和规则', () => {
  const unavailable = randomUUID(), available = randomUUID()
  const ref = { source: { $instance: randomUUID() }, key: 'weather' }
  const design: VisualDesign = {
    scenes: [{ name: '夜间', set: { background: { $image: unavailable }, effect: 'lights' } }],
    rules: [
      { name: '雨夜', when: [{ ref, op: 'eq', value: '雨' }], scene: '夜间', set: { background: { $image: available } } },
      { name: '夜色', enabled: false, when: [], scene: '夜间', set: {} },
    ],
  }
  const describe = visualSummary(design, [{ ref, label: '天气', kind: 'text' }], [
    { id: unavailable, name: '仅作绘图参考', uses: ['drawing'] }, { id: available, name: '街道', uses: ['visual'] },
  ])
  expect(describe.scene(design.scenes[0]).issue).toContain('背景素材不可用')
  const rain = describe.rule(design.rules[0])
  expect(rain.summary).toContain('天气 等于 雨 → 夜间')
  expect(rain.detail).toBe('背景：街道 · 特效：浮光')
  expect(rain.issue).toBeFalsy()
  expect(describe.rule(design.rules[1]).issue).toContain('背景素材不可用')
})
