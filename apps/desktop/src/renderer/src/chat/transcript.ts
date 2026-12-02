import type { ReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ChatMessage, RunProgress, RunStep, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'

export interface ReplyRow { id: string; message: ChatMessage | null; attempts: RunSummary[]; detached: boolean }

/** 已有回复跟随消息排序。无正文的尝试按生成开始时的位置显示，位置被删后只显示仍在运行的尝试。 */
export function conversationRows(messages: ChatMessage[], executions: RunSummary[]): ReplyRow[] {
  const owners = new Map<string, RunSummary[]>()
  for (const run of executions) if (run.replyId !== null) {
    const attempts = owners.get(run.replyId) ?? []
    attempts.push(run); owners.set(run.replyId, attempts)
  }
  const ids = new Set(messages.map((message) => message.id))
  const slots = new Map<string | null, ReplyRow[]>()
  const detached: ReplyRow[] = []
  for (const [id, attempts] of owners) {
    if (ids.has(id) || attempts.some((run) => run.outputMessageId !== null || run.result.kind === 'replace' || run.result.kind === 'extend')) continue
    const visible = attempts.filter((run) => run.status === 'running' || run.afterMessageId === null || ids.has(run.afterMessageId))
    if (!visible.length) continue
    const anchor = visible[0].afterMessageId
    const row: ReplyRow = { id, message: null, attempts: visible, detached: anchor !== null && !ids.has(anchor) }
    if (row.detached) detached.push(row)
    else { const rows = slots.get(anchor) ?? []; rows.push(row); slots.set(anchor, rows) }
  }
  return [
    ...(slots.get(null) ?? []),
    ...messages.flatMap((message): ReplyRow[] => [
      { id: message.id, message, attempts: message.author === 'model' || owners.has(message.id) ? owners.get(message.id) ?? [] : [], detached: false },
      ...(slots.get(message.id) ?? []),
    ]),
    ...detached,
  ]
}

export function callSummary(call: ToolCallRecord): string {
  if (typeof call.args !== 'object' || call.args === null) return ''
  const args = call.args as Record<string, unknown>
  if (call.name === 'memory') return typeof args.key === 'string' ? args.key : Array.isArray(args.keys) ? args.keys.join('、') : ''
  if (call.name === 'run_command') return typeof args.command === 'string' ? args.command : ''
  for (const key of ['path', 'query', 'url', 'pattern']) if (typeof args[key] === 'string') return args[key]
  return ''
}
export function activitySummary(segments: Pick<ActivitySegment, 'thinking' | 'calls'>[], modules: { moduleId: string; name: string }[]): string {
  const thought = Symbol('思考')
  const counts = new Map<string | null | typeof thought, number>()
  const count = (key: string | null | typeof thought) => counts.set(key, (counts.get(key) ?? 0) + 1)
  for (const segment of segments) {
    if (segment.thinking.trim()) count(thought)
    for (const call of segment.calls) count(call.tool?.moduleId ?? null)
  }
  return [...counts].map(([key, total]) => {
    const label = key === thought ? '思考' : key === null ? '旧调用' : modules.find((module) => module.moduleId === key)?.name ?? key
    return `${label} ×${total}`
  }).join(' · ')
}

export function toolCallSummary(calls: ToolCallRecord[]): string {
  const counts = new Map<string, { label: string; count: number }>()
  for (const call of calls) {
    const key = JSON.stringify(call.tool ? [call.tool.moduleId, call.tool.toolId] : [null, call.name])
    const count = counts.get(key)
    if (count) count.count++
    else counts.set(key, { label: call.tool?.label ?? call.name, count: 1 })
  }
  return [...counts.values()].map(({ label, count }) => `${label} ×${count}`).join(' · ')
}

export interface ActivitySegment { key: string; sequence: number | null; thinking: string; text?: string; calls: ToolCallRecord[] }
export type ReplyBlock =
  | { kind: 'activity'; key: string; segments: ActivitySegment[] }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'answer'; key: string }

