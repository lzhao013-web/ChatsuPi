import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { createHarness } from '../../test-fixtures/chat-service'
import { assistant, responseStream } from '../../test-fixtures/pi'
import { ReplyResourceStore } from '../storage/reply-resources'

it('替换中只撤下 A 的展示，B 失败后恢复，重试 C 不借用 A 的产出，切回 A 不发请求', async () => {
  const { service, db, sessionId, localId, setStream, waitRun, capturedInputs } = await createHarness()
  const workspace = async () => {
    const state = await service.query.workspace(sessionId)
    if (!state.session) throw new Error('工作区没有会话')
    return state
  }
  setStream(() => responseStream(assistant('A 原文')))
  const a = await service.command({ type: 'send', text: '提问', sessionId, version: (await workspace()).session.version })
  if (a.kind !== 'run') throw new Error('未启动 A')
  const initial = (await waitRun(a.id)).session!
  const messageId = initial.messages.at(-1)!.id
  const resource = { id: randomUUID(), label: 'A 附文', messageId, versionKey: a.id, owner: { entityId: initial.entityId, instanceId: localId }, content: { kind: 'text' as const, value: '只属于 A' } }
  new ReplyResourceStore(db).publish(sessionId, resource)
  await service.command({ type: 'message.save', sessionId, version: initial.version, messageId, role: 'assistant', enabled: true, text: 'A 编辑' })
  const saved = await workspace()
  expect(saved.inlineResourceIds).toContain(resource.id)
  const replace = { type: 'regenerate' as const, messageId, sessionId, version: saved.session.version }
  const preview = await service.previewInput(replace)
  expect(preview.ok).toBe(true)
  expect(JSON.stringify(preview)).not.toContain('A 编辑')
  const stream = new AssistantMessageEventStream()
  const thinking = assistant('')
  thinking.content = [{ type: 'thinking', thinking: 'B 正在思考' }]
  stream.push({ type: 'start', partial: thinking })
  stream.push({ type: 'thinking_delta', contentIndex: 0, delta: 'B 正在思考', partial: thinking })
  setStream(() => stream)
  const b = await service.command(replace)
  if (b.kind !== 'run') throw new Error('未启动 B')
  try {
    await expect.poll(async () => (await workspace()).active.find(run => run.runId === b.id)?.phase).toBe('thinking')
    const pending = await workspace()
    expect(pending.session.messages.at(-1)).toMatchObject({ runId: a.id, text: 'A 编辑' })
    expect(pending.replySelections.at(-1)?.focus).toEqual({ kind: 'attempt', runId: b.id })
    expect(pending.replyResources).toContainEqual(resource)
    expect.soft(pending.inlineResourceIds).not.toContain(resource.id)
    expect(capturedInputs.at(-1)).not.toContain('A 编辑')
  } finally {
    stream.push({ type: 'error', reason: 'error', error: { ...assistant(''), stopReason: 'error', errorMessage: 'B 失败' } })
  }
  const failed = await waitRun(b.id)
  expect(failed.executions.at(-1)?.status).toBe('failed')
  expect((await workspace()).inlineResourceIds).toContain(resource.id)
  setStream(() => responseStream(assistant('C 正文')))
  const c = await service.command({ type: 'retry', runId: b.id, sessionId, version: failed.session!.version })
  if (c.kind !== 'run') throw new Error('未启动 C')
  await waitRun(c.id)
  const final = await workspace()
  expect(final.session.messages.map(m => m.text)).toEqual(['提问', 'C 正文'])
  expect(final.replySelections.at(-1)).toMatchObject({ replyId: messageId, versionRunIds: [a.id, c.id], attemptIds: [a.id, b.id, c.id] })
  expect.soft(final.inlineResourceIds).not.toContain(resource.id)
  const requests = capturedInputs.length
  await service.command({ type: 'message.version', sessionId, version: final.session.version, messageId, runId: a.id })
  const restored = await workspace()
  expect(restored.session.messages.at(-1)?.text).toBe('A 编辑')
  expect(restored.inlineResourceIds).toContain(resource.id)
  expect(capturedInputs).toHaveLength(requests)
})

