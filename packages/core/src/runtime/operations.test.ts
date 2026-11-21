import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { chatCommandSchema, type RunRecord, type Session } from '../contracts/chat'
import { canRetry, continuationTarget, replacementTarget, resolveOperation } from './operations'

function fixture() {
  const messageId = randomUUID(), runId = randomUUID()
  const session: Session = {
    id: randomUUID(), entityId: randomUUID(), version: 1, title: '操作测试',
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null },
    messages: [{ id: messageId, text: '旧回复', author: 'model', status: 'complete', runId, edited: true, createdAt: '2026-11-15' }],
    context: { includedInstances: [], disabledTools: [], instanceStates: {}, variableOverrides: {}, entries: [{ id: randomUUID(), source: { kind: 'message', messageId }, enabled: false, mode: { kind: 'message', role: 'assistant' } }] },
  }
  const run: RunRecord = { id: runId, sessionId: session.id, trigger: 'regenerate', result: { kind: 'replace', messageId }, retriedRunId: null,
    status: 'failed', text: '未完成输出', error: '失败', inputJson: '{}', createdAt: '2026-11-15', requests: [], replyId: messageId, outputMessageId: null, afterMessageId: null }
  return { session, run, messageId }
}

describe('生成操作与结果目标', () => {
  it('发送和直接生成都追加，直接生成不要求存在普通历史', () => {
    const { session } = fixture(); session.messages = []; session.context.entries = []
    expect(resolveOperation(session, { type: 'send', text: '问题' }, undefined)).toEqual({ trigger: 'send', result: { kind: 'append' }, retriedRunId: null })
    expect(resolveOperation(session, { type: 'generate' }, undefined)).toEqual({ trigger: 'generate', result: { kind: 'append' }, retriedRunId: null })
  })
  it('被编辑或排除的末尾模型回复仍可替换，不改变消息或上下文设置', () => {
    const { session, messageId } = fixture(); const before = structuredClone(session)
    expect(replacementTarget(session)).toBe(messageId)
    expect(resolveOperation(session, { type: 'regenerate', messageId }, undefined).result).toEqual({ kind: 'replace', messageId })
    expect(session).toEqual(before)
  })
  it.each(['user', 'manual'] as const)('作者为 %s 的消息不可冒充模型回复', (author) => {
    const { session, messageId } = fixture(); session.messages[0].author = author
    expect(replacementTarget(session)).toBeNull()
    expect(() => resolveOperation(session, { type: 'regenerate', messageId }, undefined)).toThrow('聊天末尾')
  })
  it.each(['user', 'system'] as const)('改为 %s 表达后不能替换', (role) => {
    const { session, messageId } = fixture()
    session.context.entries[0].mode = role === 'system' ? { kind: 'system' } : { kind: 'message', role }
    expect(() => resolveOperation(session, { type: 'regenerate', messageId }, undefined)).toThrow('普通 assistant')
  })
  it.each(['failed', 'cancelled', 'interrupted'] as const)('%s 运行重试沿用替换目标而不是追加', (status) => {
    const { session, run } = fixture(); run.status = status
    expect(canRetry(run)).toBe(true)
    expect(resolveOperation(session, { type: 'retry', runId: run.id }, run)).toEqual({ trigger: 'retry', result: run.result, retriedRunId: run.id })
  })
  it('追加失败重试仍追加，过期、成功和活动运行不可重试', () => {
    const { session, run } = fixture(); run.result = { kind: 'append' }
    expect(resolveOperation(session, { type: 'retry', runId: run.id }, run).result).toEqual({ kind: 'append' })
    expect(() => resolveOperation(session, { type: 'retry', runId: randomUUID() }, run)).toThrow('最近一次')
    for (const status of ['running', 'succeeded'] as const) {
      run.status = status
      expect(canRetry(run)).toBe(false)
      expect(() => resolveOperation(session, { type: 'retry', runId: run.id }, run)).toThrow('最近一次')
    }
  })
  it('删除或移动替换目标后重试报错，不静默追加', () => {
    const { session, run } = fixture()
    session.messages.push({ ...session.messages[0], id: randomUUID(), author: 'manual' })
    expect(() => resolveOperation(session, { type: 'retry', runId: run.id }, run)).toThrow('未改为追加')
    session.messages = []
    expect(() => resolveOperation(session, { type: 'retry', runId: run.id }, run)).toThrow('未改为追加')
  })
  it('IPC 非发送入口拒绝携带输入框文本，替换、续写与重试要求目标身份', () => {
    const { session, messageId, run } = fixture(); const target = { sessionId: session.id, version: session.version }
    expect(chatCommandSchema.safeParse({ ...target, type: 'generate' }).success).toBe(true)
    expect(chatCommandSchema.safeParse({ ...target, type: 'generate', text: '未发送文字' }).success).toBe(false)
    expect(chatCommandSchema.safeParse({ ...target, type: 'regenerate' }).success).toBe(false)
    expect(chatCommandSchema.safeParse({ ...target, type: 'regenerate', messageId }).success).toBe(true)
    expect(chatCommandSchema.safeParse({ ...target, type: 'continue' }).success).toBe(false)
    expect(chatCommandSchema.safeParse({ ...target, type: 'continue', messageId }).success).toBe(true)
    expect(chatCommandSchema.safeParse({ ...target, type: 'retry', runId: run.id }).success).toBe(true)
  })
  it('续写仅针对末尾、参与上下文且非空的普通 assistant 消息，失败重试沿用续写目标', () => {
    const { session, messageId, run } = fixture()
    expect(continuationTarget(session)).toBeNull()
    expect(() => resolveOperation(session, { type: 'continue', messageId }, undefined)).toThrow('续写目标')
    session.context.entries[0].enabled = true
    expect(continuationTarget(session)).toBe(messageId)
    expect(resolveOperation(session, { type: 'continue', messageId }, undefined)).toEqual({
      trigger: 'continue', result: { kind: 'extend', messageId }, retriedRunId: null,
    })
    run.trigger = 'continue'
    run.result = { kind: 'extend', messageId }
    expect(resolveOperation(session, { type: 'retry', runId: run.id }, run)).toEqual({
      trigger: 'retry', result: { kind: 'extend', messageId }, retriedRunId: run.id,
    })
  })
})
