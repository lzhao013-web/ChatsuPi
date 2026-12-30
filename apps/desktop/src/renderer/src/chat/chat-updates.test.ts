import { afterEach, expect, it, vi } from 'vitest'
import type { ActiveRun, SessionChatState, ToolCallRecord, ToolGrant } from '@chatsupi/core/chat-contracts'
import { applyToolEvent, applyWorkspaceUpdate, type ToolEvent } from './chat-updates'
import { createRunStream } from './session-controls'

const run: ActiveRun = {
  sessionId: 'session', speakerId: 'speaker', runId: 'run', replyId: 'reply', userMessageId: null,
  trigger: 'generate', result: { kind: 'append' }, retriedRunId: null, worldBooks: [], regexRules: [],
  awaitingApproval: false, hasRunGrant: false, phase: 'waiting', text: '', thinking: '', sequence: 1,
}
const call: ToolCallRecord = {
  runId: run.runId, callId: 'same', step: 1, name: 'read', tool: null, args: {}, scope: '', result: '', createdAt: '', status: 'awaiting',
  approval: { id: 'approval', actor: '成员', connection: '测试', options: [] },
}
const event: ToolEvent = { type: 'tools', runId: run.runId, sessionId: run.sessionId, awaitingApproval: true, hasRunGrant: false, update: { kind: 'call', call } }
function snapshot() {
  const state: Partial<SessionChatState> = {
    selection: 'session', session: { id: run.sessionId, entityId: run.speakerId } as SessionChatState['session'], active: [run],
    toolCalls: [{ ...call, runId: 'previous', status: 'succeeded', approval: undefined }],
    runSteps: [{ runId: 'previous', sequence: 1, text: '上一轮', toolCallIds: ['same'] }], toolGroups: [], toolGrants: [],
  }
  return state as SessionChatState
}

it('延迟计数只更新对应的工作区快照，不覆盖其他会话或同一会话的新估算', () => {
  const state = snapshot()
  state.contextUsage = { contextWindow: 500, source: 'manual', estimatedInputTokens: null, tokensBySource: {}, toolGroupIds: [], pendingId: 'current' }
  const ready = { type: 'context.usage' as const, sessionId: run.sessionId, pendingId: 'current', estimate: { total: 31, tokensBySource: { a: 31 } } }
  expect(applyWorkspaceUpdate(state, { ...ready, sessionId: 'other' })).toBe(state)
  expect(applyWorkspaceUpdate(state, { ...ready, pendingId: 'previous' })).toBe(state)
  const next = applyWorkspaceUpdate(state, ready)
  expect(next.contextUsage).toMatchObject({ estimatedInputTokens: 31, tokensBySource: { a: 31 }, contextWindow: 500 })
  expect(next.contextUsage?.pendingId).toBeUndefined()
  expect(applyWorkspaceUpdate(next, { ...ready, estimate: null })).toBe(next)
})

it('重放读取期间的审批和执行通知，移除过期审批并保留旧运行的同名调用', () => {
  const state = snapshot()
  const grant: ToolGrant = {
    id: 'grant', actorId: run.speakerId, duration: 'run', range: 'all', effect: 'allow', instanceId: 'instance',
    connection: '测试', connectionKey: 'key', key: 'scope', scope: '本轮', toolId: 'read', toolLabel: '读取', toolKey: 'read', createdAt: '',
  }
  const executing = { ...call, status: 'executing' as const }
  delete executing.approval
  const approved: ToolEvent = { ...event, awaitingApproval: false, hasRunGrant: true, update: { kind: 'call', call: executing, grant } }
  const pending = applyToolEvent(state, event)
  expect(pending.active[0].awaitingApproval).toBe(true)
  const next = [event, approved, approved].reduce(applyToolEvent, pending)
  expect(next.active[0]).toMatchObject({ awaitingApproval: false, hasRunGrant: true })
  expect(next.toolCalls).toEqual([state.toolCalls[0], executing])
  expect(next.toolCalls[0]).toBe(state.toolCalls[0])
  expect(next.toolCalls[1].approval).toBeUndefined()
  expect(next.toolGrants).toEqual([grant])
  expect(next.runSteps).toBe(state.runSteps)
  expect(next.session).toBe(state.session)
})

it('步骤修订替换本轮同序号的步骤，不重复显示失败批次的文字', () => {
  const state = snapshot()
  const step = { runId: run.runId, sequence: 1, text: '准备读取', toolCallIds: ['same'] }
  const initial = applyToolEvent(state, { ...event, awaitingApproval: false, update: { kind: 'step', step: { ...step, textInReply: true } } })
  const corrected = { ...step, toolTextOmitted: true as const }
  const next = applyToolEvent(initial, { ...event, awaitingApproval: false, update: { kind: 'step', step: corrected } })
  expect(next.runSteps).toEqual([state.runSteps[0], corrected])
  expect(next.toolCalls).toBe(state.toolCalls)
})

it('切换会话后后台授权只更新导航标记，已结束的运行不再接收增量', () => {
  const state = snapshot()
  const other = { ...state, session: { ...state.session, id: 'other' } }
  const next = applyToolEvent(other, event)
  expect(next.active[0].awaitingApproval).toBe(true)
  expect(next.toolCalls).toBe(other.toolCalls)
  const finished = { ...state, active: [] }
  expect(applyToolEvent(finished, event)).toBe(finished)
})

it('场景中只向发言成员追加工具历史组，重复通知不重复添加', () => {
  const state = snapshot()
  const group = { runId: run.runId, id: 'group', enabled: false, beforeMessageId: null, messages: [] }
  const saved: ToolEvent = { ...event, awaitingApproval: false, update: { kind: 'group', group } }
  const other = { ...state, session: { ...state.session, entityId: 'other', scene: { id: 'scene' } } } as SessionChatState
  expect(applyToolEvent(other, saved).toolGroups).toEqual([])
  expect(applyToolEvent(applyToolEvent(state, saved), saved).toolGroups).toEqual([group])
})

afterEach(() => vi.unstubAllGlobals())

it('连续正文按帧合并，仍可取得完整文字和最新阶段', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const stream = createRunStream()
  const render = vi.fn()
  const off = stream.subscribe(render)
  const output = { type: 'progress' as const, runId: run.runId, sessionId: run.sessionId, text: '答', thinking: '', sequence: 1, phase: 'output' as const }
  expect(stream.publish(output)).toBe(true)
  expect(stream.publish({ ...output, text: '答案' })).toBe(false)
  expect(frames).toHaveLength(1)
  frames[0](0)
  expect(render).toHaveBeenCalledOnce()
  expect(stream.current(run).text).toBe('答案')
  const another = { ...run, sessionId: 'another' }
  expect(stream.current(another)).toBe(another)
  const nextStep = { ...run, sequence: 2 }
  expect(stream.current(nextStep)).toBe(nextStep)
  off()
  expect(stream.publish({ ...output, phase: 'tools' })).toBe(true)
  expect(stream.current(run).phase).toBe('tools')
  stream.finish(run.runId)
  expect(stream.current(run)).toBe(run)
})
