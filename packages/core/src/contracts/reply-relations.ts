import { savedModelReply, type ChatMessage, type RunSummary } from './conversation'
import { conversationRows } from './conversation-rows'

export function resumeParent(run: RunSummary): string | null {
  return run.trigger === 'resume' ? run.retriedRunId : null
}

/** 每次读取或执行命令时按会话重建。只记录归属，不决定哪些内容可见。 */
export class ReplyRelations {
  readonly runs: readonly RunSummary[]
  readonly byId: ReadonlyMap<string, RunSummary>
  readonly saved: ReadonlyMap<string, string>
  readonly sessionId: string
  private readonly messages: readonly ChatMessage[]

  constructor(session: { id: string; messages: readonly ChatMessage[] }, executions: readonly RunSummary[]) {
    this.sessionId = session.id
    this.messages = session.messages
    this.runs = executions.filter(run => run.sessionId === session.id)
    this.byId = new Map(this.runs.map(run => [run.id, run]))
    this.saved = new Map(session.messages.filter(savedModelReply).map(m => [m.id, m.runId]))
  }

  rows(dismissed?: readonly string[]) {
    return conversationRows(this.messages, this.runs, dismissed)
  }

  /** 重试排除整个失败轮次。续跑只继承最近一次从头生成以来的尝试。 */
  runChain(latest: RunSummary, kind: 'retry' | 'resume'): RunSummary[] {
    const chain: RunSummary[] = []
    const seen = new Set<string>()
    let current = this.byId.get(latest.id)
    while (current && !seen.has(current.id)) {
      chain.push(current)
      seen.add(current.id)
      const parent: string | null = kind === 'retry' ? current.retriedRunId : resumeParent(current)
      current = parent ? this.byId.get(parent) : undefined
    }
    return chain.reverse()
  }

  resumedRunIds(id: string): ReadonlySet<string> {
    const run = this.byId.get(id)
    return new Set(run && resumeParent(run) ? this.runChain(run, 'resume').map(item => item.id) : [id])
  }
}
