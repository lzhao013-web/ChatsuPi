import { expect, test } from 'vitest'
import { processingFlowSchema, type ProcessingFlow } from '@chatsupi/core/processing'
import example from '../../../../../../examples/entities/纸上编辑室.chatsupi.entity.json'
import { budgetWarning, inspectFlow, previewFlow, refId } from './processing-preview'

function exampleFlow() {
  return processingFlowSchema.parse(example.content.modules.find(m => m.moduleId === 'processing-flow')!.config.flow)
}
function inspect(flow: ProcessingFlow) {
  return inspectFlow(flow, [], [])
}

test('模拟条件按来源、字段和回合共享，跳过条件来源不等于跳过材料使用者', () => {
  const flow = exampleFlow()
  const [review, final] = flow.after
  review.step.outputs[0].retain = true
  const condition = final.step.condition!
  const append = (name: string) => {
    const copy = { ...structuredClone(final), id: crypto.randomUUID(), name }
    flow.after.push(copy)
    return copy.step
  }
  append('同条件')
  append('上次结果').condition!.previous = true
  final.step.outputs.push({ key: '已修订', type: 'boolean', to: 'field', retain: false })
  const downstream = { key: '已修订', source: { $instance: final.id }, previous: false }
  append('后续条件').condition = downstream
  const reader = append('仅读材料')
  reader.condition = null; reader.fields = [downstream]
  const simulated = previewFlow(flow, 'send', { [refId(condition)]: false, [refId(downstream)]: true })
  expect(simulated.active.map(n => n.name)).toEqual(['编前提要', '校对台', '上次结果', '仅读材料'])
  expect(previewFlow(flow, 'send', {}).active).toHaveLength(7)
  review.step.triggers = ['send']
  expect(previewFlow(flow, 'continue', {}).active.map(n => n.name)).toEqual(['编前提要', '上次结果', '仅读材料'])
})

test('无新增用户消息时不计替换输入的请求，引用其输出作材料的步骤仍可运行', () => {
  const flow = exampleFlow()
  flow.before[0].step.outputs[0].to = 'user'
  expect(previewFlow(flow, 'send', {}).active).toHaveLength(3)
  expect(previewFlow(flow, 'generate', {}).active.map(n => n.name)).toEqual(['校对台', '定稿'])
})

test('以前回合可引用后置步骤，保留、公开和被引用字段不误报闲置', () => {
  const flow = exampleFlow()
  const [review] = flow.after
  expect(inspect(flow).issues).toEqual([])
  review.step.outputs.push({ key: '表情', type: 'text', to: 'field', publish: true, retain: false })
  expect(inspect(flow).issues).toEqual([])
  review.step.outputs.find(o => o.key === '待确认')!.retain = false
  const issues = inspect(flow).issues
  expect(issues).toContainEqual(expect.objectContaining({ id: flow.before[0].id, section: 'inputs', blocking: true }))
  review.step.outputs[0].type = 'text'
  expect(inspect(flow).issues).toContainEqual(expect.objectContaining({ id: flow.after[1].id, section: 'condition', blocking: true }))
})

test('覆盖前稿和闲置结果只提醒，改为读取当前稿或触发操作互斥后不误报覆盖', () => {
  const flow = exampleFlow()
  const final = flow.after[1]
  const next = { ...structuredClone(final), id: crypto.randomUUID(), name: '二校' }
  next.step.raw = true; next.step.draft = false
  next.step.outputs.push({ key: '备选', type: 'text', to: 'field', retain: false })
  flow.after.push(next)
  const { issues } = inspect(flow)
  expect(issues).toHaveLength(2)
  expect(issues.every(i => i.id === next.id && !i.blocking)).toBe(true)
  expect(issues.map(i => i.message).join('')).toMatch(/备选.*覆盖「定稿」/)
  next.step.draft = true
  expect(inspect(flow).issues).toHaveLength(1)
  next.step.draft = false; next.step.triggers = ['send']; final.step.triggers = ['continue']
  expect(inspect(flow).issues).toHaveLength(1)
})

test('预算包含一次主请求，模拟跳过不消耗预算，也不改变试运行的发送上界', () => {
  const flow = exampleFlow(), condition = flow.after[1].step.condition!
  const base = previewFlow(flow, 'send', {}).active
  expect(budgetWarning(base)).toBeUndefined()
  expect(budgetWarning(base, 4)).toBeUndefined()
  expect(budgetWarning(base, 3)).toMatchObject({ id: flow.after[1].id, message: expect.stringContaining('最多需要 4 次请求') })
  expect(budgetWarning(base, 1)).toMatchObject({ id: flow.before[0].id, message: expect.stringContaining('主模型应答可能无法执行') })
  expect(budgetWarning(previewFlow(flow, 'send', { [refId(condition)]: false }).active, 3)).toBeUndefined()
})
