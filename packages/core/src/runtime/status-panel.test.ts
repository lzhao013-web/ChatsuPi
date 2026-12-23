import { describe, expect, it } from 'vitest'
import { getCurrentTools, type ToolCall } from '@earendil-works/pi-ai'
import { settleStatus, stagePanelBatch, stagePanelProposal, statusBudget, statusTurn } from './status-panel'
import type { SettlementInput } from '../contracts/processing-resume'
import type { StatusTurn } from '../storage/status-store'
import { assistant, responseStream, testModel } from '../../test-fixtures/pi'

function settle(withChanges: boolean, args: ToolCall['arguments']) {
  const turn: StatusTurn = {
    instanceId: 'panel', groupId: 'status', state: 'pending', protectedFields: [],
    base: { hp: 5, stance: '慢步' }, origin: { hp: 5, stance: '慢步' }, values: { hp: 5, stance: '慢步' }, optionKinds: ['chat.send', 'status.change'],
    fields: [
      { id: 'hp', label: '体力', kind: 'number', model: withChanges, initial: 5, min: 0, max: 10 },
      { id: 'stance', label: '姿态', kind: 'choice', model: false, modelAction: true, initial: '慢步', choices: ['慢步', '快步'] },
    ],
    material: { user: null, reply: '体力消耗 1。' },
  }
  return settleStatus(turn, { model: testModel, signal: new AbortController().signal, options: {}, budget: { requests: 1, calls: 1 },
    streamFn: (_model, context) => {
      const [tool] = getCurrentTools(context.messages)
      expect(tool.name).toBe('update_panel')
      expect(tool.parameters).toMatchObject({ properties: { actions: { type: 'array', maxItems: 4, items: { properties: { id: { pattern: '^[a-z][a-z0-9_]{0,31}$' }, effect: expect.any(Object) } } } } })
      expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(withChanges ? ['changes', 'actions'] : ['actions'])
      const response = assistant('')
      response.stopReason = 'toolUse'
      response.content = [{ type: 'toolCall', id: 'options', name: tool.name, arguments: args }]
      return responseStream(response)
    },
  })
}

it('回复后结算指出原始类型，不把布尔值 false 当作数字 0 写入状态', async () => {
  const result = await settle(true, { changes: [{ field: 'hp', value: false }] })
  expect(result).toMatchObject({ state: 'failed', values: { hp: 5 }, issue: expect.stringMatching(/「体力」（hp）.*数字.*布尔值/) })
})

it('按钮格式有误时仍结算数值，并指出无效按钮', async () => {
  const result = await settle(true, { changes: [{ field: 'hp', delta: -1 }], actions: [{ id: 'open-door', label: '开门', effect: { kind: 'chat.send', text: '开门' } }] })
  expect(result).toMatchObject({ state: 'applied', values: { hp: 4 }, optionsIssue: expect.stringContaining('actions.0.id') })
  expect(result.nextActions).toBeUndefined()
})

it('只拟定选项时必须明确提交 actions，允许显式空列表', async () => {
  expect(await settle(false, {})).toMatchObject({ optionsIssue: expect.stringContaining('actions') })
  expect(await settle(false, { actions: [] })).toMatchObject({ state: 'applied', nextActions: [], optionsIssue: undefined })
})

it('单字段设置按钮能保存，多字段设置按钮不能随数值结算保存', async () => {
  const changes = [{ field: 'stance', value: '快步' }]
  const button = { id: 'switch_stance', label: '切换姿态', effect: { kind: 'status.change', changes } }
  expect(await settle(false, { actions: [button] })).toMatchObject({ nextActions: [button] })
  const invalid = { ...button, effect: { ...button.effect, changes: [...changes, ...changes] } }
  expect(await settle(true, { changes: [], actions: [invalid] })).toMatchObject({ state: 'applied', optionsIssue: expect.stringContaining('effect.changes') })
})

function panelInput(): SettlementInput {
  const base = { hp: 5, other: '只读' }
  return { view: { instanceId: 'panel', groupId: 'group', design: { fields: [
    { id: 'hp', label: '体力', kind: 'number', model: true, initial: 5, min: 0, max: 10 },
    { id: 'other', label: '描述', kind: 'text', model: false, initial: '只读' },
  ] } }, base, origin: base, inputActions: [], originActions: [], actionCursor: 0, optionKinds: [], protectedFields: [],
  slots: [{ slot: 'cover', type: 'image', label: '封面' }], update: { mode: 'tool' } }
}

