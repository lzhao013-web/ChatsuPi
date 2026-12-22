import { replyVersions, type ActiveRun, type ChatMessage } from './conversation'
import type { ReplyRelations } from './reply-relations'
import { resourceVersion } from './entity-content'

export type ReplyFocus =
  | { readonly kind: 'saved'; readonly versionKey: string; readonly runId: string | null }
  | { readonly kind: 'attempt'; readonly runId: string }
  | { readonly kind: 'extension'; readonly runId: string; readonly baseVersionKey: string }
  | { readonly kind: 'execution'; readonly runIds: readonly string[] }

export type ReplySelection = Readonly<{
  replyId: string
  detached: boolean
  focus: ReplyFocus
  activeRunId: string | null
  versionRunIds: readonly string[]
  attemptIds: readonly string[]
}>

type ActiveTarget = Pick<ActiveRun, 'sessionId' | 'runId' | 'replyId' | 'result'>

function selectFocus(history: ReplyRelations, message: ChatMessage | null, attemptIds: readonly string[], active?: ActiveTarget): ReplyFocus {
  const saved = message && history.saved.get(message.id)
  if (active) {
    const run = history.byId.get(active.runId)
    const written = message && run?.replyId === message.id && run.outputMessageId === message.id &&
      (message.author !== 'model' || saved === run.id)
    if (!written) return active.result.kind === 'extend' && message
      ? { kind: 'extension', runId: active.runId, baseVersionKey: resourceVersion(message) }
      : { kind: 'attempt', runId: active.runId }
  }
  if (!message) return { kind: 'execution', runIds: attemptIds }
  const runId = saved && attemptIds.includes(saved) ? saved : null
  return { kind: 'saved', versionKey: resourceVersion(message), runId }
}

/** 只在该会话的快照内解析 ID。活动运行可以在正文写入后继续结算。 */
export function replySelections(history: ReplyRelations, active?: ActiveTarget, dismissed?: readonly string[]): ReplySelection[] {
  return history.rows(dismissed).map(({ id, message, attempts, detached }) => {
    const target = active?.sessionId === history.sessionId && active.replyId === id ? active : undefined
    const attemptIds = attempts.map(run => run.id)
    return {
      replyId: id, detached, focus: selectFocus(history, message, attemptIds, target), activeRunId: target?.runId ?? null,
      attemptIds, versionRunIds: message ? replyVersions(message, attempts).map(run => run.id) : [],
    }
  })
}
