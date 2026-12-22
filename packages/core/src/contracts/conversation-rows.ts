import type { ChatMessage, RunSummary } from './conversation'

interface ReplyRow { id: string; message: ChatMessage | null; attempts: RunSummary[]; detached: boolean }

/** 已有回复跟随消息排序。无正文卡片只展示未移除的尝试，定位消息删除后仅保留仍在运行的尝试。 */
export function conversationRows(messages: readonly ChatMessage[], executions: readonly RunSummary[], dismissedRunIds: readonly string[] = []): ReplyRow[] {
  const owners = new Map<string, RunSummary[]>()
  for (const run of executions) if (run.replyId !== null) {
    const attempts = owners.get(run.replyId) ?? []
    attempts.push(run); owners.set(run.replyId, attempts)
  }
  const ids = new Set(messages.map((message) => message.id))
  const dismissed = new Set(dismissedRunIds)
  const slots = new Map<string | null, ReplyRow[]>()
  const detached: ReplyRow[] = []
  for (const [id, attempts] of owners) {
    if (ids.has(id) || attempts.some((run) => run.outputMessageId !== null || run.result.kind === 'replace' || run.result.kind === 'extend')) continue
    const visible = attempts.filter((run) => run.status === 'running' || (!dismissed.has(run.id) && (run.afterMessageId === null || ids.has(run.afterMessageId))))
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
