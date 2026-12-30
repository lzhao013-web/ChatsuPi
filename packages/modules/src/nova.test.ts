import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { sceneFileSchema } from '@chatsupi/core/exchange'
import { ModuleRegistry } from '@chatsupi/core/modules'
import type { Cells } from '@chatsupi/core/data-table'
import { evaluateStatusAction } from '@chatsupi/core/status-panel'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import { registerBuiltinModules } from './index'
import { sceneMemberManagement } from './scene-member-tools'
import type { ConfigurationActions } from './configuration-tools'

async function nova() {
  const modules = new ModuleRegistry()
  registerBuiltinModules(modules, { hasKey: () => false, readKey: () => '' }, async () => { throw new Error('不应绘图') })
  const { service, waitRun, setStream, capturedInputs } = await createHarness(undefined, modules)
  modules.register(sceneMemberManagement({ members: service.memberActions } as unknown as ConfigurationActions))
  const { content, images } = JSON.parse(readFileSync(new URL('../../../examples/official/sources/nova.json', import.meta.url), 'utf8'))
  const file = sceneFileSchema.parse({ format: 'chatsupi.scene', version: 1, content: { ...content, images } })
  const scene = await service.command({ type: 'scene.import', file })
  if (scene.kind !== 'session') throw new Error('未导入新星')
  const state = await service.load(scene.id)
  const sessions = state.sessions.filter(s => s.sceneId === scene.sceneId)
  const room = (title: string) => sessions.find(s => s.title === title)!.id
  const target = (sessionId: string) => ({ sessionId, version: service.query.settingsSession(sessionId).version })
  const table = (name: string) => state.currentEntity!.instances.find(i => i.name === `新星｜${name}`)!.instanceId
  const read = async (title: string, name: string) => {
    const result = await service.command({ type: 'table.page', ...target(room(title)), instanceId: table(name), offset: 0, archived: false, search: '' })
    if (result.kind !== 'table') throw new Error('没有记录')
    return result.page.rows
  }
  const panel = async (title: string, name: string) => {
    const current = await service.load(room(title))
    const panels = Object.values(current.memberViews!).flatMap(member => member.panels)
    return panels.find(p => p.label.endsWith('｜' + name))!
  }
  const act = async (title: string, name: string, action: string, values: Cells, row?: { id: string; revision: string }) => {
    const id = room(title)
    let sent = false
    setStream(() => {
      if (sent) return responseStream(assistant('已核对。'))
      sent = true
      const message = assistant('')
      message.content = [{ type: 'toolCall', name: 'data_act', id: randomUUID(), arguments: {
        table: table(name), action, values, ...(row && { id: row.id, revision: row.revision }),
      } }]
      message.stopReason = 'toolUse'
      return responseStream(message)
    })
    const run = await service.command({ type: 'send', ...target(id), text: '核对记录' })
    if (run.kind !== 'run') throw new Error('未启动新星会话')
    const result = await waitRun(run.id, id)
    const call = result.toolCalls.find(c => c.runId === run.id)
    expect(call?.status, call?.result).toBe('succeeded')
  }
  return { service, sessions, room, target, panel, act, read, capturedInputs }
}