it.each(['regenerate', 'continue'] as const)('%s 触顶保留手动改写，只在尝试记录中存放截断的文字', async type => {
  const { service, sessionId, setStream, waitRun, capturedInputs } = await createHarness()
  const target = async () => ({ sessionId, version: (await service.load(sessionId)).session!.version })
  const a = await service.command({ type: 'generate', ...await target() })
  if (a.kind !== 'run') throw new Error('未开始生成')
  const messageId = (await waitRun(a.id)).session!.messages.at(-1)!.id
  await service.command({ type: 'message.save', ...await target(), messageId, enabled: true, role: 'assistant', text: '保留原文' })
  setStream(() => responseStream({ ...assistant('截断的输出'), stopReason: 'length' }))
  const b = await service.command({ type, messageId, ...await target() })
  if (b.kind !== 'run') throw new Error('未开始生成')
  const after = await waitRun(b.id)
  if (!after.session) throw new Error('未读取会话')
  expect(after.session.messages.at(-1)).toMatchObject({ text: '保留原文', edited: true, runId: a.id })
  expect(after.executions.at(-1)).toMatchObject({ status: 'failed', outputMessageId: null, text: '截断的输出' })
  expect(after.replySelections.at(-1)).toMatchObject({ focus: { kind: 'saved', runId: a.id }, versionRunIds: [a.id] })
  expect(capturedInputs).toHaveLength(2)
})

it('续跑、从头重试、再次续跑：只接回最后一次从头生成的工具批次、记忆与资源', async () => {
  const { db, service, sessionId, localId, planToolThenAnswer, waitRun, capturedInputs, setStream } = await createHarness()
  const resources = new ReplyResourceStore(db)
  const target = async () => ({ sessionId, version: (await service.load(sessionId)).session!.version })
  const fail = async (key: string, intent: { type: 'generate' } | { type: 'retry' | 'resume'; runId: string }) => {
    planToolThenAnswer([{ id: `call-${key}`, args: { operation: 'upsert', book: localId, key, content: `记忆-${key}` } }], 'error')
    const run = await service.command({ ...await target(), ...intent })
    if (run.kind !== 'run') throw new Error('未启动')
    const state = await waitRun(run.id)
    expect(state.generation.resume).toMatchObject({ runId: run.id, issue: null })
    const messageId = state.executions.at(-1)!.replyId!
    resources.publish(sessionId, { id: randomUUID(), messageId, versionKey: run.id, owner: { entityId: state.session!.entityId, instanceId: localId },
      label: key, content: { kind: 'text', value: `附文-${key}` } })
    return run.id
  }
  const first = await fail('r1', { type: 'generate' })
  const second = await fail('r2', { type: 'resume', runId: first })
  const third = await fail('r3', { type: 'retry', runId: second })
  const resume = { ...await target(), type: 'resume' as const, runId: third }
  const before = await service.load(sessionId)
  const preview = await service.previewInput(resume)
  if (!preview.ok) throw new Error(preview.error)
  const groups = before.toolGroups.map(g => g.id)
  expect(preview.sources.filter(s => groups.includes(s.id)).map(s => s.id)).toEqual([groups[2]])
  setStream(() => responseStream(assistant('第四次完成')))
  const fourth = await service.command(resume)
  if (fourth.kind !== 'run') throw new Error('未启动续跑')
  const done = await waitRun(fourth.id)
  expect(capturedInputs.at(-1)).not.toMatch(/call-r[12]|记忆-r[12]/)
  expect(capturedInputs.at(-1)).toContain('call-r3')
  expect(done.toolCalls).toEqual(before.toolCalls)
  expect(done.toolGroups.filter(group => !group.otherVersion).map(group => group.runId)).toEqual([third])
  expect(done.memoryBooks.find(book => book.instanceId === localId)?.entries.map(e => e.key)).toEqual(['r3'])
  const visible = done.replyResources!.filter(resource => done.inlineResourceIds?.includes(resource.id))
  expect(visible).toMatchObject([{ versionKey: fourth.id, label: 'r3' }])
  expect(done.replyResources).toHaveLength(4)
  const reply = done.session!.messages.at(-1)!
  const fork = await service.command({ ...await target(), type: 'session.fork', messageId: reply.id })
  if (fork.kind !== 'session') throw new Error('未完成分叉')
  const copy = await service.load(fork.id)
  expect(copy.session!.messages.at(-1)).toMatchObject({ id: reply.id, text: '第四次完成', runId: null })
  expect(copy.executions).toEqual([])
  expect(copy.replyResources).toMatchObject([{ messageId: reply.id, versionKey: 'manual', label: 'r3' }])
  await service.command({ ...await target(), type: 'message.delete', messageId: reply.id })
  const deleted = await service.load(sessionId)
  expect(deleted.toolCalls).toEqual(before.toolCalls)
  expect(deleted.memoryBooks.find(book => book.instanceId === localId)?.entries).toEqual([])
  expect((await service.load(fork.id)).inlineResourceIds).toEqual(copy.inlineResourceIds)
})
