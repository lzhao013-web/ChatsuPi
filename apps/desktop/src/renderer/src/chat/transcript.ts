import type { ChatMessage, RunProgress, RunStep, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'

export interface ReplyRow { id: string; message: ChatMessage | null; attempts: RunSummary[]; detached: boolean }

/** 已有回复跟随消息排序。没有输出的执行卡片使用运行开始时的位置，不参与模型上下文。 */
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
    const anchor = attempts[0].afterMessageId
    const row: ReplyRow = { id, message: null, attempts, detached: anchor !== null && !ids.has(anchor) }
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
  for (const key of ['path', 'query', 'url', 'pattern']) if (typeof args[key] === 'string') return args[key]
  return ''
}
export function activitySummary(calls: ToolCallRecord[], modules: { moduleId: string; name: string }[], thoughtCount = 0): string {
  const counts = new Map<string | null, number>()
  for (const call of calls) {
    const moduleId = call.tool?.moduleId ?? null
    counts.set(moduleId, (counts.get(moduleId) ?? 0) + 1)
  }
  const tools = [...counts].map(([moduleId, count]) => {
    const label = moduleId === null ? '旧调用' : modules.find((module) => module.moduleId === moduleId)?.name ?? moduleId
    return `${label} ×${count}`
  })
  return [...(thoughtCount ? [`思考 ×${thoughtCount}`] : []), ...tools].join(' · ')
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

export interface ToolActivitySegment { key: string; sequence: number | null; thinking: string; text: string; calls: ToolCallRecord[] }
export function toolActivityTimeline(runId: string, steps: RunStep[], calls: ToolCallRecord[], live?: RunProgress): ToolActivitySegment[] {
  const orderedSteps = steps.filter((step) => step.runId === runId).sort((a, b) => a.sequence - b.sequence)
  const segments: ToolActivitySegment[] = []
  let nextStep = 0
  const appendThoughtsThrough = (sequence: number) => {
    while (nextStep < orderedSteps.length && orderedSteps[nextStep].sequence <= sequence) {
      const step = orderedSteps[nextStep++]
      const thinking = step.thinking ?? ''
      const text = step.toolCallIds.length ? step.text : ''
      if (thinking.trim() || text.trim()) segments.push({ key: `step:${step.sequence}`, sequence: step.sequence, thinking, text, calls: [] })
    }
  }
  for (const call of calls.filter((call) => call.runId === runId)) {
    if (call.step !== null) appendThoughtsThrough(call.step)
    const previous = segments.at(-1)
    if (previous && (previous.sequence === null) === (call.step === null)) previous.calls.push(call)
    else segments.push({ key: `call:${call.callId}`, sequence: call.step, thinking: '', text: '', calls: [call] })
  }
  appendThoughtsThrough(Infinity)
  if (live && !orderedSteps.some((step) => step.sequence === live.sequence) && (live.thinking.trim() || live.phase === 'thinking')) {
    segments.push({ key: `step:${live.sequence}`, sequence: live.sequence, thinking: live.thinking, text: '', calls: [] })
  }
  return segments
}

export function replyOutput(message: ChatMessage, steps: RunStep[]): { tokens: number; perSecond: number | null } | null {
  if (message.author !== 'model' || message.runId === null) return null
  const step = steps.findLast((step) => step.runId === message.runId)
  if (!step?.usage || step.toolCallIds.length) return null
  return { tokens: step.usage.output, perSecond: step.requestDurationMs !== undefined && step.requestDurationMs > 0
    ? step.usage.output * 1000 / step.requestDurationMs : null }
}

export function replyThoughts(steps: RunStep[], live?: RunProgress): string[] {
  const thoughts = steps.flatMap((step) => step.thinking?.trim() ? [step.thinking] : [])
  if (live?.thinking.trim() && !steps.some((step) => step.sequence === live.sequence)) thoughts.push(live.thinking)
  return thoughts
}

export function toolResultText(result: string): string {
  if (!result) return '尚无结果'
  // 旧的取消、中断记录保存的是纯文本，正常结果保存的是原生工具 JSON。
  let value: unknown
  try { value = JSON.parse(result) } catch { return result }
  if (typeof value !== 'object' || value === null || !('content' in value) || !Array.isArray(value.content)) return result
  const texts = value.content.flatMap((block: unknown) => typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string' ? [block.text] : [])
  return texts.length ? texts.join('\n') : '无文本结果，请查看原始记录'
}
export const runStatusNames = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }
export const triggerNames = { send: '发送', generate: '生成回复', retry: '重试', regenerate: '重新生成', continue: '续写' }