it('新星：接取、实到、交单、验收和收款跨地点沿用一张原单，账务不外泄', async () => {
  const { service, room, panel, act, read, sessions, capturedInputs } = await nova()
  expect(sessions).toHaveLength(7)
  for (const { id } of sessions) {
    const state = await service.load(id)
    for (const member of Object.values(state.memberViews!)) for (const p of member.panels) {
      for (const result of Object.values(p.content ?? {})) expect(result, p.label).not.toHaveProperty('issue')
    }
  }
  expect(capturedInputs).toHaveLength(0)
  const hall = '战术室', field = '海岬市·室外', office = '董事长办公室', home = '董事长卧室'
  const directory = (await service.load(room(hall))).tools.filter(t => t.name.startsWith('data_')).map(t => t.description).join('')
  expect(directory).not.toMatch(/财务流水|召唤记录|研究项目|提交行动结果/)
  expect((await service.load(room('英雄宿舍·伽米'))).tools.some(t => t.name.startsWith('data_'))).toBe(false)
  const number = '1-2'
  await act(hall, '委托簿', 'take', { number, name: '码头巡查', due: 4, terms: '巡查码头，报告异常，12000 元', team: '伽米' })
  expect((await panel(hall, '委托大厅')).content?.active).toEqual({ kind: 'number', value: 1 })
  expect((await panel(home, '经营日程')).content?.soon).toMatchObject({ value: { rows: [[number, '码头巡查', 4, '已接']] } })
  expect(await read(office, '出勤记录')).toEqual([])
  const job = async () => (await read(field, '委托簿'))[0]
  await act(field, '委托簿', 'start', {}, await job())
  await act(field, '出勤记录', 'arrive', { key: '1-2/伽米', hero: '伽米', number, day: 1 })
  await act(field, '委托簿', 'report', { result: '已巡查' }, await job())
  expect((await panel(hall, '委托大厅')).content?.review).toMatchObject({ value: { rows: [[number, '码头巡查', '已巡查']] } })
  await act(field, '委托簿', 'accept', { result: '验收通过' }, await job())
  const report = async () => (await panel(office, '经营总览')).content!
  expect(await report()).toMatchObject({ active: { value: 0 }, pending: { value: { rows: [[number, '伽米', 1]] } }, cash: { value: 50000 } })
  await act(office, '财务流水', 'due_in', { key: '1-2/合同', number, amount: 12000, day: 1, memo: '已验收' })
  expect(await report()).toMatchObject({ cash: { value: 50000 }, ar: { value: 12000 } })
  const due = (await read(office, '财务流水')).find(row => row.values.kind === '待收')!
  await act(office, '财务流水', 'collect', { day: 2, memo: '到账确认' }, due)
  expect(await report()).toMatchObject({ cash: { value: 62000 }, ar: { value: 0 }, received: { value: 12000 } })
  await act(office, '财务流水', 'due_out', { key: '1-2/伽米', number, amount: 3000, day: 2, memo: '出勤费' })
  await act(office, '出勤记录', 'checked', {}, (await read(office, '出勤记录'))[0])
  expect(await report()).toMatchObject({ pending: { value: { total: 0 } }, ap: { value: -3000 }, cash: { value: 62000 } })
  const bill = (await read(office, '财务流水')).find(row => row.values.kind === '待付')!
  await act(office, '财务流水', 'settle', { day: 3, memo: '已付' }, bill)
  expect(await report()).toMatchObject({ cash: { value: 59000 }, ap: { value: 0 }, net: { value: 9000 }, paid: { value: -3000 } })
  expect(await read(hall, '委托簿')).toHaveLength(1)
}, 30000)

it('新星：券和能量直接控制原召唤按钮，旧页面不能再次用券，名册、招募与研究按成员显示', async () => {
  const { service, room, target, panel, act, read } = await nova()
  const home = '董事长卧室', hall = '战术室', lab = '研究室'
  const initial = await panel(home, '万界英雄召唤')
  const gift = initial.design.actions!.find(a => a.id === 'gift')!
  expect(evaluateStatusAction(initial.design.fields, initial.values, gift, false, initial.content).ok).toBe(true)
  const [ticket] = await read(home, '召唤记录')
  await act(home, '召唤记录', 'gift', { name: '守夜人', day: 1 }, ticket)
  const current = await panel(home, '万界英雄召唤')
  expect(current.content).toMatchObject({ ticket: { value: 0 }, roster: { value: ['守夜人'] }, ep: { value: 0 } })
  expect(evaluateStatusAction(current.design.fields, current.values, gift, false, current.content).ok).toBe(false)
  const state = await service.load(room(home))
  expect(() => service.command({ type: 'status.action', ...target(room(home)), instanceId: initial.instanceId, groupId: initial.groupId,
    globalRevision: state.global.revision, entityRevision: initial.entityRevision, actionId: 'gift' })).toThrow('券已使用')
  await act(home, '召唤记录', 'earn', { key: '1-2/敌人', day: 1, name: '行动成果', ep: 40 })
  expect((await panel(home, '万界英雄召唤')).content).toMatchObject({ ep: { value: 40 }, total: { value: 40 } })
  await act(home, '召唤记录', 'grow', { key: '成长-1', day: 1, name: '守夜人', ep: 30 })
  expect((await panel(home, '万界英雄召唤')).content).toMatchObject({ ep: { value: 10 }, total: { value: 40 } })
  await act(hall, '招募记录', 'recommend', { name: '新人', day: 1, brief: '防御', offer: '待谈' })
  expect((await panel(hall, '战术室·招募进度')).content?.leads).toMatchObject({ value: { rows: [['新人', '候选', '待谈', '待谈']] } })
  const hero = (await read(lab, '英雄名册')).find(row => row.values.name === '丹朱')!
  await act(lab, '英雄名册', 'state', { state: '受限', note: '等待复查' }, hero)
  expect((await panel(hall, '战术室·英雄名册')).content?.hold).toMatchObject({ value: [expect.stringContaining('丹朱')] })
  await act(lab, '研究项目', 'start', { code: '研-1-1', start: 1, due: 3, subject: '丹朱训练', budget: 2000 })
  expect((await panel(lab, '研究室·评估与成长')).content?.running).toMatchObject({ value: { rows: [['研-1-1', '丹朱训练', 3, 2000, '进行中']] } })
}, 30000)
