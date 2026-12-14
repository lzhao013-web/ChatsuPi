import type { RunSummary, Session } from '../contracts/chat'
import type { ToolCallRecord, ToolGroup } from '../contracts/tools'
import { assistantDisplay } from '../pi/messages'
import { canRetry, continuationTarget, replacementTarget } from './operations'

/** 只有断点续跑才继承前一次尝试的工具结果和写入。 */
export function resumeParent(run: RunSummary): string | null {
  return run.trigger === 'resume' ? run.retriedRunId : null
}

/** 重试链用于排除整个失败轮次。断点链在最近一次从头生成处截止。 */
export function runChain(runs: readonly RunSummary[], latest: RunSummary, kind: 'retry' | 'resume'): RunSummary[] {
  const chain = [latest]
  const byId = new Map(runs.map(run => [run.id, run]))
  let current = latest
  while (true) {
    const parentId = kind === 'retry' ? current.retriedRunId : resumeParent(current)
    if (!parentId) break
    const parent = byId.get(parentId)
    if (!parent || parent === latest) break
    byId.delete(parent.id)
    chain.push(parent)
    current = parent
  }
  return chain.reverse()
}

export function resumedRunIds(runs: readonly RunSummary[], id: string): ReadonlySet<string> {
  const run = runs.find(item => item.id === id)
  return new Set(run && resumeParent(run) ? runChain(runs, run, 'resume').map(item => item.id) : [id])
}

export function checkpoint(session: Session, runs: readonly RunSummary[], latest: RunSummary, groups: readonly ToolGroup[], calls: readonly Pick<ToolCallRecord, 'runId' | 'status' | 'callId'>[], dismissedRunIds: readonly string[]) {
  if (!canRetry(latest)) return null
  const chain = runChain(runs, latest, 'resume')
  const ids = new Set(chain.map(run => run.id))
  // 断点会复用整批结果，不受跨轮工具历史开关控制。已移除的卡片不能再经断点带回。
  if (dismissedRunIds.some(id => ids.has(id))) return null
  const saved = groups.filter(group => ids.has(group.runId))
  const retained = saved.filter(group => {
    const head = group.messages[0]
    return head?.role === 'assistant' && head.stopReason !== 'length'
  })
  const recorded = new Set(saved.flatMap(group => group.messages.flatMap(message => message.role === 'toolResult' ? [`${group.runId}:${message.toolCallId}`] : [])))
  const incomplete = calls.filter(call => ids.has(call.runId))
  const partial = latest.result.kind === 'append' ? chain.findLast(run => run.outputMessageId !== null) : undefined
  const last = session.messages.at(-1)
  const anchor = chain[0].afterMessageId
  let issue = incomplete.some(call => call.status === 'unknown' || call.status === 'executing')
    ? '有工具结果未知，请先核实外部操作，不能从断点继续。'
    : incomplete.some(call => call.status !== 'cancelled' && call.status !== 'awaiting' && !recorded.has(`${call.runId}:${call.callId}`))
      ? '有工具结果缺少完整的批次记录，不能从断点继续。' : null
  if (!issue && !retained.length) return null
  if (!issue && (latest.result.kind === 'replace' ? replacementTarget(session) !== latest.result.messageId
    : latest.result.kind === 'extend' ? continuationTarget(session) !== latest.result.messageId
      : partial ? last?.id !== partial.outputMessageId || last.runId !== partial.id || last.status === 'complete' || last.edited
        : (last?.id ?? null) !== anchor)) issue = '回复或断点的位置已改变，不能从断点继续。'
  const text = retained.flatMap(({ messages }) => {
    const [head, ...results] = messages
    return head.role === 'assistant' && results.every(message => message.role === 'toolResult' && !message.isError)
      ? [assistantDisplay(head).text] : []
  }).filter(Boolean).join('\n\n')
  return { issue, groups: retained, text, chain, anchor, partialId: partial?.outputMessageId ?? null }
}