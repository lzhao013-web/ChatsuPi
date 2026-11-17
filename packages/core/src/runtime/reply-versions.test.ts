import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { chatCommandSchema, replyVersions, type RunSummary, type Session } from '../contracts/chat'
import { rememberReplyEdit, selectReplyVersion } from './reply-versions'

function fixture() {
  const messageId = randomUUID(), firstId = randomUUID(), secondId = randomUUID()
  const session: Session = { id: randomUUID(), entityId: randomUUID(), title: '候选回复', version: 1,
    settings: { modelProfileId: randomUUID(), userPersonaId: null, workspaceDirectory: null },
    messages: [{ id: messageId, text: '第二版', author: 'model', status: 'complete', edited: false, runId: secondId, createdAt: '2026-11-17' }],
    context: { entries: [{ id: randomUUID(), source: { kind: 'message', messageId }, enabled: false, mode: { kind: 'message', role: 'assistant' } }], includedInstances: [], disabledTools: [], instanceStates: {}, variableOverrides: {} },
  }
  const runs: RunSummary[] = [firstId, secondId].map((id, index) => ({ id, sessionId: session.id, replyId: messageId, outputMessageId: messageId, afterMessageId: null,
    status: 'succeeded', text: index ? '第二版' : '第一版', error: null, createdAt: '2026-11-17', trigger: index ? 'regenerate' : 'send', result: index ? { kind: 'replace', messageId } : { kind: 'append' }, retriedRunId: null }))
  return { session, message: session.messages[0], runs, firstId, secondId, messageId }
}

describe('回复版本', () => {
  it('页码只计入该消息实际写入且有正文的成功回复，不把失败和旧归属记录算进来', () => {
    const { message, runs } = fixture()
    const others: RunSummary[] = ['failed', 'cancelled', 'interrupted', 'running'].map((status) => ({ ...runs[0], id: randomUUID(), status: status as RunSummary['status'] }))
    others.push({ ...runs[0], id: randomUUID(), text: '  ' }, { ...runs[0], id: randomUUID(), replyId: null }, { ...runs[0], id: randomUUID(), outputMessageId: null }, { ...runs[0], id: randomUUID(), replyId: randomUUID() })
    expect(replyVersions(message, [...runs, ...others])).toEqual(runs)
    expect(replyVersions({ ...message, author: 'manual' }, runs)).toEqual([])
  })
  it('切换采用对应正文和运行身份，保留消息位置、上下文开关与不可变生成记录', () => {
    const { session, runs, firstId, messageId } = fixture()
    const history = structuredClone(runs), context = structuredClone(session.context)
    selectReplyVersion(session, messageId, firstId, runs)
    expect(session.messages[0]).toMatchObject({ id: messageId, runId: firstId, text: '第一版', edited: false, status: 'complete' })
    expect(session.context).toEqual(context)
    expect(runs).toEqual(history)
  })
  it('各版本的手动编辑随切换保留，空文本也能还原', () => {
    const { session, message, runs, firstId, secondId, messageId } = fixture()
    message.text = '第二版的手动改写'; message.edited = true
    selectReplyVersion(session, messageId, firstId, runs)
    message.text = ''; message.edited = true
    selectReplyVersion(session, messageId, secondId, runs)
    expect(message).toMatchObject({ text: '第二版的手动改写', edited: true, runId: secondId })
    selectReplyVersion(session, messageId, firstId, runs)
    expect(message).toMatchObject({ text: '', edited: true, runId: firstId })
  })
  it('再次生成替换前保存当前版本的手动编辑，不改写原运行结果', () => {
    const { message, firstId, runs } = fixture()
    message.runId = firstId; message.edited = true; message.text = '重新生成之前的修改'
    rememberReplyEdit(message)
    expect(message.replyEdits).toEqual({ [firstId]: '重新生成之前的修改' })
    expect(runs[0].text).toBe('第一版')
  })
  it('拒绝其他消息、失败候选以及缺少目标身份的命令', () => {
    const { session, runs, messageId, firstId } = fixture()
    expect(() => selectReplyVersion(session, randomUUID(), firstId, runs)).toThrow('消息不存在')
    expect(() => selectReplyVersion(session, messageId, firstId, [{ ...runs[0], replyId: randomUUID() }])).toThrow('已完成回复版本')
    expect(() => selectReplyVersion(session, messageId, firstId, [{ ...runs[0], status: 'failed' }])).toThrow('已完成回复版本')
    const command = { type: 'message.version', sessionId: session.id, version: session.version, messageId, runId: firstId }
    expect(chatCommandSchema.safeParse(command).success).toBe(true)
    expect(chatCommandSchema.safeParse({ ...command, runId: undefined }).success).toBe(false)
  })
})
