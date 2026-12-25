import { describe, expect, it } from 'vitest'
import { conversationRows } from '@chatsupi/core/chat-contracts'
import type { ChatMessage, RunStep, RunSummary, ToolCallRecord, ToolInfo } from '@chatsupi/core/chat-contracts'
import { activitySummary, bodyFirstActivity, callSummary, replyOutput, replyThoughts, replyTimeline, toolCallSummary, toolResultText, type ReplyBlock } from './transcript'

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
  it('早于最近 20 次运行的记录仍跟随所属回复', () => {
    const attempts = Array.from({ length: 25 }, (_, i) => run({ id: `run-${i}`, replyId: `reply-${i}`, outputMessageId: `reply-${i}` }))
    expect(conversationRows([message('reply-0')], attempts)[0].attempts[0].id).toBe('run-0')
  })
  it('删除定位消息不隐藏正在生成的卡片，运行结束后卡片消失', () => {
    const active = run({ trigger: 'generate', status: 'running', text: '', outputMessageId: null })
    expect(conversationRows([], [active])).toEqual([{ id: 'reply', message: null, attempts: [active], detached: true }])
    expect(conversationRows([], [{ ...active, status: 'interrupted' }])).toEqual([])
  })
  it('重试仍按现有消息定位，不把已失去位置的取消记录挂到新位置', () => {
    const cancelled = run({ status: 'cancelled', text: '', outputMessageId: null })
    const retry = run({ id: 'retry', trigger: 'retry', retriedRunId: cancelled.id, afterMessageId: 'other', status: 'failed', text: '', outputMessageId: null })
    const rows = conversationRows([message('other', 'user'), message('later', 'user')], [cancelled, retry])
    expect(rows.map((row) => row.id)).toEqual(['other', 'reply', 'later'])
    expect(rows[1].attempts).toEqual([retry])
  })
})

describe('回复输出统计', () => {
  const step = (changes: Partial<RunStep> = {}): RunStep => ({ runId: 'run', sequence: 1, text: '回答', toolCallIds: [], requestDurationMs: 2000,
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, reasoning: 8 }, ...changes })
  it('只统计所选版本的最终响应，不累计工具轮次或重复加思考用量', () => {
    const steps = [step({ toolCallIds: ['call'] }), step({ sequence: 2 }), step({ runId: 'new', usage: { input: 100, output: 60, cacheRead: 0, cacheWrite: 0, totalTokens: 160 } })]
    expect(replyOutput(message('reply'), steps)).toEqual({ tokens: 20, perSecond: 10 })
    expect(replyOutput({ ...message('reply'), runId: 'new', edited: true, text: '' }, steps)).toEqual({ tokens: 60, perSecond: 30 })
  })
  it('用户消息共用运行 ID 时不显示模型统计', () => {
    expect(replyOutput(message('user', 'user'), [step()])).toBeNull()
  })
  it('缺少用量或最终响应时不从前一轮借用，也不猜正文 Token', () => {
    expect(replyOutput(message('reply'), [step(), step({ sequence: 2, usage: undefined })])).toBeNull()
    expect(replyOutput(message('reply'), [step({ toolCallIds: ['call'] })])).toBeNull()
    expect(replyOutput(message('reply'), [])).toBeNull()
    expect(replyOutput({ ...message('reply'), runId: null }, [step()])).toBeNull()
  })
  it.each([undefined, 0])('旧记录或零耗时 %s 保留 Token，但不显示无效速度', (requestDurationMs) => {
    expect(replyOutput(message('reply'), [step({ requestDurationMs })])).toEqual({ tokens: 20, perSecond: null })
  })
})

