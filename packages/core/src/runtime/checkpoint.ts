import type { RunSummary, Session } from '../contracts/chat'
import type { ReplyRelations } from '../contracts/reply-relations'
import type { ToolCallRecord, ToolGroup } from '../contracts/tools'
import { assistantDisplay } from '../pi/messages'
import { canRetry, continuationTarget, replacementTarget } from './operations'

export function checkpoint(session: Session, history: ReplyRelations, latest: RunSummary, groups: readonly ToolGroup[], calls: readonly Pick<ToolCallRecord, 'runId' | 'status' | 'callId'>[], dismissedRunIds: readonly string[]) {
  if (!canRetry(latest)) return null
  const chain = history.runChain(latest, 'resume')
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