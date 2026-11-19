import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, History } from 'lucide-react'
import { replyVersions, type ChatCommand, type ChatMessage, type ChatState, type RunSummary } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { AttemptTrace } from './ExecutionTrace'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'
import { replyOutput } from './transcript'

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const rateFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

export function MessageFooter({ message, attempts, state, send, busy, primary, menu }: {
  message: ChatMessage; attempts: RunSummary[]; state: ChatState; send: (command: ChatCommand) => void; busy: boolean
  primary: ReactNode; menu: (activate: (action: () => void) => void, records: ReactNode) => ReactNode
}) {
  const [recordsOpen, setRecordsOpen] = useState(false)
  const timestamp = attempts.find((run) => run.id === message.runId)?.createdAt ?? message.createdAt
  const fullTime = dateTimeFormat.format(new Date(timestamp))
  const output = replyOutput(message, state.runSteps)
  const variants = replyVersions(message, attempts)
  const index = variants.findIndex((run) => run.id === message.runId)
  const paged = variants.length > 1 && index >= 0
  const locked = busy || state.active.some((run) => run.sessionId === state.session!.id)
  const select = (run: RunSummary) => send({ type: 'message.version', sessionId: state.session!.id, version: state.session!.version, messageId: message.id, runId: run.id })
  const versions = paged && <div className="reply-versions" role="group" aria-label="回复版本" data-testid="reply-versions">
    <button type="button" className="icon-button" aria-label="上一个回复版本" disabled={locked || index === 0} onClick={() => select(variants[index - 1])}><ChevronLeft size={14} aria-hidden="true" /></button>
    <span aria-live="polite">{index + 1} / {variants.length}</span>
    <button type="button" className="icon-button" aria-label="下一个回复版本" disabled={locked || index === variants.length - 1} onClick={() => select(variants[index + 1])}><ChevronRight size={14} aria-hidden="true" /></button>
  </div>
  return <footer className="reply-footer">
    <div className="message-info" data-testid="message-info">
      <time className="message-time" dateTime={timestamp} title={fullTime} aria-label={`消息时间：${fullTime}`}>{fullTime}</time>
      {output && <span data-testid="message-output-tokens" title={`当前版本最终模型响应的接口输出用量，包含接口计入的思考 Token${message.edited ? '，保留生成时用量，不按手动编辑后的正文重算' : ''}`}>输出 {output.tokens.toLocaleString('en-US')} Token</span>}
      {output && output.perSecond !== null && <span data-testid="message-output-speed" title="平均输出速度：最终响应输出 Token ÷ 该次模型请求耗时，包含等待和思考，不含工具执行与授权等待">{rateFormat.format(output.perSecond)} Token/s</span>}
    </div>
    <MessageActions primary={primary} versions={versions}
      menu={(activate) => menu(
        activate,
        attempts.length > 0 && <button type="button" aria-haspopup="dialog" title="生成记录与思考全文" onClick={() => activate(() => setRecordsOpen(true))}><History size={14} aria-hidden="true" />生成记录</button>,
      )} />
    {recordsOpen && <Dialog title="生成记录" closeLabel="关闭生成记录" closeOnBackdrop onClose={() => setRecordsOpen(false)} className="reply-records-dialog">
      {[...attempts].reverse().map((run) => {
        const edited = run.id === message.runId && message.edited ? message.text : message.replyEdits?.[run.id]
        return <section className="reply-record" key={run.id}>
          <AttemptTrace {...{ run, state, send, busy }} adopted={run.id === message.runId} />
          {edited !== undefined && <details className="tool-details"><summary>此版本的手动编辑</summary><MarkdownContent text={edited || '（空回复）'} /></details>}
        </section>
      })}
    </Dialog>}
  </footer>
}
