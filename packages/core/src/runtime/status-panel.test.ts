import { describe, expect, it } from 'vitest'
import { getCurrentTools, type ToolCall } from '@earendil-works/pi-ai'
import { settleStatus, statusBudget } from './status-panel'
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
      expect(tool.name).toBe(withChanges ? 'propose_status_update' : 'propose_panel_options')
      expect(tool.parameters).toMatchObject({ properties: { actions: { type: 'array', maxItems: 4, items: { properties: { id: { pattern: '^[a-z][a-z0-9_]{0,31}$' }, effect: expect.any(Object) } } } } })
      const { required } = tool.parameters as { required: string[] }
      expect(required).toEqual([withChanges ? 'changes' : 'actions'])
      const response = assistant('')
      response.stopReason = 'toolUse'
      response.content = [{ type: 'toolCall', id: 'options', name: tool.name, arguments: args }]
      return responseStream(response)
    },
  })
}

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
