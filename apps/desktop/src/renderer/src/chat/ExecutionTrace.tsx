import { useState } from 'react'
import { ChevronRight, Wrench } from 'lucide-react'
import type { ChatCommand, ChatState, RunStep, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { callSummary, runStatusNames, toolResultText, triggerNames } from './transcript'
import { ThinkingPanel } from './GenerationStatus'
import { MarkdownContent } from './MarkdownContent'

type Actions = { state: ChatState; send: (command: ChatCommand) => void; busy: boolean }
const statuses = { awaiting: '等待授权', executing: '执行中', succeeded: '成功', failed: '失败', denied: '已拒绝', cancelled: '已取消', unknown: '结果未知，需核实' }
function ToolCard({ call, state, send, busy }: Actions & { call: ToolCallRecord }) {
  const [remember, setRemember] = useState(false)
  const active = state.active.some((run) => run.runId === call.runId)
  const summary = callSummary(call)
  return <article className={`tool-call tool-${call.status}`} data-testid="tool-call" data-call-id={call.callId} data-run-id={call.runId}>
    <div className="tool-heading"><Wrench size={14} /><strong>{call.tool?.label ?? call.name}</strong><span className="tool-status">{statuses[call.status]}</span></div>
    {summary && <p className="tool-target">{summary}</p>}
    {call.status === 'unknown' && <p className="warning-box mt-2">外部操作可能已经发生，请先核实，不要直接重做。</p>}
    <details className="tool-details"><summary>参数与结果</summary><h5>调用参数</h5><pre>{JSON.stringify(call.args, null, 2)}</pre><h5>执行结果</h5><pre>{toolResultText(call.result)}</pre>
      <details><summary>原始记录 · 只读</summary><pre>{JSON.stringify(call, null, 2)}</pre></details>
    </details>
    {call.status === 'awaiting' && active && call.scope && <div className="tool-approval">
      <p className="warning-box break-words">访问范围：{call.scope}</p><p className="hint mt-2">只批准此工具请求。停止不能撤销已发生的读取、传输或费用。</p>
      <label className="check-label my-2"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />记住本会话相同工具、配置与范围的授权</label>
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => send({ type: 'tool.approve', sessionId: state.session!.id, runId: call.runId, callId: call.callId, allow: true, remember })}>允许这次调用</Button>
        <Button className="secondary-button" disabled={busy} onClick={() => send({ type: 'tool.approve', sessionId: state.session!.id, runId: call.runId, callId: call.callId, allow: false, remember: false })}>拒绝调用</Button></div>
    </div>}
  </article>
}

function ExecutionStep({ step, calls, state, send, busy }: Actions & { step: RunStep; calls: ToolCallRecord[] }) {
  const [choice, setChoice] = useState<boolean | null>(null)
  const awaiting = calls.some((call) => call.status === 'awaiting')
  const expanded = choice ?? (awaiting || !step.thinking)
  return <section className="execution-step" data-testid="execution-step" data-step={step.sequence}>
    <button className="step-toggle" aria-expanded={expanded} onClick={() => setChoice(!expanded)}>
      <ChevronRight size={13} className={expanded ? 'is-expanded' : ''} /><span>步骤 {step.sequence} · {step.toolCallIds.length} 次工具调用</span>{awaiting && <span className="tool-status">等待授权</span>}
    </button>
    {step.text && <MarkdownContent text={step.text} className="step-text" />}
    <div hidden={!expanded}>
      {step.thinking && <div data-testid="step-thinking"><MarkdownContent text={step.thinking} className="step-thinking" /></div>}
      {calls.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}
      {step.toolCallIds.some((id) => !calls.some((call) => call.callId === id)) && <p className="hint">此步骤还有未进入执行的工具请求，不能视为已经执行。</p>}
    </div>
  </section>
}

