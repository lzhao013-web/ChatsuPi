import { randomUUID } from 'node:crypto'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { expect, it, vi } from 'vitest'
import { createHarness } from '../../test-fixtures/chat-service'
import { assistant, responseStream } from '../../test-fixtures/pi'
import type { SessionSettings } from '../contracts/configuration'

async function room(settings: Partial<SessionSettings> = {}) {
  const { service, sessionId: direct, setStream, events } = await createHarness()
  const a = service.query.settingsSession(direct).entityId
  async function member(name: string) {
    const result = await service.command({ type: 'entity.create', name, presetId: null })
    if (result.kind !== 'entity') throw new Error('未创建成员')
    return result.id
  }
  const b = await member('乙'), c = await member('丙')
  const scene = await service.command({ type: 'scene.create', name: '会议', memberIds: [a, b, c], background: '' })
  if (scene.kind !== 'session') throw new Error('未创建场景')
  const sessionId = scene.id, session = () => service.query.settingsSession(sessionId)
  await service.command({ type: 'session.settings', sessionId, version: session().version, settings: { ...session().settings, ...settings } })
  const run = async (replies: (string | AssistantMessageEventStream | { memberId: string; autoSpeak?: boolean })[], auto = false) => {
    let index = 0
    setStream(() => {
      const next = replies[index++]
      if (next instanceof AssistantMessageEventStream) return next
      if (typeof next === 'string') return responseStream(assistant(next))
      const msg = assistant('')
      if (next) {
        msg.content = [{ type: 'toolCall', name: 'handoff', id: randomUUID(), arguments: { ...next } }]
        msg.stopReason = 'toolUse'
      } else msg.stopReason = 'error'
      return responseStream(msg)
    })
    const target = { sessionId, version: session().version }
    await service.command(auto ? { ...target, type: 'scene.auto-reply' } : { ...target, type: 'send', text: '开始' })
    return vi.waitFor(async () => {
      const state = await service.load(sessionId)
      expect(state.active).toHaveLength(0)
      expect(state.sceneTurn).toBeNull()
      expect(events.some(e => e.type === 'tool.approval')).toBe(false)
      return state
    })
  }
  return { service, direct, sessionId, a, b, c, run }
}

it('普通发送后按移交接话，不再移交就停，不额外选人', async () => {
  const { a, b, c, run } = await room({ sceneSpeakerMode: 'model' })
  const state = await run(['1', { memberId: c }, '请丙说', { memberId: b }, '请乙说', '结束'])
  expect(state.session!.messages.map(m => m.speaker?.id)).toEqual([undefined, a, c, b])
  expect(state.session!.scene).toMatchObject({ memberIds: [a, b, c], nextSpeakerId: c })
})

it.each([true, false])('交替移交共用自动接话上限，手动启动自动接话：%s', async auto => {
  const { a, c, run } = await room({ autoReplyLimit: 2 })
  const state = await run([{ memberId: c }, '甲', { memberId: a }, '丙', { memberId: c }, '甲再说'], auto)
  expect(state.session!.messages.flatMap(m => m.speaker?.id ?? [])).toEqual(auto ? [a, c] : [a, c, a])
})

it.each([true, false])('会话或调用只点名时保留下一位，不触发自动接话：%s', async autoHandoff => {
  const { c, run } = await room({ autoHandoff, sceneSpeakerMode: 'model' })
  const state = await run(['1', { memberId: c, autoSpeak: !autoHandoff }, '请丙说'])
  expect(state.session!.scene).toMatchObject({ nextSpeakerId: c, speakerPinned: true })
  expect(state.session!.messages).toHaveLength(2)
})

it('单聊和关闭移交的会话不提供工具', async () => {
  const { service, direct, sessionId } = await room({ allowHandoff: false })
  for (const id of [direct, sessionId]) expect((await service.load(id)).tools.map(t => t.name)).not.toContain('handoff')
})

it('不能交给自己或场外成员，回复失败也不移交', async () => {
  const { a, b, c, run } = await room()
  const state = await run([{ memberId: a }, { memberId: randomUUID() }, '正常回复'])
  expect(state.session!.scene!.nextSpeakerId).toBe(b)
  const failed = await run([{ memberId: c }])
  expect(failed.session!.scene!.nextSpeakerId).toBe(b)
})

it('停止自动接话后不执行正在发言的成员已提交的移交', async () => {
  const { service, sessionId, a, b, c, run } = await room()
  const pending = new AssistantMessageEventStream()
  const finished = run([{ memberId: c }, '请丙说', { memberId: b }, pending])
  const activityId = await vi.waitFor(async () => {
    const state = await service.load(sessionId)
    expect(state.active[0]?.speakerId).toBe(c)
    expect(state.toolCalls.some(call => call.runId === state.active[0].runId && call.status === 'succeeded')).toBe(true)
    return state.sceneTurn!.id
  })
  await service.command({ type: 'scene.stop-turn', sessionId, activityId })
  pending.push({ type: 'error', reason: 'aborted', error: { ...assistant(''), stopReason: 'aborted' } })
  const state = await finished
  expect(state.session!.messages.flatMap(m => m.speaker?.id ?? [])).toEqual([a])
  expect(state.session!.scene!.nextSpeakerId).toBe(c)
})
