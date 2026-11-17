import { replyVersions, type ChatMessage, type RunSummary, type Session } from '../contracts/chat'

export function rememberReplyEdit(message: ChatMessage): void {
  if (message.edited && message.runId) (message.replyEdits ??= {})[message.runId] = message.text
}

export function selectReplyVersion(session: Session, messageId: string, runId: string, runs: RunSummary[]): void {
  const message = session.messages.find((message) => message.id === messageId)
  if (!message) throw new Error('消息不存在')
  const candidate = replyVersions(message, runs).find((run) => run.id === runId)
  if (!candidate) throw new Error('此运行不是这条消息的已完成回复版本')
  if (message.runId === runId) return
  rememberReplyEdit(message)
  const edited = message.replyEdits?.[runId]
  message.text = edited ?? candidate.text
  message.edited = edited !== undefined
  message.status = 'complete'
  message.runId = runId
}