/** 两种展示共用步骤和调用顺序。answer 留给聊天区渲染当前版本或流式正文。 */
export function replyTimeline(run: RunSummary, steps: RunStep[], calls: ToolCallRecord[], options: {
  displayMode?: ReplyDisplayMode; live?: RunProgress; edited?: boolean
} = {}): ReplyBlock[] {
  const { live, displayMode, edited } = options
  const compact = displayMode === 'compact'
  const ordered = steps.filter((step) => step.runId === run.id).sort((a, b) => a.sequence - b.sequence)
  // 新记录的工具轮文字已进入可编辑正文。未编辑时按步骤还原，编辑或续写后以整条正文为准。
  const merged = run.outputMessageId !== null && ordered.some((step) => step.textInReply && step.text)
  const split = merged && !edited && run.result.kind !== 'extend'
  const prefix = split ? ordered.filter((step) => step.textInReply && step.text).map((step) => step.text).join('\n\n') : ''
  const tail = split ? run.text.slice(prefix.length + 2) : run.text
  const lastToolText = compact && run.status !== 'running' && !edited && !tail.trim()
    ? ordered.findLast((step) => step.toolCallIds.length && step.text.trim()) : undefined
  const blocks: ReplyBlock[] = []
  const addActivity = (segment: ActivitySegment) => {
    const last = blocks.at(-1)
    if (last?.kind === 'activity') last.segments.push(segment)
    else blocks.push({ kind: 'activity', key: segment.key, segments: [segment] })
  }
  let next = 0, placedAnswer = false
  const appendStepsThrough = (sequence: number) => {
    while (next < ordered.length && ordered[next].sequence <= sequence) {
      const step = ordered[next++]
      const text = step.toolCallIds.length && step.text.trim() && (!merged || split) ? step.text : ''
      // 停在工具轮时，同一步的文字可能已经保存为可编辑的未完成消息。
      const isAnswer = !merged && next === ordered.length && run.outputMessageId !== null && run.text === text
      const foldedText = compact && !isAnswer && step !== lastToolText ? text : ''
      if (step.thinking?.trim() || foldedText) addActivity({ key: `step:${step.sequence}`, sequence: step.sequence,
        thinking: step.thinking?.trim() ? step.thinking : '', ...(foldedText ? { text: foldedText } : {}), calls: [] })
      if (!compact && text) {
        if (isAnswer) { blocks.push({ kind: 'answer', key: 'answer' }); placedAnswer = true }
        else blocks.push({ kind: 'text', key: `text:${step.sequence}`, text })
      }
    }
  }
  for (const call of calls) {
    if (call.runId !== run.id) continue
    if (call.step !== null) appendStepsThrough(call.step)
    const last = blocks.at(-1)
    const previous = last?.kind === 'activity' ? last.segments.at(-1) : undefined
    if (previous && (previous.sequence === null) === (call.step === null)) previous.calls.push(call)
    else addActivity({ key: `call:${call.callId}`, sequence: call.step, thinking: '', calls: [call] })
  }
  appendStepsThrough(Infinity)
  if (live && !ordered.some((step) => step.sequence === live.sequence) && (live.thinking.trim() || live.phase === 'thinking')) {
    addActivity({ key: `step:${live.sequence}`, sequence: live.sequence, thinking: live.thinking, calls: [] })
  }
  if (lastToolText) blocks.push({ kind: 'text', key: `text:${lastToolText.sequence}`, text: lastToolText.text })
  if (split && tail) blocks.push({ kind: 'text', key: 'tail', text: tail })
  if (!placedAnswer && !split) blocks.push({ kind: 'answer', key: 'answer' })
  return blocks
}

export function replyOutput(message: ChatMessage, steps: RunStep[]): { tokens: number; perSecond: number | null } | null {
  if (message.author !== 'model' || message.runId === null) return null
  const step = steps.findLast((step) => step.runId === message.runId)
  if (!step?.usage || (step.toolCallIds.length && !step.textInReply)) return null
  return { tokens: step.usage.output, perSecond: step.requestDurationMs !== undefined && step.requestDurationMs > 0
    ? step.usage.output * 1000 / step.requestDurationMs : null }
}

export function replyThoughts(steps: RunStep[], live?: RunProgress): string[] {
  const thoughts = steps.flatMap((step) => step.thinking?.trim() ? [step.thinking] : [])
  if (live?.thinking.trim() && !steps.some((step) => step.sequence === live.sequence)) thoughts.push(live.thinking)
  return thoughts
}

// 取消或中断记录可能只有纯文本，执行完成的记录使用原生工具 JSON。
function storedToolResult(result: string): { content?: unknown; details?: { summary?: unknown } } | null {
  try { return JSON.parse(result) } catch { return null }
}
export function toolResultSummary(result: string): string | undefined {
  const summary = storedToolResult(result)?.details?.summary
  return typeof summary === 'string' ? summary : undefined
}
export function toolResultText(result: string): string {
  if (!result) return '尚无结果'
  const value = storedToolResult(result)
  if (!Array.isArray(value?.content)) return result
  const texts = value.content.flatMap((block: unknown) => typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string' ? [block.text] : [])
  return texts.length ? texts.join('\n') : '无文本结果，请查看原始记录'
}
export const runStatusNames = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }
export const triggerNames = { send: '发送', generate: '生成回复', retry: '重试', regenerate: '重新生成', continue: '续写' }