describe('工具活动时间线', () => {
  const tool: ToolInfo = { enabled: true, issue: null, key: 'file-read', instanceId: 'instance', moduleId: 'file-tools', moduleVersion: '3.0.0', configVersion: 2, toolId: 'read', name: 'read_file', label: '读取文本文件', description: '', parameters: {} }
  const call = (callId: string, step: number | null, runId = 'run'): ToolCallRecord => ({ runId, step, callId, tool, name: tool.name, args: { path: 'note.txt' }, scope: '', status: 'succeeded', result: '', createdAt: '' })

  const activity = (blocks: ReplyBlock[]) => blocks.flatMap((block) => block.kind === 'activity' ? block.segments : [])

  it('普通文本留在自己的位置，只折叠前后连续的活动', () => {
    const steps: RunStep[] = [
      { runId: 'run', sequence: 2, thinking: '继续核对', text: '', toolCallIds: ['b'] },
      { runId: 'run', sequence: 1, thinking: '先读取资料', text: '', toolCallIds: ['a1', 'a2'] },
      { runId: 'run', sequence: 3, text: '', toolCallIds: ['c'] },
      { runId: 'run', sequence: 4, text: '需要补读另一份资料。', toolCallIds: ['d'] },
      { runId: 'run', sequence: 5, thinking: '整理最终回答', text: '最终回答', toolCallIds: [] },
    ]
    const blocks = replyTimeline(run(), steps, [call('a1', 1), call('a2', 1), call('b', 2), call('c', 3), call('d', 4)])
    expect(blocks.map((block) => block.kind === 'activity' ? block.segments.map((segment) => [segment.thinking, segment.calls.map((call) => call.callId)]) : block.kind === 'text' ? block.text : '最终回答')).toEqual([
      [['先读取资料', ['a1', 'a2']], ['继续核对', ['b', 'c']]], '需要补读另一份资料。', [['', ['d']], ['整理最终回答', []]], '最终回答',
    ])
  })
  it('流式最终思考接在工具之后，落盘后不重复，也不把回答正文放进时间线', () => {
    const steps: RunStep[] = [{ runId: 'run', sequence: 1, thinking: '先核对资料', text: '', toolCallIds: ['read'] }]
    const live = { sequence: 2, text: '最终回答', thinking: '整理结论', phase: 'thinking' as const }
    const pending = replyTimeline(run(), steps, [call('read', 1)], { live })
    expect(pending.map((block) => block.kind)).toEqual(['activity', 'answer'])
    expect(activity(pending).map((segment) => [segment.sequence, segment.thinking, segment.calls.length])).toEqual([[1, '先核对资料', 1], [2, '整理结论', 0]])
    const saved = [...steps, { runId: 'run', sequence: 2, text: '最终回答', thinking: '整理结论', toolCallIds: [] }]
    expect(replyTimeline(run(), saved, [call('read', 1)], { live })).toEqual(pending)
    expect(activity(replyTimeline(run({ id: 'other' }), saved, [call('read', 1)]))).toEqual([])
    expect(replyThoughts(saved, live)).toHaveLength(2)
  })
  it('空白思考不计数，正在等待思考内容时仍保留当前轮次的位置', () => {
    const steps: RunStep[] = [{ runId: 'run', sequence: 1, text: '回答', thinking: '  \n', toolCallIds: [] }]
    const live = { sequence: 2, text: '', thinking: '', phase: 'thinking' as const }
    expect(activity(replyTimeline(run(), steps, [], { live }))).toEqual([{ key: 'step:2', sequence: 2, thinking: '', calls: [] }])
    expect(replyThoughts(steps, live)).toHaveLength(0)
  })
  it('交错类型只在标题统计，明细完整保留列出、读取、再列出的实际顺序', () => {
    const list = (callId: string): ToolCallRecord => ({ ...call(callId, 1), name: 'list_directory', args: { path: '.' }, tool: { ...tool, key: 'file-list', toolId: 'list', name: 'list_directory', label: '列出目录' } })
    const calls = [list('list-1'), list('list-2'), call('read-1', 1), list('list-3'), call('read-2', 1)]
    const steps: RunStep[] = [{ runId: 'run', sequence: 1, thinking: '先查看再读取资料', text: '', toolCallIds: calls.map((call) => call.callId) }]
    const timeline = activity(replyTimeline(run(), steps, calls))
    expect(timeline).toHaveLength(1)
    expect(toolCallSummary(timeline[0].calls)).toBe('列出目录 ×3 · 读取文本文件 ×2')
    expect(timeline[0].calls.map((call) => call.callId)).toEqual(['list-1', 'list-2', 'read-1', 'list-3', 'read-2'])
    expect(timeline[0].calls).toEqual(calls)
  })
  it('未定位思考的旧调用也留在原时间位置，不能统一挪到末尾', () => {
    const steps: RunStep[] = [1, 2].map((sequence) => ({ runId: 'run', sequence, thinking: `思考 ${sequence}`, text: '', toolCallIds: sequence === 1 ? ['a', 'b'] : ['c'] }))
    const calls = [call('old-first', null), call('a', 1), call('old-middle', null), call('b', 1), call('c', 2), call('old-last', null)]
    const timeline = activity(replyTimeline(run(), steps, calls))
    expect(timeline.flatMap((segment) => segment.calls)).toEqual(calls)
    expect(timeline.map((segment) => segment.sequence)).toEqual([null, 1, null, 1, 2, null])
    expect(new Set(timeline.map((segment) => segment.key)).size).toBe(timeline.length)
  })
  it('不同尝试的相同步号不混合，无法定位思考的旧调用单独保留', () => {
    const steps: RunStep[] = ['run', 'retry'].map((runId) => ({ runId, sequence: 1, thinking: `${runId} 的思考`, text: '', toolCallIds: ['same-id'] }))
    const calls = [call('same-id', 1), call('same-id', 1, 'retry'), { ...call('old', null), tool: null }, call('retry-old', null, 'retry')]
    const timeline = activity(replyTimeline(run(), steps, calls))
    expect(timeline.map((segment) => [segment.sequence, segment.thinking, segment.calls.map((call) => [call.runId, call.callId])])).toEqual([
      [1, 'run 的思考', [['run', 'same-id']]], [null, '', [['run', 'old']]],
    ])
    expect(activity(replyTimeline(run({ id: 'retry' }), steps, calls)).flatMap((segment) => segment.calls.map((call) => call.callId))).toEqual(['same-id', 'retry-old'])
  })
  it('请求尚未进入执行时也保留对应思考，但不计成已发生的调用', () => {
    const steps: RunStep[] = [
      { runId: 'run', sequence: 1, thinking: '读取资料', text: '', toolCallIds: ['done'] },
      { runId: 'run', sequence: 2, thinking: '再核对来源', text: '', toolCallIds: ['not-executed'] },
    ]
    expect(activity(replyTimeline(run(), steps, [call('done', 1)])).map((segment) => [segment.thinking, segment.calls.length])).toEqual([['读取资料', 1], ['再核对来源', 0]])
  })
  it('正文优先仅折叠普通进度和成功调用，异常、审批与下载不混入工具摘要', () => {
    const live = { sequence: 1, phase: 'tools' as const, thinking: '', text: '' }
    const direct: ToolCallRecord[] = [
      ...(['failed', 'cancelled', 'denied', 'unknown', 'awaiting'] as const).map(status => ({ ...call(status, 1), status })),
      { ...call('local', 1), localError: '本地保存失败' },
      { ...call('download', 1), status: 'executing', imageDownload: { loaded: 4, total: null } },
    ]
    const ordinary: ToolCallRecord[] = [call('done', 1), { ...call('active', 1), status: 'executing' }]
    const summarize = (calls: ToolCallRecord[]) => bodyFirstActivity([{ key: 'a', thinking: '', sequence: 1, calls }], live)
    const result = summarize([...direct, ...ordinary])
    expect(result.attention).toEqual(direct.map(item => [item]))
    expect(result.history[0].calls).toEqual(ordinary)
    expect(result.toolProgress).toBe('正在读取文本文件')
    expect(result.waitingAfterTools).toBe(false)
    expect(summarize([call('done', 1), ...direct.slice(0, 3)]).waitingAfterTools).toBe(true)
    expect(summarize([call('older', 0)]).waitingAfterTools).toBe(false)
  })
  it('正文优先只合并相邻的同一工具失败提示，保留其他实例、需核实和单独报错的记录', () => {
    const failed = (id: string): ToolCallRecord => ({ ...call(id, 1), status: 'failed' })
    const first = failed('first'), second = failed('second'), last = failed('last')
    const other = { ...failed('other'), tool: { ...tool, instanceId: 'another', key: 'another-read' } }
    const unknown: ToolCallRecord = { ...call('unknown', 1), status: 'unknown' }
    const local = { ...failed('local'), localError: '预览失败' }
    const success = call('ok', 1)
    const { attention, history } = bodyFirstActivity([
      { key: 'a', sequence: 1, thinking: '', calls: [first, success, second, other, unknown, local, last] },
    ])
    expect(attention).toEqual([[first, second], [other], [unknown], [local], [last]])
    expect(history[0].calls).toEqual([success])
  })
  it('正文优先把活动放在连续正文之后，保存或编辑后不重放工具前的文字', () => {
    const steps: RunStep[] = [
      { runId: 'run', sequence: 1, thinking: '开始', text: '第一段', toolCallIds: ['a'], textInReply: true },
      { runId: 'run', sequence: 2, text: '第二段', toolCallIds: ['b'], textInReply: true },
    ]
    const calls = [call('a', 1), call('b', 2)]
    const active = run({ status: 'running', outputMessageId: null })
    const live = { sequence: 3, text: '', thinking: '整理', phase: 'thinking' as const }
    const blocks = replyTimeline(active, steps, calls, { displayMode: 'body-first', live })
    expect(blocks.map(b => b.kind === 'text' ? b.text : b.kind)).toEqual(['第一段', '第二段', 'answer', 'activity'])
    expect(activity(blocks).flatMap(s => s.calls)).toEqual(calls)
    expect(activity(blocks).map(s => s.thinking).filter(Boolean)).toEqual(['开始', '整理'])
    const saved = run({ text: '第一段\n\n第二段\n\n结尾' })
    for (const edited of [false, true]) {
      const stored = replyTimeline(saved, steps, calls, { displayMode: 'body-first', edited })
      expect(stored.map(b => b.kind)).toEqual(['answer', 'activity'])
      expect(activity(stored).flatMap(s => s.text ?? [])).toEqual([])
    }
  })
  it('集中收起保留步骤内顺序，有最终回答时连最后一条工具说明也收进同一项', () => {
    const steps: RunStep[] = [
      { runId: 'run', sequence: 1, thinking: '先读', text: '开始核对', toolCallIds: ['a'] },
      { runId: 'run', sequence: 2, text: '再读', toolCallIds: ['b'] },
      { runId: 'run', sequence: 3, thinking: '完成', text: '再读', toolCallIds: [] },
    ]
    const blocks = replyTimeline(run({ text: '再读' }), steps, [call('a', 1), call('b', 2)], { displayMode: 'compact' })
    expect(blocks.map((block) => block.kind)).toEqual(['activity', 'answer'])
    expect(activity(blocks).map((s) => [s.thinking, s.text, s.calls.map((c) => c.callId)])).toEqual([
      ['先读', '开始核对', ['a']], ['', '再读', ['b']], ['完成', undefined, []],
    ])
  })
  it('集中收起且工具后没有正文，只露出最后一段非空普通文本，不替换用户的编辑', () => {
    const steps: RunStep[] = [
      { runId: 'run', sequence: 1, text: '早先的说明', toolCallIds: ['a'] },
      { runId: 'run', sequence: 2, text: '先写出的剧情', toolCallIds: ['b'] },
      { runId: 'run', sequence: 3, text: ' ', thinking: '只剩思考', toolCallIds: [] },
    ]
    const calls = [call('a', 1), call('b', 2)]
    const layout = (status: RunSummary['status'], edited = false) => replyTimeline(run({ status, text: '' }), steps, calls, { displayMode: 'compact', edited })
    const blocks = layout('succeeded')
    expect(blocks.map((block) => block.kind === 'text' ? block.text : block.kind)).toEqual(['activity', '先写出的剧情', 'answer'])
    expect(activity(blocks).flatMap((s) => s.text ?? [])).toEqual(['早先的说明'])
    expect(layout('running').map((block) => block.kind)).toEqual(['activity', 'answer'])
    expect(layout('succeeded', true).map((block) => block.kind)).toEqual(['activity', 'answer'])
    const partial = replyTimeline(run({ status: 'cancelled', text: steps[1].text }), steps.slice(0, 2), calls, { displayMode: 'compact' })
    expect(partial.map((block) => block.kind)).toEqual(['activity', 'answer'])
    expect(activity(partial).flatMap((s) => s.text ?? [])).toEqual(['早先的说明'])
  })
  it('工具轮的文本在执行记录到达之前可见，停止时已保存为消息的同一段不重复显示', () => {
    const steps: RunStep[] = [{ runId: 'run', sequence: 1, thinking: '核对', text: '段落', toolCallIds: ['a'] }]
    const active = run({ status: 'running', outputMessageId: null })
    expect(replyTimeline(active, steps, []).map((block) => block.kind)).toEqual(['activity', 'text', 'answer'])
    const calls = [call('a', 1)]
    const stopped = run({ status: 'cancelled', text: '段落' })
    expect(replyTimeline(stopped, steps, calls).map((block) => block.kind)).toEqual(['activity', 'answer', 'activity'])
    const completed = [...steps, { runId: 'run', sequence: 2, text: '段落', toolCallIds: [] }]
    expect(replyTimeline(run({ text: '段落' }), completed, calls).map((block) => block.kind)).toEqual(['activity', 'text', 'activity', 'answer'])
  })
})

