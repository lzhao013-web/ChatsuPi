import type { RunIntent, RunOperation, RunSummary, Session } from '../contracts/chat'

export function replacementTarget(session: Session): string | null {
  const message = session.messages.at(-1)
  if (!message || message.author !== 'model') return null
  const entry = session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id)
  return entry?.mode.kind === 'message' && entry.mode.role === 'assistant' ? message.id : null
}

export function continuationTarget(session: Session): string | null {
  const message = session.messages.at(-1)
  if (!message || !message.text.trim()) return null
  const entry = session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id)
  return entry?.enabled && entry.mode.kind === 'message' && entry.mode.role === 'assistant' ? message.id : null
}

export function canRetry(run: RunSummary | undefined): boolean {
  return !!run && run.processing?.recovery !== 'draft' && ['failed', 'cancelled', 'interrupted'].includes(run.status)
}

export function resolveOperation(session: Session, intent: RunIntent, latest: RunSummary | undefined): RunOperation {
  let operation: RunOperation
  if (intent.type === 'retry' || intent.type === 'resume') {
    if (latest?.id === intent.runId && latest.processing?.recovery === 'draft') throw new Error('主模型已应答。可以只重试定稿或采用原答，不需要重新执行主请求和工具。')
    if (!latest || latest.id !== intent.runId || !canRetry(latest)) throw new Error('只能恢复当前会话最近一次失败、取消或异常中断的运行')
    operation = { trigger: intent.type, result: latest.result, retriedRunId: latest.id }
  } else {
    operation = {
      trigger: intent.type,
      retriedRunId: null,
      result: intent.type === 'regenerate'
        ? { kind: 'replace', messageId: intent.messageId }
        : intent.type === 'continue'
          ? { kind: 'extend', messageId: intent.messageId }
          : { kind: 'append' },
    }
  }
  if (operation.result.kind === 'replace' && replacementTarget(session) !== operation.result.messageId) {
    throw new Error('替换目标必须仍是聊天末尾的普通 assistant 模型回复。请调整消息或选择其他生成操作，未改为追加。')
  }
  if (operation.result.kind === 'extend' && continuationTarget(session) !== operation.result.messageId) {
    throw new Error('续写目标必须仍是聊天末尾、参与上下文且非空的普通 assistant 消息。请调整消息或选择其他生成操作，未改为追加。')
  }
  return operation
}
