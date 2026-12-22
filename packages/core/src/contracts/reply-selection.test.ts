import { describe, expect, it } from 'vitest'
import type { ChatMessage, RunSummary } from './conversation'
import { replySelections as select } from './reply-selection'
import { ReplyRelations } from './reply-relations'

function replySelections(source: { id: string; messages: ChatMessage[] }, runs: RunSummary[], target?: ReturnType<typeof active>, dismissed?: string[]) {
  return select(new ReplyRelations(source, runs), target, dismissed)
}

const message: ChatMessage = { id: 'M', author: 'model', runId: 'A', status: 'complete', edited: true, text: '', createdAt: '' }
const a: RunSummary = { sessionId: 'S', id: 'A', replyId: 'M', outputMessageId: 'M', afterMessageId: null, status: 'succeeded',
  trigger: 'send', result: { kind: 'append' }, retriedRunId: null, text: '原始回复', error: null, createdAt: '' }
const b: RunSummary = { ...a, id: 'B', trigger: 'regenerate', result: { kind: 'replace', messageId: 'M' }, status: 'running', outputMessageId: null }
const active = (run: RunSummary) => ({ sessionId: run.sessionId, runId: run.id, result: run.result, replyId: run.replyId! })
const session = { id: 'S', messages: [message] }

describe('工作区的回复归属', () => {
  it('替换、失败、从头重试和提交后结算分开识别，手动清空的 A 和无正文的 C 都是版本', () => {
    const failed = { ...b, status: 'failed' as const }
    const c: RunSummary = { ...b, id: 'C', trigger: 'retry', retriedRunId: b.id, text: '' }
    const saved = { ...message, runId: c.id, edited: false }
    expect(replySelections(session, [a, b], active(b))[0]).toMatchObject({ focus: { kind: 'attempt', runId: 'B' }, versionRunIds: ['A'] })
    expect(replySelections(session, [a, failed])[0]).toMatchObject({ focus: { kind: 'saved', versionKey: 'A' }, attemptIds: ['A', 'B'] })
    expect(replySelections(session, [a, failed, c], active(c))[0].focus).toEqual({ kind: 'attempt', runId: 'C' })
    const runs = [a, failed, { ...c, status: 'succeeded' as const, outputMessageId: 'M' }]
    expect(replySelections({ ...session, messages: [saved] }, runs, active(c))[0]).toMatchObject({
      focus: { kind: 'saved', versionKey: 'C' }, activeRunId: 'C', versionRunIds: ['A', 'C'], attemptIds: ['A', 'B', 'C'],
    })
    expect(replySelections(session, runs)[0]).toMatchObject({ focus: { kind: 'saved', versionKey: 'A' }, activeRunId: null })
    expect(message.text).toBe('')
  })
  it('用户消息和回复共享运行，分叉复用消息 ID，不串会话或猜测旧记录', () => {
    const user = { ...message, id: 'U', author: 'user' as const }
    const other = { ...b, sessionId: 'fork' }
    const rows = replySelections({ ...session, messages: [user, message] }, [a, other, { ...b, replyId: null }], active(other))
    expect(rows[0]).toMatchObject({ attemptIds: [], versionRunIds: [], focus: { kind: 'saved', runId: null } })
    expect(rows[1]).toMatchObject({ attemptIds: ['A'], activeRunId: null, focus: { kind: 'saved', runId: 'A' } })
  })
  it('续写手动消息时保留前缀，写入后不产生模型版本', () => {
    const extend: RunSummary = { ...b, trigger: 'continue', result: { kind: 'extend', messageId: 'M' } }
    const manual = { id: 'S', messages: [{ ...message, author: 'manual' as const, text: '前缀', runId: null }] }
    expect(replySelections(manual, [extend], active(extend))[0].focus).toEqual({ kind: 'extension', runId: 'B', baseVersionKey: 'manual' })
    const written = { ...extend, status: 'succeeded' as const, outputMessageId: 'M' }
    expect(replySelections(manual, [written], active(extend))[0]).toMatchObject({ focus: { kind: 'saved', versionKey: 'manual' }, versionRunIds: [] })
  })
  it('区分无正文卡片、移除、部分追加、断点接回和新追加', () => {
    const failed: RunSummary = { ...a, outputMessageId: null, status: 'failed' }
    const empty = { id: 'S', messages: [] }
    expect(replySelections(empty, [failed])[0].focus).toMatchObject({ kind: 'execution', runIds: ['A'] })
    expect(replySelections(empty, [failed], undefined, ['A'])).toEqual([])
    const partial = { ...a, status: 'failed' as const }
    const source = { ...session, messages: [{ ...message, status: 'failed' as const, text: '部分', edited: false }] }
    const resume: RunSummary = { ...failed, status: 'running', trigger: 'resume', retriedRunId: 'A', id: 'R' }
    expect(replySelections(source, [partial, resume], active(resume))[0]).toMatchObject({ focus: { kind: 'attempt', runId: 'R' }, versionRunIds: [] })
    const retry = { ...resume, trigger: 'retry' as const, replyId: 'N', afterMessageId: 'M' }
    expect(replySelections(source, [partial, retry], active(retry)).map(r => r.focus.kind)).toEqual(['saved', 'attempt'])
  })
})