it('主模型暂存更新，不重复扣数，不调用或禁用工具时不发起外部结算', () => {
  const frame = panelInput()
  expect(statusTurn(frame, null, '休息。', true)).toMatchObject({ state: 'applied', material: null, values: { hp: 5 } })
  const update = { changes: [{ field: 'hp', delta: -1 }] }
  stagePanelProposal(frame, update)
  expect(() => stagePanelProposal(frame, update)).toThrow('重复修改')
  expect(() => stagePanelProposal(frame, { changes: [{ field: 'other', value: '修改' }] })).toThrow('不允许修改字段「描述」（other）')
  expect(() => stagePanelProposal(frame, { changes: [{ field: 'hp', delta: 1, value: 6 }] })).toThrow(/「体力」（hp）.*value 和 delta/)
  expect(() => stagePanelProposal(frame, { changes: [{ field: 'hp', delta: '1' }] })).toThrow('delta 应为数字，实际收到字符串')
  expect(() => stagePanelProposal(frame, { actions: [] })).toThrow()
  expect(() => stagePanelProposal(frame, { placements: [{ slot: 'cover', resourceId: crypto.randomUUID() }] })).toThrow('资源 ID')
  expect(statusTurn(frame, null, '继续。', false).values.hp).toBe(5)
  expect(statusTurn(frame, null, '继续。', true)).toMatchObject({ state: 'applied', material: null, values: { hp: 4 } })
})

it('列表误传换行文字时给出数组示例，逐项说明限制，修正后才暂存整批', () => {
  const frame = panelInput()
  frame.view.design.fields.push({ id: 'todo', label: '待董事长决定', kind: 'list', model: true, initial: [] })
  frame.base.todo = []
  const submit = (value: unknown) => stagePanelProposal(frame, { changes: [{ field: 'hp', delta: -1 }, { field: 'todo', value }] })
  expect(() => submit('核实凭据\n核对费用')).toThrow(/「待董事长决定」（todo）.*收到字符串.*字符串数组.*\["事项一","事项二"\].*12 项.*120 个字符/)
  expect(() => submit(Array(13).fill('事项'))).toThrow('列表最多 12 项，实际 13 项')
  expect(() => submit(['有效', '   '])).toThrow('第 2 项不能为空')
  expect(() => submit(['有效', '长'.repeat(121)])).toThrow('第 2 项最多 120 个字符，实际 121 个')
  expect(() => submit(['有效', 1])).toThrow('第 2 项应为字符串，实际收到数字')
  expect(frame.proposal).toBeUndefined()
  submit(['核实凭据', '核对费用'])
  expect(statusTurn(frame, null, '已核对。', true).values).toMatchObject({ hp: 4, todo: ['核实凭据', '核对费用'] })
})

it('多面板批次不能部分暂存，也不能覆盖已经暂存的投递', () => {
  const a = panelInput(), b = panelInput(), resourceId = crypto.randomUUID()
  b.view.instanceId = 'second'
  const frames = [a, b]
  const hp = (panelId: string, delta: number) => ({ panelId, changes: [{ field: 'hp', delta }] })
  const result = () => frames.map(frame => statusTurn(frame, null, '继续。', true).values.hp)
  expect(() => stagePanelBatch(frames, { updates: [hp('panel', -1), hp('second', 12)] })).toThrow()
  expect(() => stagePanelBatch(frames, { updates: [hp('panel', -1), hp('panel', 1)] })).toThrow('合并')
  expect(result()).toEqual([5, 5])
  a.candidates = b.candidates = [{ resourceId, type: 'image', label: '本轮插画' }]
  const placements = [{ slot: 'cover', resourceId }]
  stagePanelBatch(frames, { updates: [{ ...hp('second', 2), placements }] })
  expect(() => stagePanelBatch(frames, { updates: [{ ...hp('panel', -2), placements }] })).toThrow('同一资源')
  expect(result()).toEqual([5, 7])
  b.update = { mode: 'external', model: null }
  expect(() => stagePanelBatch(frames, { updates: [hp('second', 1)] })).toThrow('未启用工具更新')
})

