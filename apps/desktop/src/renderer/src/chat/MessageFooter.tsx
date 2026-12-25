import { processingImpact } from './ProcessingTrace'
import { memo, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, History } from 'lucide-react'
import { initialGreetings, type ChatCommand, type ChatMessage, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { AttemptTrace } from './ExecutionTrace'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'
import type { TimelineItem } from './timeline-data'
import './inspector-dialogs.css'

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const rateFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

const MessageInfo = memo(function MessageInfo({ timestamp, edited, tokens, perSecond }: {
  timestamp: string; edited: boolean; tokens?: number; perSecond?: number | null
}) {
  const fullTime = dateTimeFormat.format(new Date(timestamp))
  return <div className="message-info" data-testid="message-info">
    <time className="message-time" dateTime={timestamp} title={fullTime} aria-label={`消息时间：${fullTime}`}>{fullTime}</time>
    {tokens !== undefined && <span data-testid="message-output-tokens" title={`当前版本最终模型响应的接口输出用量，包含接口计入的思考 Token${edited ? '，保留生成时用量，不按手动编辑后的正文重算' : ''}`}>输出 {tokens.toLocaleString('en-US')} Token</span>}
    {perSecond != null && <span data-testid="message-output-speed" title="平均输出速度：最终响应输出 Token ÷ 该次模型请求耗时，包含等待和思考，不含工具执行与授权等待">{rateFormat.format(perSecond)} Token/s</span>}
  </div>
})

export function MessageFooter({ message, row, state, send, busy, primary, menu, links, bodyFirst }: {
  message: ChatMessage; row: TimelineItem; state: SessionChatState; send: (command: ChatCommand) => void; busy: boolean; bodyFirst: boolean
  links?: ReactNode; primary: ReactNode; menu: (activate: (action: () => void) => void, records: ReactNode) => ReactNode
}) {
  const [onlyAdopted, setOnlyAdopted] = useState(false)
  const { attempts, source, focus, output, versionRunIds: variants } = row
  const processed = focus.kind === 'saved' && (!bodyFirst || source?.status !== 'succeeded') && source?.processing
  const [recordsOpen, setRecordsOpen] = useState(false)
  const timestamp = source?.createdAt ?? message.createdAt
  const index = message.runId ? variants.indexOf(message.runId) : -1
  const paged = variants.length > 1 && index >= 0
  const greetings = initialGreetings(message)
  const greetingIndex = message.author === 'initial' ? (message.greetingIndex ?? 0) : 0
  const isInitialUntouched = message.author === 'initial' && !state.session.forkBaseMessageId && state.session.messages.length === 1 && state.executions.length === 0
  const canSwitchGreeting = !paged && greetings.length > 1 && isInitialUntouched
  const locked = busy || state.active.some((run) => run.sessionId === state.session.id)
  const select = (runId: string) => send({ type: 'message.version', sessionId: state.session.id, version: state.session.version, messageId: message.id, runId })
  const selectGreeting = (nextIndex: number) => send({ type: 'message.greeting', sessionId: state.session.id, version: state.session.version, messageId: message.id, index: nextIndex })
  const succeededCount = attempts.filter((run) => run.status === 'succeeded').length
  const unfinishedCount = attempts.length - succeededCount
  const versions = paged ? <div className="reply-versions" role="group" aria-label="回复版本" data-testid="reply-versions">
    <button type="button" className="icon-button" aria-label="上一个回复版本" disabled={locked || index === 0} onClick={() => select(variants[index - 1])}><ChevronLeft size={14} aria-hidden="true" /></button>
    <span aria-live="polite">{index + 1} / {variants.length}</span>
    <button type="button" className="icon-button" aria-label="下一个回复版本" disabled={locked || index === variants.length - 1} onClick={() => select(variants[index + 1])}><ChevronRight size={14} aria-hidden="true" /></button>
  </div> : canSwitchGreeting ? <div className="reply-versions" role="group" aria-label="备选开场白" data-testid="greeting-switcher">
    <button type="button" className="icon-button" aria-label="上一个开场白" disabled={locked || greetingIndex === 0} onClick={() => selectGreeting(greetingIndex - 1)}><ChevronLeft size={14} aria-hidden="true" /></button>
    <span aria-live="polite">{greetingIndex + 1} / {greetings.length}</span>
    <button type="button" className="icon-button" aria-label="下一个开场白" disabled={locked || greetingIndex >= greetings.length - 1} onClick={() => selectGreeting(greetingIndex + 1)}><ChevronRight size={14} aria-hidden="true" /></button>
  </div> : isInitialUntouched ? <span className="greeting-badge" data-testid="greeting-badge">开场白</span> : null
  return <footer className="reply-footer">{links}
    {processed && <button type="button" className="text-button inline-flex max-w-full items-center gap-1.5 text-left" aria-haspopup="dialog" onClick={() => { setOnlyAdopted(true); setRecordsOpen(true) }}>
      <History size={13} className="shrink-0" aria-hidden="true" /><span className="shrink-0">处理记录</span>
      {!bodyFirst && <span className="hint">{processingImpact(processed) || '查看本轮步骤'}</span>}
    </button>}
    <MessageInfo timestamp={timestamp} edited={message.edited} tokens={output?.tokens} perSecond={output?.perSecond} />
    <MessageActions primary={primary} versions={versions}
      menu={(activate) => menu(
        activate,
        attempts.length > 0 && <button type="button" aria-haspopup="dialog" title="生成记录与思考全文" onClick={() => activate(() => { setOnlyAdopted(false); setRecordsOpen(true) })}><History size={14} aria-hidden="true" />生成记录</button>,
      )} />
    {recordsOpen && <Dialog title="生成记录" closeLabel="关闭生成记录" closeOnBackdrop onClose={() => setRecordsOpen(false)} className="reply-records-dialog"
      footer={<div className="inspector-dialog-footer">
        <span className="hint">只读保留每次生成、思考与工具调用记录。</span>
        <Button type="button" variant="secondary" onClick={() => setRecordsOpen(false)}>关闭</Button>
      </div>}>
      <div className="records-overview">
        <span className="ui-pill">共 {attempts.length} 次尝试</span>
        {succeededCount > 0 && <span className="ui-pill is-success">{succeededCount} 次成功</span>}
        {unfinishedCount > 0 && <span className="ui-pill is-warning">{unfinishedCount} 次未完成</span>}
        {variants.length > 1 && <span className="ui-pill is-accent">支持 {variants.length} 个回复版本切换</span>}
      </div>
      <div className="inspector-stack">
        {[...attempts].reverse().filter(r => !onlyAdopted || r.id === message.runId).map((run, reverseIndex) => {
          const edited = run.id === message.runId && message.edited ? message.text : message.replyEdits?.[run.id]
          const adopted = run.id === message.runId
          return <section className={`reply-record ${adopted ? 'is-adopted' : ''}`} key={run.id}>
            <div className="reply-record-index">尝试 #{onlyAdopted ? attempts.indexOf(run) + 1 : attempts.length - reverseIndex}</div>
            <AttemptTrace showProcessing {...{ run, state, send, busy }} adopted={adopted} />
            {edited !== undefined && <details className="tool-details inspector-disclosure"><summary>此版本的手动编辑</summary><MarkdownContent text={edited || '（空回复）'} /></details>}
          </section>
        })}
      </div>
    </Dialog>}
  </footer>
}
