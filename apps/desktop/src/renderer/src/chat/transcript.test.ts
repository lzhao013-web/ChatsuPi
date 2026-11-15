import { describe, expect, it } from 'vitest'
import type { ChatMessage, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'
import { callSummary, conversationRows, toolResultText } from './transcript'

const message = (id: string, author: 'user' | 'model' = 'model', runId = 'run'): ChatMessage & { author: 'user' | 'model' } => ({ id, author, runId, text: id, edited: false, status: 'complete', createdAt: '2026-11-15' })
const run = (changes: Partial<RunSummary> = {}): RunSummary => ({ id: 'run', sessionId: 'session', trigger: 'send', result: { kind: 'append' }, retriedRunId: null,
  status: 'succeeded', text: '回答', error: null, createdAt: '2026-11-15', replyId: 'reply', outputMessageId: 'reply', afterMessageId: 'user', ...changes })

describe('聊天执行记录归属', () => {
  it('用户与助手共用 runId 时仅助手挂载执行记录', () => {
    const rows = conversationRows([message('user', 'user'), message('reply')], [run()])
    expect(rows[0].attempts).toEqual([]); expect(rows[1].attempts.map((item) => item.id)).toEqual(['run'])
  })
  it('运行中与结束后复用同一回复身份，不重复渲染调用', () => {
    const active = run({ status: 'running', outputMessageId: null })
    const before = conversationRows([message('user', 'user')], [active])
    const after = conversationRows([message('user', 'user'), message('reply')], [run()])
    expect(before.map((row) => row.id)).toEqual(after.map((row) => row.id))
    expect(before[1].message).toBeNull(); expect(after[1].message?.id).toBe('reply')
  })
  it('空输入失败仍保留独立卡片，不制造普通消息', () => {
    const messages: ChatMessage[] = []
    const rows = conversationRows(messages, [run({ status: 'failed', text: '', outputMessageId: null, afterMessageId: null })])
    expect(rows).toHaveLength(1); expect(rows[0].message).toBeNull(); expect(messages).toEqual([])
  })
  it('重新生成成功或失败都保留各次尝试，消息调序不会改变归属', () => {
    const attempts = [run(), run({ id: 'replacement', trigger: 'regenerate', result: { kind: 'replace', messageId: 'reply' }, status: 'failed', outputMessageId: null })]
    const rows = conversationRows([message('reply'), message('user', 'user')], attempts)
    expect(rows[0].attempts).toEqual(attempts); expect(rows[1].attempts).toEqual([])
  })
  it('删除回复后不把工具挪给其他消息，也不复活已删除回复', () => {
    expect(conversationRows([message('other')], [run()])).toEqual([{ id: 'other', message: message('other'), attempts: [], detached: false }])
    expect(conversationRows([], [run({ result: { kind: 'replace', messageId: 'reply' }, outputMessageId: null })])).toEqual([])
  })
  it('旧记录无法确认所属回复时不根据用户消息的 runId 猜测', () => {
    const rows = conversationRows([message('user', 'user'), message('other')], [run({ replyId: null, outputMessageId: null })])
    expect(rows.every((row) => row.attempts.length === 0)).toBe(true)
  })
  it('没有输出的重试共享卡片，已有部分输出的追加重试仍分开', () => {
    const failed = run({ status: 'failed', outputMessageId: null })
    const retry = run({ id: 'retry', trigger: 'retry', retriedRunId: 'run', status: 'running', outputMessageId: null })
    expect(conversationRows([message('user', 'user')], [failed, retry])[1].attempts).toHaveLength(2)
    const partial = { ...message('reply'), status: 'failed' as const }
    const rows = conversationRows([partial], [run({ status: 'failed' }), { ...retry, replyId: 'new-reply', afterMessageId: 'reply' }])
    expect(rows.map((row) => row.id)).toEqual(['reply', 'new-reply'])
  })
  it('早于最近 20 次运行的记录仍能关联，定位消息已删除时明确分离', () => {
    const attempts = Array.from({ length: 25 }, (_, i) => run({ id: `run-${i}`, replyId: `reply-${i}`, outputMessageId: `reply-${i}` }))
    expect(conversationRows([message('reply-0')], attempts)[0].attempts[0].id).toBe('run-0')
    expect(conversationRows([], [run({ outputMessageId: null, status: 'cancelled' })])[0].detached).toBe(true)
  })
})

describe('工具摘要与结果', () => {
  it('展示主要参数和文本结果，保留纯文本中断记录', () => {
    const call: ToolCallRecord = { runId: 'run', step: 1, callId: 'call', tool: null, name: 'read', args: { path: 'note.txt' }, scope: '', status: 'succeeded', result: '', createdAt: '' }
    expect(callSummary(call)).toBe('note.txt')
    expect(toolResultText(JSON.stringify({ content: [{ type: 'text', text: '文件内容' }], details: {} }))).toBe('文件内容')
    expect(toolResultText('上次运行异常中断')).toBe('上次运行异常中断')
    expect(toolResultText('')).toBe('尚无结果')
    expect(toolResultText('{"content":[]}')).toContain('原始记录')
  })
})
