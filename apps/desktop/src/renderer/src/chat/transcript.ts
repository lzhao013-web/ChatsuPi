import type { ReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ChatMessage, RunProgress, RunStep, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'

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
  // 成功批次的文字可进入可编辑正文。未编辑时按步骤还原，编辑或续写后以整条正文为准。
  const merged = run.outputMessageId !== null && ordered.some((step) => step.textInReply && step.text)
  const split = merged && !run.processing?.hold && !edited && run.result.kind !== 'extend' && run.trigger !== 'resume'
  const prefix = split ? ordered.filter((step) => step.textInReply && step.text).map((step) => step.text).join('\n\n') : ''
  const tail = split ? run.text.slice(prefix.length + 2) : run.text
  const lastToolText = !run.processing?.hold && compact && run.status !== 'running' && !edited && !tail.trim()
    ? ordered.findLast((step) => !step.toolTextOmitted && step.toolCallIds.length && step.text.trim()) : undefined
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
      const text = !run.processing?.hold && !step.toolTextOmitted && step.toolCallIds.length && step.text.trim() && (!merged || split) ? step.text : ''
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
export function toolResultImages(result: string): string[] {
  const content = storedToolResult(result)?.content
  if (!Array.isArray(content)) return []
  return content.flatMap((block: unknown) => {
    if (typeof block !== 'object' || block === null || !('type' in block) || block.type !== 'image' ||
      !('mimeType' in block) || (block.mimeType !== 'image/png' && block.mimeType !== 'image/jpeg') ||
      !('data' in block) || typeof block.data !== 'string') return []
    return [`data:${block.mimeType};base64,${block.data}`]
  })
}
export const runStatusNames = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }
export const triggerNames = { send: '发送', generate: '生成回复', retry: '重试', resume: '从断点继续', regenerate: '重新生成', continue: '续写' }
