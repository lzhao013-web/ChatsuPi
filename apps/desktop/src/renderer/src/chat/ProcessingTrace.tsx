import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Circle, CircleAlert, CircleDot, MessageSquare, Minus } from 'lucide-react'
import type { ChatCommand, RequestSnapshot, RunProgress, RunSummary, SessionChatState } from '@chatsupi/core/chat-contracts'
import { destinations, type ProcessingAttempt, type ProcessingDetail, type ProcessingSummary } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { ActivityFold } from './ActivityToggle'
import { RequestDetails } from './RequestDetails'
import { MarkdownContent } from './MarkdownContent'
import { GenerationStatus, phaseLabels } from './GenerationStatus'
import './processing.css'

export function processingImpact(s: ProcessingSummary) {
  return [s.inputChanged && '输入有调整', s.adoptedRaw ? '已采用原答' : s.revised ? '正文已修订' : s.checked && '正文未改', s.attachments.length > 0 && `附文 ${s.attachments.length} 项`].filter(Boolean).join(' · ')
}
function Difference({ before, after }: { before: string; after: string }) {
  const a = before.split('\n'), b = after.split('\n'); let start = 0, end = 0
  while (start < Math.min(a.length,b.length) && a[start] === b[start]) start++
  while (end < Math.min(a.length,b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  return before === after ? <p className="hint">文字未变。</p> : <div className="processor-difference">{start > 0 && <small>前 {start} 行未变</small>}{before && <div><strong>原文</strong><pre>{a.slice(start,a.length-end).join('\n')}</pre></div>}<div><strong>采用</strong><pre>{b.slice(start,b.length-end).join('\n')}</pre></div>{end > 0 && <small>后 {end} 行未变</small>}</div>
}
function Wire({ request }: { request: RequestSnapshot }) {
  const [copied,setCopied] = useState(false)
  return <RequestDetails request={request} copied={copied} copy={text => void window.chatsupiChat.copyText(text).then(() => setCopied(true))} />
}
type Phase = RunProgress['phase']
const stepIcons = { running: CircleDot, done: Check, skipped: Minus, failed: CircleAlert, pending: Circle, main: MessageSquare }

export function TraceRow({ name, state, status, note, children }: {
  name: string; state: keyof typeof stepIcons; status: string; note?: string; children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const Icon = stepIcons[state]
  const title = <>
    <Icon className="processor-node" size={15} aria-hidden="true" /><strong>{name}</strong>
    <span className="processor-row-status">{status}</span>{children && <ChevronRight className="processor-chevron" size={14} aria-hidden="true" />}
    {note && <span className="processor-row-note">{note}</span>}
  </>
  return <li className="processor-row" data-state={state}>
    {children ? <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="processor-row-toggle">{title}</summary>
      {open && <div className="processor-row-body">{children}</div>}
    </details> : <div className="processor-row-toggle">{title}</div>}
  </li>
}

export function StepBody({ a, requests }: { a: ProcessingAttempt; requests: RequestSnapshot[] }) {
  const wire = requests.find(r => r.sequence === a.request), values = a.outputs
  return <>
    <p className="processor-metrics">{a.connection} / {a.profile}{a.milliseconds !== undefined && ` · ${(a.milliseconds / 1000).toFixed(1)} 秒`}{a.tokens && ` · 输入 ${a.tokens.input} / 输出 ${a.tokens.output} Token`}</p>
    {a.condition && <p className="hint">条件：{a.condition.key} = {a.condition.value === null ? '无值' : a.condition.value ? '是' : '否'}</p>}
    {a.changes.map((change, i) => <ActivityFold variant="step" key={i} summary={`${change.label} · 查看差异`}><Difference {...change} /></ActivityFold>)}
    <ActivityFold variant="step" summary="展开幕后内容">
      <h5>实际指令</h5><pre>{a.instruction}</pre>
      {a.material.map((m, i) => <div key={i}><h5>{m.label}</h5><pre>{typeof m.value === 'string' ? m.value : JSON.stringify(m.value)}</pre></div>)}
      {values && a.routes.map(f => <div key={f.key}><h5>{f.key} → {destinations[f.to]}{f.retain && ' · 随版本保存'}</h5><pre>{typeof values[f.key] === 'string' ? String(values[f.key]) : JSON.stringify(values[f.key])}</pre></div>)}
      {a.rawOutput !== undefined && <><h5>处理模型原始返回</h5><pre>{a.rawOutput}</pre></>}
      {wire && <Wire request={wire} />}
    </ActivityFold>
  </>
}

function stepNote(a: ProcessingAttempt) {
  if (a.state === 'running') return undefined
  if (a.state !== 'done') return a.note
  if (a.changes.length) return a.changes.map(c => c.label).join('、')
  return a.routes.map(f => `${f.key} · ${f.retain ? '随版本保存' : f.to === 'display' ? '仅展示' : '本轮字段'}`).join('、')
}

export function ProcessingTrace({ run, phase, showImpact = false }: { run: RunSummary; phase?: Phase; showImpact?: boolean }) {
  const [record,setRecord] = useState<ProcessingDetail | null>(null), [error,setError] = useState('')
  useEffect(() => { let current = true, revision = 0
    const read = () => { const n = ++revision; void window.chatsupiChat.processingDetail(run.sessionId,run.id).then(d => { if (current && n === revision) setRecord(d) }, e => { if (current && n === revision) setError(String(e)) }) }
    read(); const off = window.chatsupiChat.subscribe(e => { if ((e.type === 'processing.changed' || e.type === 'finished') && e.sessionId === run.sessionId) read() }); return () => { current = false; off() }
  }, [run.sessionId, run.id])
  if (!record) return <p className="hint">{error || '正在读取本次处理记录…'}</p>
  const requests = record.requests ?? []
  const steps = (stage: ProcessingAttempt['stage']) => record.attempts.map((a, i) => a.stage === stage &&
    <TraceRow key={i} name={a.name} state={a.state}
      status={a.state === 'running' ? a.note : { done: '已完成', skipped: '已跳过', failed: '未完成' }[a.state]}
      note={stepNote(a)}>
      <StepBody a={a} requests={requests} />
    </TraceRow>)
  const pending = phase === 'preparing' && !record.mainRequests.length
  const adopted = record.adoptedRaw ? '明确采用原答' : run.result.kind === 'extend' ? '当时采用的新增正文' : '当时采用的正文'
  const impact = showImpact && !phase && run.status === 'succeeded' && run.processing && processingImpact(run.processing)
  return <section className="processor-trace" aria-label="本轮处理记录">
    {impact && <p className="processor-metrics">{impact}</p>}
    <ol>{steps('before')}
      <TraceRow name="主模型应答" state={pending ? 'pending' : 'main'} status={pending ? '待开始' : record.mainRequests.length ? `${record.mainRequests.length} 次请求` : '无请求记录'}>
        {record.main && <p className="processor-metrics">{record.main.connection} / {record.main.profile}</p>}
        {record.mainRequests.map(n => { const r = requests.find(r => r.sequence === n); return r && <Wire key={n} request={r} /> })}
        {record.raw !== undefined && <ActivityFold variant="step" summary="查看模型原答"><pre>{record.raw}</pre></ActivityFold>}
      </TraceRow>
      {steps('after')}
    </ol>
    {record.final !== undefined && <ActivityFold variant="step" summary={adopted + (record.raw !== record.final ? ' · 已修订' : '')}><pre>{record.final}</pre></ActivityFold>}
  </section>
}
export function processingStage(phase: Phase) {
  return phase === 'preparing' ? '发送前处理' : phase === 'finalizing' ? '应答后处理' : phase === 'attaching' ? '附加处理' : undefined
}
export function ProcessingDraft({ draft, nested = false }: { draft: string; nested?: boolean }) {
  return <ActivityFold variant={nested ? 'step' : 'activity'} summary="查看未定稿" expandedSummary="收起未定稿">
    <MarkdownContent className="message-text chat-prose processor-draft" text={draft} />
  </ActivityFold>
}
export function ProcessingLive({ run, phase, step, label, draft, showStatus = true }: {
  run: RunSummary; phase: Phase; step?: string; label?: string; draft?: string; showStatus?: boolean
}) {
  const stage = processingStage(phase)
  const name = stage && step
  const text = name || label || phaseLabels[phase]
  const statusLabel = name ? `${text}，${stage}` : text
  const summary = showStatus ? <><GenerationStatus phase={phase} label={text} />{name && <span className="activity-status">{stage}</span>}</> : '处理记录'
  return <>
    <ActivityFold key={run.id} summary={summary} aria-label={showStatus ? statusLabel : undefined} title="本轮处理记录">
      <ProcessingTrace run={run} phase={phase} />
    </ActivityFold>
    {draft && <ProcessingDraft key={`${run.id}:draft`} draft={draft} />}
  </>
}
export function Recovery({ run, state, send, openCompression }: { run: RunSummary; state: SessionChatState; send: (cmd: ChatCommand) => void; openCompression?: () => void }) {
  const mode = run.processing?.recovery
  if (!mode || state.active.some(r => r.sessionId === state.session.id)) return null
  if (mode === 'compression') {
    const canSkip = state.generation.retry?.runId === run.id
    return <div className="processor-recovery" role="status">
      <strong>自动压缩未完成，主模型尚未收到请求</strong>
      {run.processing?.issue && <span>{run.processing.issue}</span>}
      <div className="processor-recovery-actions">
        {canSkip && <Button type="button" variant="tinted" size="sm" onClick={() => send({ type: 'retry', sessionId: state.session.id, version: state.session.version, runId: run.id, skipAutoCompression: true })}>跳过本次压缩并继续</Button>}
        {openCompression && <Button type="button" variant="secondary" size="sm" onClick={openCompression}>调整压缩设置</Button>}
      </div>
    </div>
  }
  const canApply = mode === 'extra' || state.executions.at(-1)?.id === run.id
  const command = (action: 'adopt' | 'retry') => send({type:'processing.recover', action, sessionId:state.session.id, version:state.session.version, runId:run.id})
  return <div className="processor-recovery" role="status"><strong>{mode === 'draft' ? '原答已保留，尚未采用' : '正文已完成，附加处理未完成'}</strong>{run.processing?.issue && <span>{run.processing.issue}</span>}{canApply && <div className="processor-recovery-actions"><Button type="button" variant="secondary" size="sm" onClick={() => command('retry')}>{mode === 'draft' ? '只重试定稿' : '重试附加处理'}</Button>{mode === 'draft' && <Button type="button" variant="secondary" size="sm" onClick={() => command('adopt')}>采用原答</Button>}</div>}</div>
}
