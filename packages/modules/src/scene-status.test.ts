import { randomUUID } from 'node:crypto'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { expect, it } from 'vitest'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import { statusPanel } from './status-panel'

type Changes = ({ field: string; value: string | string[] | number } | { field: string; delta: number })[]
const original = { phase: '待机', offers: [], hp: 10, score: 0 }
const first = { phase: '待选择', offers: ['首版独有甲', '首版独有乙'], hp: 8, score: 1 }
const draw: Changes = [{ field: 'phase', value: first.phase }, { field: 'offers', value: first.offers }, { field: 'hp', delta: -2 }, { field: 'score', delta: 1 }]

async function room(mode: 'tool' | 'external' = 'tool') {
  const { service, db, registry, setStream, waitRun, capturedInputs } = await createHarness()
  registry.register(statusPanel)
  const member = async (name: string) => {
    const result = await service.command({ type: 'entity.create', name, presetId: null })
    if (result.kind !== 'entity') throw Error('没有创建成员')
    return result.id
  }
  const a = await member('甲'), b = await member('乙')
  const { global } = await service.load(null)
  const id = randomUUID(), styleId = randomUUID(), instanceId = randomUUID()
  await service.command({ type: 'global.save', config: { ...global, statusPanels: [{ id, fields: [
    { id: 'phase', kind: 'choice', label: '进度', choices: ['待机', '待选择'], initial: '待机', model: true },
    { id: 'offers', kind: 'list', label: '本轮候选', initial: [], model: true },
    { id: 'hp', kind: 'number', label: '体力', min: 0, max: 100, initial: 10, model: true },
    { id: 'score', kind: 'number', label: '个人积分', min: 0, max: 100, initial: 0, model: true },
  ], styles: [{ id: styleId, html: '<panel-field ref="offers"></panel-field>', name: '抽取面板' }] }] } })
  const instance = { instanceId, moduleId: statusPanel.moduleId, name: '状态面板', enabled: true, configVersion: statusPanel.configVersion,
    config: { styleId, memberFields: ['score'], update: mode === 'tool' ? { mode } : { mode, model: null } } }
  const session = await service.command({ type: 'scene.create', name: '抽取', background: '', memberIds: [a, b], options: { instances: [instance] } })
  if (session.kind !== 'session') throw Error('没有创建场景')
  const sibling = await service.command({ type: 'scene.session', sceneId: session.sceneId! })
  if (sibling.kind !== 'session') throw Error('没有创建会话')
  const target = (sessionId = session.id) => ({ sessionId, version: service.query.settingsSession(sessionId).version })
  const panel = async (sessionId = sibling.id, memberId = a) => (await service.load(sessionId)).memberViews![memberId].panels[0]
  const edit = async (hp: number) => service.command({ type: 'status.edit', ...target(sibling.id), memberId: a, instanceId, groupId: id, changes: [{ field: 'hp', value: hp }] })
  const respond = (changes: Changes) => {
    const msg = assistant(mode === 'tool' ? '揭晓结果。' : '')
    msg.stopReason = 'toolUse'
    msg.content.push({ type: 'toolCall', id: randomUUID(), name: 'update_panel', arguments: { changes, ...(mode === 'tool' && { end_turn: true }) } })
    return responseStream(msg)
  }
  const start = async (type: 'generate' | 'regenerate' | 'continue') => {
    const r = await service.command(type === 'generate' ? { ...target(), type } : { ...target(), type, messageId: service.query.settingsSession(session.id).messages.at(-1)!.id })
    if (r.kind !== 'run') throw Error('没有启动生成')
    return r.id
  }
  const run = async (type: 'generate' | 'regenerate' | 'continue', changes?: Changes) => {
    let request = 0
    setStream(() => {
      request++
      if (mode === 'tool' ? request === 1 && changes : request === 2) return respond(changes ?? [])
      return responseStream(assistant('揭晓结果。'))
    })
    const runId = await start(type)
    const saved = await waitRun(runId, session.id)
    expect(saved.executions.at(-1)?.status).toBe('succeeded')
    return { runId, messageId: saved.session!.messages.at(-1)!.id }
  }
  const select = async (version: { runId: string; messageId: string }) => service.command({ type: 'message.version', ...target(), ...version })
  return { service, sessionId: session.id, sibling: sibling.id, b, panel, target, edit, run, start, select, db, setStream, waitRun, capturedInputs, respond }
}

it.each(['tool', 'external'] as const)('%s：替换请求撤下原版候选，切换版本同步公共值和原作者积分，不重放请求', async mode => {
  const { service, sibling, b, panel, target, run, select, capturedInputs } = await room(mode)
  const a = await run('generate', draw)
  expect((await panel()).values).toEqual(first)
  const preview = await service.previewInput({ ...target(), type: 'regenerate', messageId: a.messageId })
  if (!preview.ok) throw Error(preview.error)
  expect(preview.scope).toBe('replacement')
  expect.soft(JSON.stringify(preview.messages)).not.toContain('首版独有')
  expect((await panel()).values).toEqual(first)
  const next = capturedInputs.length
  const c = await run('regenerate', [{ field: 'offers', value: ['新版独有'] }, { field: 'hp', delta: -1 }, { field: 'score', delta: 4 }])
  expect(capturedInputs[next]).not.toContain('首版独有')
  expect(capturedInputs[next]).toContain('待机')
  if (mode === 'external') {
    const settlement: { role: string; content: string }[] = JSON.parse(capturedInputs[next + 1])
    expect(JSON.parse(settlement.find(m => m.role === 'user')!.content).initial).toEqual(original)
  }
  const second = { ...original, offers: ['新版独有'], hp: 9, score: 4 }
  expect((await panel()).values).toEqual(second)
  expect((await panel(sibling, b)).values).toEqual({ ...second, score: 0 })
  const count = capturedInputs.length
  await select(a)
  expect((await panel()).values).toEqual(first)
  await select(c)
  expect((await panel()).values).toEqual(second)
  expect(capturedInputs).toHaveLength(count)
  const empty = await run('regenerate')
  expect((await panel()).values).toEqual(original)
  await select(a)
  expect((await panel()).values).toEqual(first)
  await select(empty)
  expect((await panel()).values).toEqual(original)
})