describe('工具摘要与结果', () => {
  it('概要与区间标题只统计调用次数，不把重复路径误当唯一文件', () => {
    const tool: ToolInfo = { enabled: true, issue: null, key: 'key', instanceId: 'instance', moduleId: 'file-tools', moduleVersion: '1', configVersion: 1, toolId: 'read', name: 'read_file', label: '读取文本文件', description: '', parameters: {} }
    const call: ToolCallRecord = { runId: 'run', step: 1, callId: 'read-1', tool, name: tool.name, args: { path: 'same.txt' }, scope: '', status: 'succeeded', result: '', createdAt: '' }
    const modules = [{ moduleId: 'file-tools', name: '文件工具' }, { moduleId: 'web-tools', name: 'Web 工具' }]
    const calls: ToolCallRecord[] = [
      call, { ...call, callId: 'read-2', status: 'denied', tool: { ...tool, key: 'changed-config', label: '旧版读取名称' } },
      { ...call, callId: 'search', tool: { ...tool, name: 'search_files', label: '搜索目录内文本', toolId: 'search' }, name: 'search_files' },
      { ...call, callId: 'web', tool: { ...tool, moduleId: 'web-tools' } },
      { ...call, callId: 'removed', tool: { ...tool, moduleId: 'removed-module' } },
      { ...call, callId: 'legacy', tool: null, name: 'legacy_tool' },
    ]
    expect(activitySummary([{ thinking: '', calls }], modules)).toBe('文件工具 ×3 · Web 工具 ×1 · removed-module ×1 · 旧调用 ×1')
    expect(toolCallSummary(calls)).toBe('读取文本文件 ×2 · 搜索目录内文本 ×1 · 读取文本文件 ×1 · 读取文本文件 ×1 · legacy_tool ×1')
    expect(toolCallSummary(calls.slice(0, 3), 'progress')).toBe('读取文本文件 ×2、搜索目录内文本')
    expect(toolCallSummary(calls, 'progress')).toBe('读取文本文件 ×2、搜索目录内文本等 6 项')
    const workload = ([[44, 'list', '列出目录'], [111, 'read', '读取文本文件'], [33, 'search', '搜索目录内文本']] as const).flatMap(([count, toolId, label]) =>
      Array.from({ length: count }, (_, index): ToolCallRecord => ({ ...call, callId: `${toolId}-${index}`, tool: { ...tool, toolId, label } })))
    expect(activitySummary([{ thinking: '', calls: workload }], modules)).toBe('文件工具 ×188')
    expect(activitySummary([{ thinking: '', calls: workload.slice(0, 20) }, { thinking: '整理结果', calls: [] }], modules)).toBe('文件工具 ×20 · 思考 ×1')
    expect(activitySummary([{ thinking: '核对资料', calls: [call] }, { thinking: '整理结果', calls: [] }], modules)).toBe('思考 ×2 · 文件工具 ×1')
    expect(toolCallSummary(workload)).toBe('列出目录 ×44 · 读取文本文件 ×111 · 搜索目录内文本 ×33')
    expect(activitySummary([], modules)).toBe('')
    expect(toolCallSummary([])).toBe('')
  })
  it('思考保留步骤顺序，只追加尚未保存的当前轮次，避免流式与落盘内容重复', () => {
    const steps: RunStep[] = [1, 2].map((sequence) => ({ runId: 'run', sequence, text: '', toolCallIds: [], thinking: `思考 ${sequence}` }))
    expect(replyThoughts(steps)).toEqual(['思考 1', '思考 2'])
    expect(replyThoughts(steps, { sequence: 2, text: '', thinking: '思考 2', phase: 'tools' })).toEqual(['思考 1', '思考 2'])
    expect(replyThoughts(steps, { sequence: 3, text: '', thinking: '正在整理结论', phase: 'thinking' })).toEqual(['思考 1', '思考 2', '正在整理结论'])
    expect(replyThoughts([{ runId: 'run', sequence: 1, text: '', toolCallIds: [] }])).toEqual([])
  })
  it('展示主要参数和文本结果，保留纯文本中断记录', () => {
    const call: ToolCallRecord = { runId: 'run', step: 1, callId: 'call', tool: null, name: 'read', args: { path: 'note.txt' }, scope: '', status: 'succeeded', result: '', createdAt: '' }
    expect(callSummary(call)).toBe('note.txt')
    expect(toolResultText(JSON.stringify({ content: [{ type: 'text', text: '文件内容' }], details: {} }))).toBe('文件内容')
    expect(toolResultText('上次运行异常中断')).toBe('上次运行异常中断')
    expect(toolResultText('')).toBe('尚无结果')
    expect(toolResultText('{"content":[]}')).toContain('原始记录')
  })
})