export function AttemptTrace({ run, adopted, state, send, busy }: Actions & { run: RunSummary; adopted: boolean }) {
  const calls = state.toolCalls.filter((call) => call.runId === run.id)
  const steps = state.runSteps.filter((step) => step.runId === run.id && step.toolCallIds.length)
  const unlinked = calls.filter((call) => call.step === null)
  return <div className="attempt-trace" data-testid="run-attempt" data-run-id={run.id}>
    <p className="hint">{triggerNames[run.trigger]} · {runStatusNames[run.status]} · {adopted ? '当前正文来源' : run.status === 'running' ? '尚未完成' : '未采用到当前正文'} · {new Date(run.createdAt).toLocaleString()}</p>
    {run.retriedRunId && <p className="hint">重试此前未完成的运行，不代表重新执行旧工具。</p>}
    {run.error && <p className="warning-box my-2">{run.error}</p>}
    {steps.map((step) => <ExecutionStep key={step.sequence} {...{ step, state, send, busy }} calls={calls.filter((call) => call.step === step.sequence)} />)}
    {!adopted && run.status !== 'running' && <ThinkingPanel thinking={state.runSteps.filter((step) => step.runId === run.id && !step.toolCallIds.length).at(-1)?.thinking ?? ''} />}
    {!!unlinked.length && <section className="execution-step"><p className="step-heading">旧调用 · 生成步骤未记录</p>{unlinked.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}</section>}
    {!calls.length && <p className="hint my-2">本次没有工具执行记录。</p>}
    {!adopted && run.status !== 'running' && run.text && !steps.some((step) => step.text === run.text) && <details className="tool-details"><summary>这次尝试的输出 · 只读</summary><MarkdownContent text={run.text} /></details>}
  </div>
}

export function ReplyActivity({ attempts, adoptedRunId, state, send, busy }: Actions & { attempts: RunSummary[]; adoptedRunId: string | null }) {
  const [expanded, setExpanded] = useState(false)
  if (!attempts.length) return null
  const active = attempts.some((run) => run.status === 'running')
  const calls = state.toolCalls.filter((call) => attempts.some((run) => run.id === call.runId))
  const unadoptedThinking = attempts.some((run) => run.id !== adoptedRunId && state.runSteps.some((step) => step.runId === run.id && step.thinking))
  if (!calls.length && attempts.length === 1 && !attempts[0].error && !unadoptedThinking) return null
  const latest = attempts.at(-1)!
  const status = calls.some((call) => call.status === 'awaiting') && active ? '等待授权'
    : calls.some((call) => call.status === 'executing') && active ? '执行中' : runStatusNames[latest.status]
  return <details className="reply-activity" data-testid="reply-activity" open={active || expanded} onToggle={(event) => { if (!active) setExpanded(event.currentTarget.open) }}>
    <summary><Wrench size={14} /><span>执行过程 · {calls.length} 次调用{attempts.length > 1 && ` · ${attempts.length} 次尝试`}</span><span className="tool-status">{status}</span></summary>
    {[...attempts].reverse().map((run, index) => index === 0 ? <AttemptTrace key={run.id} {...{ run, state, send, busy }} adopted={run.id === adoptedRunId} /> :
      <details className="previous-attempt" key={run.id}><summary>历史尝试 {attempts.length - index} · {triggerNames[run.trigger]} · {runStatusNames[run.status]}{run.id === adoptedRunId && ' · 当前正文来源'}</summary><AttemptTrace {...{ run, state, send, busy }} adopted={run.id === adoptedRunId} /></details>)}
  </details>
}

export function executionOwner(run: RunSummary, state: ChatState): string {
  if (run.replyId === null) return '旧记录 · 无法确定所属回复'
  const index = state.session!.messages.findIndex((message) => message.id === run.replyId && message.author === 'model')
  if (index >= 0) return `所属助手回复：聊天 #${index + 1}`
  if (state.executions.some((item) => item.replyId === run.replyId && (item.outputMessageId !== null || item.result.kind === 'replace'))) return '所属助手回复已删除 · 记录保留'
  return '所属助手回复尚未产生正文'
}