it('按钮启动寻访后，外部结算能在同一轮推进阶段并保存候选', async () => {
  const frame = panelInput()
  frame.update = { mode: 'external', model: null }
  frame.view.design.fields = [
    { id: 'phase', label: '进度', kind: 'choice', choices: ['待机', '寻访中', '待选择'], initial: '待机', model: true },
    { id: 'offers', label: '候选', kind: 'list', initial: [], model: true },
  ]
  frame.origin = frame.base = { phase: '寻访中', offers: [] }
  frame.inputActions.push({ id: 'gift', label: '寻访', event: '开始寻访。', changes: [{ field: 'phase', before: '待机', value: '寻访中' }] })
  const turn = statusTurn(frame, null, '三位 **候选** 已核定：甲、乙、丙。请选一位。', true)
  let material: unknown
  const result = await settleStatus(turn, { model: testModel, signal: new AbortController().signal, options: {}, budget: { requests: 1, calls: 1 },
    streamFn: (_model, context) => {
      material = context.messages.find(message => message.role === 'user')?.content
      const response = assistant('')
      response.stopReason = 'toolUse'
      response.content = [{ type: 'toolCall', id: 'settle', name: 'update_panel', arguments: { changes: [
        { field: 'phase', value: '待选择' }, { field: 'offers', value: ['甲', '乙', '丙'] },
      ] } }]
      return responseStream(response)
    },
  })
  expect(result).toMatchObject({ state: 'applied', values: { phase: '待选择', offers: ['甲', '乙', '丙'] } })
  const input = JSON.parse(String(material))
  expect(input).toMatchObject({ initial: frame.base, alreadyApplied: [{ label: '寻访', changes: frame.inputActions[0].changes }] })
  expect(input).not.toHaveProperty('evidenceRequired')
})

it('工具以动作后的数值为起点，重复赋值不扣数，新增消耗无需逐字引用', () => {
  const frame = panelInput()
  frame.inputActions.push({ id: 'rest', label: '休息', event: '刚休息过', changes: [{ field: 'hp', before: 4, value: 5 }] })
  stagePanelProposal(frame, { changes: [{ field: 'hp', value: 5, evidence: '刚休息过' }] })
  expect(statusTurn(frame, null, '体力恢复到 5。', true)).toMatchObject({ state: 'applied', values: { hp: 5 }, optionsIssue: undefined })
  stagePanelProposal(frame, { changes: [{ field: 'hp', delta: -1 }] })
  expect(statusTurn(frame, null, '搬运木箱后又消耗一点。', true).values.hp).toBe(4)
})

it('仅投递也能外部调用，模型只看到可引用的元数据，不会收到本机图片 ID', async () => {
  const frame = panelInput(), resourceId = crypto.randomUUID(), assetId = crypto.randomUUID()
  frame.update = { mode: 'external', model: null }
  frame.protectedFields = ['hp']
  frame.candidates = [{ resourceId, assetId, label: '附图', type: 'image' }]
  const turn = statusTurn(frame, '放到封面', '好。', true)
  expect(turn.state).toBe('pending')
  const placements = [{ slot: 'cover', resourceId }]
  const result = await settleStatus(turn, { model: testModel, signal: new AbortController().signal, options: {}, budget: { requests: 1, calls: 1 },
    streamFn: (_model, context) => {
      const [tool] = getCurrentTools(context.messages)
      expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(['placements'])
      expect(JSON.stringify(context.messages)).toContain(resourceId)
      expect(JSON.stringify(context.messages)).not.toContain(assetId)
      const response = assistant('')
      response.stopReason = 'toolUse'
      response.content = [{ type: 'toolCall', id: 'cover', name: tool.name, arguments: { placements } }]
      return responseStream(response)
    },
  })
  expect(result).toMatchObject({ state: 'applied', placements, values: { hp: 5 } })
})

const used = { requests: 1, calls: 0, milliseconds: 10_000 }

describe('状态面板结算预算', () => {
  it('未配置时没有总时限或单次请求时限', () => {
    expect(statusBudget(undefined, used)).toMatchObject({ milliseconds: undefined, requestMilliseconds: undefined })
  })

  it('使用完整的配置剩余时间，不另加固定上限', () => {
    expect(statusBudget({ milliseconds: 240_000, requestMilliseconds: 120_000 }, used))
      .toMatchObject({ milliseconds: 230_000, requestMilliseconds: 120_000 })
    expect(statusBudget({ milliseconds: 10_000 }, used)).toBeNull()
  })
})
