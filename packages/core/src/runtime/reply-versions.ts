import { initialGreetings, replyVersions, type ChatMessage, type RunSummary, type Session } from '../contracts/chat'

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

export function selectInitialGreeting(session: Session, messageId: string, index: number, hasRuns: boolean): void {
  const message = session.messages.find((item) => item.id === messageId)
  if (!message) throw new Error('消息不存在')
  if (message.author !== 'initial') throw new Error('此消息不是开场白')
  if (session.forkBaseMessageId || session.messages.length !== 1 || hasRuns) throw new Error('仅新会话且尚未开始对话时可切换开场白')
  const greetings = initialGreetings(message)
  if (greetings.length <= 1) throw new Error('当前开场白没有可切换的备选项')
  if (index < 0 || index >= greetings.length) throw new Error('备选开场白序号超出范围')
  const currentIndex = message.greetingIndex ?? 0
  if (currentIndex === index) return
  const currentGreeting = greetings[currentIndex]
  if (message.edited && currentGreeting) (message.greetingEdits ??= {})[currentGreeting.id] = message.text
  const target = greetings[index]
  const edited = message.greetingEdits?.[target.id]
  message.text = edited ?? target.renderedText
  message.edited = edited !== undefined
  message.greetingIndex = index
}