it('替换失败不暂时回写其他会话，保留其他会话改回同值的字段', async () => {
  const { sessionId, panel, edit, capturedInputs, setStream, waitRun, start, run, select, b } = await room()
  const a = await run('generate', draw)
  const stream = new AssistantMessageEventStream()
  setStream(() => stream)
  const before = capturedInputs.length
  const pending = await start('regenerate')
  try {
    await expect.poll(() => capturedInputs.length).toBe(before + 1)
    expect((await panel(sessionId)).values).toEqual(original)
    expect((await panel(sessionId, b)).values).toEqual(original)
    expect((await panel()).values).toEqual(first)
  } finally { stream.push({ type: 'error', reason: 'error', error: { ...assistant(''), stopReason: 'error', errorMessage: '失败' } }) }
  expect((await waitRun(pending, sessionId)).executions.at(-1)?.status).toBe('failed')
  expect((await panel()).values).toEqual(first)
  await edit(42); await edit(8)
  const c = await run('regenerate', [{ field: 'score', value: 2 }])
  expect((await panel()).values).toEqual({ ...original, hp: 8, score: 2 })
  await select(a); await edit(25); await select(c)
  expect((await panel()).values).toEqual({ ...original, hp: 25, score: 2 })
})

it('续写仅更新新增部分，重写整条时撤下包含续写的版本', async () => {
  const { panel, run, select } = await room()
  const a = await run('generate', draw)
  const extension = await run('continue', [{ field: 'hp', delta: -1 }])
  expect((await panel()).values).toEqual({ ...first, hp: 7 })
  await select(a)
  expect((await panel()).values).toEqual(first)
  await select(extension)
  await run('regenerate', [{ field: 'hp', delta: -3 }])
  expect((await panel()).values).toEqual({ ...original, hp: 7 })
})

it('替换期间其他会话修改同一字段，拒绝本批更新，不把旧候选留给新版本', async () => {
  const { sessionId, run, panel, start, waitRun, edit, setStream, select } = await room()
  const a = await run('generate', draw)
  const stream = new AssistantMessageEventStream()
  setStream(() => stream)
  const runId = await start('regenerate')
  await edit(44)
  const answer = assistant('新结果')
  answer.stopReason = 'toolUse'
  answer.content.push({ type: 'toolCall', id: randomUUID(), name: 'update_panel', arguments: { end_turn: true,
    changes: [{ field: 'hp', delta: -5 }, { field: 'offers', value: ['冲突项'] }] } })
  stream.push({ type: 'start', partial: answer })
  stream.push({ type: 'done', reason: 'toolUse', message: answer })
  await waitRun(runId, sessionId)
  expect((await panel(sessionId)).current?.optionsIssue).toContain('其他会话')
  expect((await panel()).values).toEqual({ ...original, hp: 44 })
  await select(a)
  expect((await panel()).values).toEqual({ ...first, hp: 44 })
})

it('替换后外部结算失败，重试从原起点结算，切回成功版本不重算', async () => {
  const { service, sessionId, run, panel, select, setStream, target, respond, capturedInputs } = await room('external')
  const a = await run('generate', draw)
  const c = await run('regenerate', [{ field: 'hp', value: 101 }])
  expect((await panel(sessionId)).current?.state).toBe('failed')
  expect((await panel()).values).toEqual(original)
  const count = capturedInputs.length
  setStream(() => respond([{ field: 'hp', delta: -4 }]))
  await service.command({ ...target(), type: 'status.retry', runId: c.runId })
  await expect.poll(async () => (await panel(sessionId)).current?.state).toBe('applied')
  expect((await panel()).values).toEqual({ ...original, hp: 6 })
  await select(a)
  expect((await panel()).values).toEqual(first)
  await select(c)
  expect((await panel()).values).toEqual({ ...original, hp: 6 })
  expect(capturedInputs).toHaveLength(count + 1)
})

it('旧版结算缺少写入标记时按前后值识别，升级后的新修改优先', async () => {
  const { run, panel, select, db, edit, capturedInputs } = await room()
  const a = await run('generate', draw)
  db.prepare("UPDATE status_turns SET data_json=json_remove(data_json,'$.sceneOrigin') WHERE run_id=?").run(a.runId)
  db.exec("UPDATE scene_status SET writers_json='{}'")
  await edit(90)
  await run('regenerate', [{ field: 'offers', value: ['新选项'] }])
  expect(capturedInputs.at(-1)).not.toContain('首版独有')
  expect((await panel()).values).toEqual({ ...original, hp: 90, offers: ['新选项'] })
  await select(a)
  expect((await panel()).values).toEqual({ ...first, hp: 90 })
})
