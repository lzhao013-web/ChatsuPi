import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { chatCommandSchema } from '@chatsupi/core/chat-contracts'
import { checkSummary, inventoryOffer, type Check } from '@chatsupi/core/dice'
import { panelUpdateSchema } from '@chatsupi/core/status-panel'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import { resolveCheck } from '../../core/src/runtime/dice'
import { dice } from './dice'
import { statusPanel } from './status-panel'

const sheet = { ...dice.defaultConfig, hp: 3, money: 4, equipment: '火把、火把、绳子', skills: '攀爬、游泳' }
const check: Check = { ability: '敏捷', skill: '攀爬', dc: 12, goal: '翻过围墙', risk: '跌落', damage: 4, spend: 2, reward: 7, consume: '火把' }
const instanceId = randomUUID()
const view = { instanceId, entityRevision: 1, sheet }

async function setup() {
  const h = await createHarness()
  h.registry.register(dice)
  const { service, sessionId } = h
  const load = () => service.load(sessionId)
  const entity = (await load()).currentEntity!
  const instance = { instanceId, moduleId: dice.moduleId, name: '旅人', configVersion: 1, enabled: true, config: sheet }
  await service.command({ type: 'entity.save', ...entity, instances: [...entity.instances, instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const target = async () => ({ sessionId, version: (await load()).session!.version })
  expect((await load()).dice).toBeUndefined()
  await service.command({ type: 'module.include', instanceId, ...await target() })
  const { entityRevision } = (await load()).dice!
  const roll = async () => ({ type: 'dice.roll' as const, ...await target(), entityRevision, instanceId, check: { ...check, dc: 30 } })
  return { ...h, load, target, roll }
}

describe('骰子与检定', () => {
  it('加值由角色卡决定，刚好达标才算成功。尝试只消耗一件，伤害和收款按结果互斥结算', () => {
    const win = resolveCheck(view, check, () => 8), loss = resolveCheck(view, check, () => 7)
    expect(win.record).toMatchObject({ face: 8, modifier: 2, bonus: 2, total: 12, success: true })
    expect(win.next).toMatchObject({ money: 9, hp: 3, equipment: '火把、绳子' })
    expect(loss.record).toMatchObject({ total: 11, success: false })
    expect(loss.next).toMatchObject({ money: 2, hp: 0, equipment: '火把、绳子' })
    const weak = resolveCheck({ ...view, sheet: { ...sheet, 敏捷: 9 } }, check, () => 8)
    expect(weak.record).toMatchObject({ modifier: -1, total: 9, success: false })
    expect(sheet.hp).toBe(3)
  })

  it('普通交易需要明确开放，仅提议实际收支。无权改写判定或生命值，同一件物品不能交出两次', () => {
    const update = (enabled: boolean) => panelUpdateSchema({ fields: [], protectedFields: [], optionKinds: ['chat.send'], withChecks: true,
      inventoryTarget: enabled ? instanceId : undefined })
    const inventory = { money: 6, add: ['银杯'], remove: ['火把', '绳子'] }
    expect(update(false).safeParse({ inventory }).success).toBe(false)
    expect(update(true).safeParse({ inventory }).success).toBe(true)
    expect(update(true).safeParse({ inventory: { ...inventory, hp: 100 } }).success).toBe(false)
    expect(inventoryOffer(sheet, inventory).next).toEqual({ ...sheet, money: 10, equipment: '火把、银杯' })
    expect(inventoryOffer(sheet, { remove: ['绳子', '绳子'] }).next).toBeUndefined()
    expect(inventoryOffer(sheet, { money: -5 }).next).toBeUndefined()
    expect(sheet.money).toBe(4)
  })

  it('缺少物品、技能或金钱时不掷骰', () => {
    const roll = vi.fn(() => 20)
    for (const change of [{ consume: '钥匙' }, { skill: '开锁' }, { spend: 5 }]) expect(() => resolveCheck(view, { ...check, ...change }, roll)).toThrow()
    expect(roll).not.toHaveBeenCalled()
  })

  it('只有启用检定的面板可以拟定检定，模型和 IPC 均不能指定点数或加值', () => {
    const command = { type: 'dice.roll', sessionId: randomUUID(), version: 1, entityRevision: 1, instanceId, check }
    const panel = (withChecks: boolean) => panelUpdateSchema({ fields: [], protectedFields: [], optionKinds: ['chat.send'], withChecks })
    const proposal = (check: Check) => ({ actions: [{ id: 'climb', label: '翻墙', effect: { kind: 'chat.send', text: '我试着翻墙。', check } }] })
    expect(chatCommandSchema.safeParse(command).success).toBe(true)
    expect(panel(false).safeParse(proposal(check)).success).toBe(false)
    expect(panel(true).safeParse(proposal(check)).success).toBe(true)
    for (const patch of [{ face: 20 }, { bonus: 5 }, { success: true }, { dc: 31 }, { dc: 1.5 }, { damage: -1 }]) {
      const changed = { ...check, ...patch }
      expect(chatCommandSchema.safeParse({ ...command, check: changed }).success).toBe(false)
      expect(panel(true).safeParse(proposal(changed)).success).toBe(false)
    }
  })

  it('生成失败、重试和重新生成使用同一份裁定，不重复扣费，过期请求不能重放', async () => {
    const { load, service, roll, target, setStream, waitRun, capturedInputs } = await setup()
    setStream(() => responseStream({ ...assistant(''), stopReason: 'error', errorMessage: '测试失败' }))
    const command = await roll()
    const result = await service.command(command)
    if (result.kind !== 'dice') throw new Error('没有返回裁定')
    expect(result.record.success).toBe(false)
    expect(result.record.face).toBeGreaterThanOrEqual(1)
    expect(result.record.face).toBeLessThanOrEqual(20)
    const failed = await waitRun((await load()).executions.at(-1)!.id)
    expect(failed.dice!.sheet).toMatchObject({ hp: 0, money: 2, equipment: '火把、绳子' })
    expect(() => service.command(command)).toThrow('会话已更新')
    setStream(() => responseStream(assistant('你摔了下来。')))
    const retry = await service.command({ type: 'retry', ...await target(), runId: failed.generation.retry!.runId })
    if (retry.kind !== 'run') throw new Error('未重试')
    const state = await waitRun(retry.id)
    const again = await service.command({ type: 'regenerate', ...await target(), messageId: state.generation.regenerate!.messageId })
    if (again.kind !== 'run') throw new Error('未重新生成')
    const final = await waitRun(again.id)
    expect(final.session!.messages.flatMap(m => m.dice ?? [])).toEqual([result.record])
    expect(final.dice!.sheet).toEqual(failed.dice!.sheet)
    expect(capturedInputs.filter(input => input.includes(JSON.stringify(checkSummary(result.record)).slice(1, -1))).length).toBeGreaterThanOrEqual(3)
  })

  async function withPanel() {
    const h = await setup()
    const { registry, service, load, target } = h
    registry.register(statusPanel)
    const { global, currentEntity } = await load()
    const groupId = randomUUID(), styleId = randomUUID(), panelId = randomUUID()
    await service.command({ type: 'global.save', config: { ...global, statusPanels: [{ id: groupId, modelActions: ['chat.send'],
      fields: [{ id: 'place', kind: 'text', label: '地点', initial: '仓库外', model: false }],
      actions: [{ id: 'climb', label: '翻墙', openingOnly: true, effect: { kind: 'chat.send', text: '我试着翻墙。', check } }],
      styles: [{ id: styleId, name: '行动', html: '<panel-field ref="place"></panel-field><panel-actions source="fixed"></panel-actions>' }] }] } })
    const panel = { instanceId: panelId, name: '行动', enabled: true, moduleId: statusPanel.moduleId,
      configVersion: statusPanel.configVersion, config: { styleId, update: { mode: 'tool' } } }
    await service.command({ type: 'entity.save', ...currentEntity!, instances: [...currentEntity!.instances, panel], confirmedRemovedIds: [], confirmedSessionIds: [] })
    await service.command({ type: 'module.include', instanceId: panelId, ...await target() })
    return { ...h, groupId, panelId }
  }

  it('开场检定必须先确认，读取面板已保存的难度和花费，完成后不再接受同一个开场动作', async () => {
    const { service, load, target, waitRun, panelId, groupId } = await withPanel()
    const before = await load()
    const command = { type: 'status.action' as const, groupId, instanceId: panelId, actionId: 'climb', ...await target(),
      globalRevision: before.global.revision, entityRevision: before.currentEntity!.revision }
    expect(() => service.command(command)).toThrow('确认掷骰')
    expect((await load()).session!.messages).toHaveLength(0)
    const confirmed = { ...command, diceId: instanceId }
    expect(chatCommandSchema.safeParse({ ...confirmed, check: { ...check, dc: 1 } }).success).toBe(false)
    const reply = await service.command(confirmed)
    expect(reply).toMatchObject({ kind: 'dice', record: { check, total: expect.any(Number) } })
    const after = await waitRun((await load()).executions.at(-1)!.id)
    expect(after.session!.messages[0]).toMatchObject({ text: '我试着翻墙。', dice: { check } })
    expect(after.statusPanel!.design.actions).toEqual([])
    expect(() => service.command({ ...confirmed, version: after.session!.version })).toThrow('没有该动作')
  })

  it('普通交易由用户确认才入账，重新生成也不再次发放报酬', async () => {
    const { service, load, target, waitRun, setStream } = await withPanel()
    setStream(() => {
      const answer = assistant('店主收下绳子，给你六枚银币。')
      answer.stopReason = 'toolUse'
      answer.content.push({ type: 'toolCall', id: randomUUID(), name: 'update_panel', arguments: {
        inventory: { money: 6, remove: ['绳子'] }, end_turn: true,
      } })
      return responseStream(answer)
    })
    const run = await service.command({ type: 'send', text: '我把绳子卖给店主。', ...await target() })
    if (run.kind !== 'run') throw new Error('没有开始交易')
    const offered = await waitRun(run.id)
    expect(offered.dice!.sheet).toEqual(sheet)
    const next = offered.dice!.inventory?.next
    expect(next).toEqual({ ...sheet, money: 10, equipment: '火把、火把' })
    await service.command({ type: 'dice.edit', instanceId, entityRevision: offered.dice!.entityRevision, sheet: next!, ...await target() })
    expect((await load()).dice!.inventory).toBeUndefined()
    setStream(() => responseStream(assistant('你收到了六枚银币。')))
    const again = await service.command({ type: 'regenerate', messageId: offered.generation.regenerate!.messageId, ...await target() })
    if (again.kind !== 'run') throw new Error('未重新生成')
    const state = await waitRun(again.id)
    expect(state.dice!.inventory).toBeUndefined()
    expect(state.dice!.sheet).toEqual(next)
  })

  it('本局调整不污染其他会话，在行动前分叉不继承后续消耗。停用后无法再掷骰', async () => {
    const { load, service, roll, target, waitRun } = await setup()
    const { entityRevision } = (await load()).dice!
    await service.command({ type: 'message.insert', ...await target(), role: 'assistant', text: '走到墙边。' })
    await service.command({ type: 'dice.edit', instanceId, entityRevision, ...await target(), sheet: { ...sheet, money: 12 } })
    await service.command(await roll())
    const after = await waitRun((await load()).executions.at(-1)!.id)
    expect(after.dice!.sheet.money).toBe(10)
    const fork = await service.command({ type: 'session.fork', ...await target(), messageId: after.session!.messages[0].id })
    if (fork.kind !== 'session') throw new Error('未分叉')
    expect((await service.load(fork.id)).dice!.sheet.money).toBe(12)
    const another = await service.command({ type: 'session.create', entityId: after.session!.entityId })
    if (another.kind !== 'session') throw new Error('未新建会话')
    expect((await service.load(another.id)).dice!.sheet.money).toBe(4)
    await service.command({ type: 'module.state', instanceId, ...await target(), state: 'disabled' })
    expect((await load()).dice).toBeUndefined()
    const command = await roll()
    expect(() => service.command(command)).toThrow('角色卡已变更')
  })
})
