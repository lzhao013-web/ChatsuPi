import { VisualTrial } from './VisualTrial'
import { LocalImagePicker } from './LocalImagePicker'
import { DrawingProposal, DrawingScope, drawingOutcome } from './DrawingApproval'
import { drawingPromptIssue } from '@chatsupi/core/illustration'
import { AssetImage } from './Appearance'
import { StatusAssemblyTrial } from './StatusActions'
import { ProcessingTrace } from './ProcessingTrace'
import { Fragment, memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Download, ImagePlus, List, ShieldAlert } from 'lucide-react'
import type { ReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ChatCommand, ChatMessage, ChatState, RunProgress, RunStep, RunSummary, ToolApprovalCommand, ToolApprovalOption, ToolCallView, ToolCallRecord, ToolAuthorization } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { activitySummary, callSummary, replyThoughts, replyTimeline, runStatusNames, toolCallSummary, toolResultImages, toolResultSummary, toolResultText, triggerNames, type ActivitySegment } from './transcript'
import { GenerationStatus, ThinkingPanel } from './GenerationStatus'
import { MarkdownContent } from './MarkdownContent'
import { ActivityToggle, useActivityExpansion } from './ActivityToggle'
import './inspector-dialogs.css'

type TraceView = { state: ChatState; send?: (command: ChatCommand) => void; busy?: boolean }
type Actions = Required<TraceView>
const statuses = { preparing: '准备中', awaiting: '等待授权', executing: '执行中', succeeded: '成功', failed: '失败', denied: '已拒绝', cancelled: '已取消', unknown: '结果未知，需核实' }
export const runStatusTones: Record<RunSummary['status'], string> = {
  running: 'is-accent',
  succeeded: 'is-success',
  failed: 'is-danger',
  cancelled: 'is-muted',
  interrupted: 'is-warning',
}
function toolIssue(calls: ToolCallView[]) {
  const outcome = drawingOutcome(calls)
  if (outcome) return outcome
  return calls.some((call) => call.status === 'unknown') ? '需核实'
    : calls.some((call) => call.status === 'failed') ? '工具失败' : calls.some((call) => call.status === 'denied') ? '已拒绝' : null
}
function formatAttemptMetrics(steps: RunStep[]): string | null {
  let output = 0
  let durationMs = 0
  let latestInput = 0
  let hasUsage = false
  for (const step of steps) {
    if (step.usage) {
      hasUsage = true
      output += step.usage.output
      if (step.usage.input > 0) latestInput = step.usage.input
    }
    if (typeof step.requestDurationMs === 'number' && step.requestDurationMs > 0) durationMs += step.requestDurationMs
  }
  const parts: string[] = []
  if (hasUsage) {
    parts.push(latestInput > 0 ? `输入 ${latestInput.toLocaleString('en-US')} · 输出 ${output.toLocaleString('en-US')} Token` : `输出 ${output.toLocaleString('en-US')} Token`)
  }
  if (durationMs > 0) parts.push(durationMs < 100 ? '<0.1s' : `${(durationMs / 1000).toFixed(1)}s`)
  return parts.length ? parts.join(' · ') : null
}

function hostOf(url: string) { try { return new URL(url).host } catch { return '该地址' } }
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`
function downloadLabel({ loaded, total }: { loaded: number; total: number | null }) {
  if (!loaded) return '正在连接…'
  return total ? `已下载 ${Math.min(100, Math.round(loaded / total * 100))}%（${megabytes(loaded)} / ${megabytes(total)}）` : `已下载 ${megabytes(loaded)}`
}
function ChangePreview({ preview, trial = false }: { preview: NonNullable<ToolCallRecord['changePreview']>; trial?: boolean }) {
  if (preview.kind === 'configuration') return <figure className="file-change-preview"><figcaption>{preview.title}</figcaption><pre tabIndex={0}>{preview.text}</pre>{preview.image && <div className="file-change-media"><AssetImage id={preview.image.id} alt={`${preview.image.label}预览`} className="file-change-image" /></div>}{trial && preview.visualTrial && <VisualTrial {...preview.visualTrial} />}{trial && preview.statusPanel && <StatusAssemblyTrial {...preview.statusPanel} />}</figure>
  const title = preview.kind === 'create' ? '新文件内容' : '修改差异'
  return <figure className="file-change-preview"><figcaption>{title}</figcaption>
    {preview.kind === 'create' && !preview.text ? <p className="hint">空文件 · 0 字节</p> :
      preview.kind === 'create' ? <pre tabIndex={0} aria-label={title}>{preview.text}</pre> :
        <pre tabIndex={0} aria-label={title} className="file-change-diff"><code className="diff-code">{preview.text.replace(/\n$/, '').split('\n').map((line, i) =>
          <span key={i} className={`diff-line ${line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : line.startsWith('@@') ? 'diff-range' : ''}`}>{line}</span>)}</code></pre>}
  </figure>
}

function authorizationSummary(auth: ToolAuthorization): string {
  if (auth.source === 'automatic') return '模块声明的免审批操作'
  if (auth.source === 'experimental-auto') return '实验性自动批准'
  if (auth.source === 'once') return '仅批准本次调用'
  if (auth.source === 'denied') return '用户拒绝本次调用'
  const { grant } = auth
  const duration = { run: '本轮', session: '本会话', entity: '跨会话' }[grant.duration]
  const action = auth.source === 'blocked' ? '已拦截' : auth.source === 'reused' ? '沿用' : '新建'
  return `${action}${duration}${grant.effect === 'deny' ? '拒绝规则' : '授权'} · ${grant.scope} · ${grant.connection}`
}
function CommandProposal({ call }: { call: ToolCallView }) {
  return <div className="command-proposal">
    <div className="command-proposal-bar"><code className="command-scope">{call.scope}</code></div>
    <pre tabIndex={0} aria-label="完整命令" dir="ltr">{callSummary(call)}</pre>
  </div>
}
function ApprovalHead({ icon, title }: { icon: ReactNode; title: ReactNode }) {
  return <div className="tool-approval-head">
    <span className="tool-approval-badge" aria-hidden="true">{icon}</span>
    <strong>{title}</strong>
  </div>
}
function DenyApproval({ label, disabled, deny, toolLabel }: { label: string; disabled?: boolean; deny: (reason: string, duration: 'deny' | 'deny-run') => void; toolLabel?: string }) {
  const [reason, setReason] = useState('')
  return <div className="tool-approval-denial">
    <input type="text" aria-label="拒绝理由（选填）" placeholder="拒绝理由（选填，发给模型）" disabled={disabled} value={reason} onChange={event => setReason(event.target.value)} />
    <Button type="button" variant="danger-quiet" className="shrink-0" disabled={disabled} onClick={() => deny(reason, 'deny')}>{label}</Button>
    {toolLabel && <Button type="button" variant="danger-quiet" className="shrink-0" disabled={disabled} title={`同时拒绝本轮后续所有「${toolLabel}」调用`} onClick={() => deny(reason, 'deny-run')}>本轮拒绝此工具</Button>}
  </div>
}
function failureText(call: ToolCallRecord) {
  const text = toolResultText(call.result)
  if (call.changePreview && call.changePreview.kind !== 'configuration') return text
  try {
    const receipt = JSON.parse(text)
    return typeof receipt?.message === 'string' ? receipt.message : text
  } catch { return text }
}
function ToolDiagnostics({ call }: { call: ToolCallRecord }) {
  const [raw, setRaw] = useState(false)
  return <>{call.authorization && <p className="tool-approval-notice">{authorizationSummary(call.authorization)}</p>}
    {call.name === 'run_command' ? <CommandProposal call={call} />
    : <><h5>调用参数</h5><pre className="tool-data-surface">{JSON.stringify(call.args, null, 2)}</pre></>}
    <h5>执行结果</h5><pre className="tool-data-surface">{toolResultText(call.result)}</pre>
    {toolResultImages(call.result).map((src, index) => <img key={index} src={src} alt={call.name === 'preview_status_panel' ? (index === 0 ? '宽面板预览' : '窄面板预览') : `工具结果图片 ${index + 1}`} className="mt-2 max-w-full" loading="lazy" />)}
    <details className="chat-sub-disclosure" onToggle={e => setRaw(e.currentTarget.open)}><summary>原始记录 · 只读</summary>{raw && <pre className="tool-data-surface">{JSON.stringify(call, null, 2)}</pre>}</details></>
}

function ApprovalModes({ options, selected, choose, busy, edited }: {
  options: ToolApprovalOption[]; selected?: ToolApprovalOption; choose: (value?: ToolApprovalOption) => void; busy?: boolean; edited: boolean
}) {
  const name = useId()
  return <fieldset className="tool-approval-modes" role="radiogroup" disabled={busy}>
    <legend>授权范围</legend>
    <label className="check-label tool-approval-remember"><input type="radio" name={name} checked={!selected} onChange={() => choose()} />仅这次</label>
    {options.map(option => <label key={`${option.duration}:${option.range}`} className="check-label tool-approval-remember">
      <input type="radio" name={name} checked={selected === option} disabled={edited} onChange={() => choose(option)} />{option.label}
    </label>)}
  </fieldset>
}

function CompletedCall({ call }: { call: ToolCallRecord }) {
  return <>{call.changePreview && <ChangePreview preview={call.changePreview} />}<ToolDiagnostics call={call} /></>
}

function SavedCall({ sessionId, runId, callId }: { sessionId: string; runId: string; callId: string }) {
  const [record, setRecord] = useState<ToolCallRecord>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void window.chatsupiChat.toolCall(sessionId, runId, callId).then(value => {
      if (current) setRecord(value)
    }, cause => { if (current) setError(cause instanceof Error ? cause.message : '读取工具调用失败') })
    return () => { current = false }
  }, [sessionId, runId, callId])
  if (error) return <p role="alert" className="error-box">{error}</p>
  return record ? <CompletedCall call={record} /> : <p role="status">正在读取…</p>
}

function toolOutcome(call: ToolCallView) {
  if (call.name === 'run_command' && (call.status === 'succeeded' || call.status === 'failed')) {
    return 'result' in call ? toolResultSummary(call.result) : call.details?.summary
  }
}

type ToolCardProps = TraceView & { call: ToolCallView; standalone?: boolean; direct?: boolean; failureNumber?: number }
export function ToolCard({ state, ...props }: ToolCardProps) {
  const active = state.active.some(run => run.runId === props.call.runId)
  const { call } = props
  const waitingForBatch = active && call.name === 'generate_image' && call.status === 'preparing' && !!call.authorization &&
    state.toolCalls.some(other => other.runId === call.runId && other.step === call.step && other.status === 'awaiting')
  return <ToolCardContent {...props} active={active} waitingForBatch={waitingForBatch} sessionId={state.session?.id} imageState={call.imageRequest ? state : undefined} />
}

const ToolCardContent = memo(function ToolCardContent({ call, active, waitingForBatch, sessionId, imageState, send, busy, standalone = false, direct = false, failureNumber }:
  Omit<ToolCardProps, 'state'> & { active: boolean; waitingForBatch: boolean; sessionId?: string; imageState?: ChatState }) {
  const [selectedOption, setSelectedOption] = useState<ToolApprovalOption>()
  const [showParameters, setShowParameters] = useState(false)
  const [edits, setEdits] = useState<Record<string,string> | null>(null)
  const approval = call.approval
  const drawing = approval?.preview
  const issue = drawing && edits ? drawingPromptIssue(edits) : undefined
  const needsApproval = !!send && active && (!!approval || !!call.imageDownload)
  const [expanded, setExpanded] = useActivityExpansion(direct, { key: needsApproval, defaultOpen: needsApproval })
  const summary = callSummary(call)
  const preview = call.changePreview
  const command = call.name === 'run_command'
  const choices = approval?.options ?? []
  const selected = edits ? undefined : choices.find(option => option.duration === selectedOption?.duration && option.range === selectedOption.range)
  const primaryLabel = selected ? selected.confirmLabel ?? '按所选范围允许' : approval?.onceLabel ?? (preview ? (preview.kind === 'create' ? '创建文件' : '应用本次修改') : command ? '运行一次' : '允许这次调用')
  const outcome = toolOutcome(call)
  const heading = drawing ? `生成插画${drawing.batch ? ` · 第 ${drawing.batch.index}/${drawing.batch.total} 张` : ''} · ${approval.actor}`
    : preview?.kind === 'configuration' ? '应用配置修改？'
    : preview ? (preview.kind === 'create' ? '确认新建文件' : '确认修改文件')
      : command ? '运行这条本机命令？'
        : `需要你授权执行：${call.tool?.label ?? call.name}`
  const decide = (decision: ToolApprovalCommand['decision'], options?: Pick<ToolApprovalCommand, 'targetChoice' | 'imageChoice' | 'denialReason'>) => {
    if (!approval || !sessionId) return
    send?.({ type: 'tool.approve', sessionId, runId: call.runId, callId: call.callId, approvalId: approval.id, decision, ...options, ...(decision === 'once' && edits ? { textEdits: edits } : {}) })
  }
  const grant = ({ duration, range }: ToolApprovalOption) => decide({ duration, range })
  const editText = (key: string, value: string) => {
    const next = { ...call.proposedText, ...edits, [key]: value }
    if (!drawing) return setEdits(next)
    setSelectedOption(undefined)
    setEdits(Object.keys(next).some(k => next[k] !== call.proposedText?.[k]) ? next : null)
  }
  const status = call.status === 'executing' ? call.progress ?? statuses.executing
    : waitingForBatch ? '已批准，等待同批请求' : statuses[call.status]
  const actions = useRef<HTMLDivElement>(null)
  const drawingNotice = drawing && selected?.notice
  useLayoutEffect(() => {
    if (drawingNotice) actions.current?.scrollIntoView({ block: 'nearest' })
  }, [drawingNotice])
  const denial = <DenyApproval key={approval?.id} label={command ? '拒绝' : '拒绝调用'} disabled={busy} toolLabel={call.targetChoices || call.imageRequest ? undefined : call.tool?.label} deny={(denialReason, decision) => decide(decision, { denialReason })} />
  return <article className={`tool-call tool-${call.status}`} data-testid="tool-call" data-call-id={call.callId} data-run-id={call.runId}>
    <details className="tool-disclosure" open={expanded}>
      {direct ? <summary hidden /> : <summary className={standalone ? 'tool-heading activity-toggle' : 'tool-heading'} aria-expanded={expanded} onClick={(event) => { event.preventDefault(); setExpanded(!expanded) }}>
        <ChevronRight size={12} aria-hidden="true" />
        {failureNumber && call.status === 'failed' ? <>
          <strong>第 {failureNumber} 次</strong>
          <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{summary && `${summary} · `}{outcome || failureText(call)}</span>
        </> : <>
          <strong>{call.tool?.label ?? call.name}</strong>
          {summary && <span className="tool-target" title={summary}>{summary}</span>}<span className="tool-status">{outcome || status}</span>
        </>}
      </summary>}
      {needsApproval && call.targetChoices ? <div className="tool-approval" role="group" aria-label="选择本次操作的对象">
        <ApprovalHead icon={<List size={14} />} title="你指的是哪一个？" />
        <p className="tool-approval-notice">{approval?.notice ?? '选择只确定目标。若已有匹配授权，将沿用该授权。'}</p>
        <div className="tool-approval-choices">{call.targetChoices.map(option => <Button key={option.id} type="button" variant="secondary" className="tool-approval-choice" disabled={busy} onClick={() => decide('once', { targetChoice: option.id })}><span>{option.label}{option.hint && ` · ${option.hint}`}</span><span className="tool-approval-choice-id">{` · ${option.id.slice(-8)}`}</span></Button>)}</div>
        <div className="tool-approval-actions">{denial}</div>
      </div> : needsApproval && call.imageRequest && call.imageDownload ? <div className="tool-approval" role="group" aria-label="正在下载配置图片">
        <ApprovalHead icon={<Download size={14} />} title={`正在下载${call.imageRequest.label}`} />
        <GenerationStatus phase="waiting" label={downloadLabel(call.imageDownload)} />
        <p className="tool-approval-notice">来源：<code className="tool-approval-code">{hostOf(call.imageRequest.url ?? '')}</code>。{call.authorization?.source === 'experimental-auto' ? '已自动批准下载，通过校验后会直接应用修改。' : '下载完成后显示预览。'}停止生成可中断。</p>
      </div> : needsApproval && call.imageRequest ? <div className="tool-approval" role="group" aria-label="等待选择配置图片">
        {call.imageRequest.url ? <>
          <ApprovalHead icon={<Download size={14} />} title={`从该地址下载${call.imageRequest.label}？`} />
          <p className="tool-approval-notice">应用会向 <code className="tool-approval-code">{hostOf(call.imageRequest.url)}</code> 请求图片并保存到本机，下载后会先显示预览。</p>
          <div className="tool-approval-actions">
            <Button type="button" disabled={busy} onClick={() => decide('once')}>下载并预览</Button>
            {denial}
          </div>
        </> : <>
          <ApprovalHead icon={<ImagePlus size={14} />} title={`为${call.imageRequest.label}选择图片`} />
          <p className="tool-approval-notice">{call.scope}</p>
          {approval?.notice && <p className="tool-approval-notice">{approval.notice}</p>}
          <div className="tool-approval-actions"><LocalImagePicker state={imageState!} variant="primary" disabled={busy} square={call.imageRequest.shape === 'avatar'} choose={id => decide('once', { imageChoice: id })} />
            {denial}</div>
        </>}
      </div> : needsApproval && approval ? <>
        <div className={`tool-approval${drawing ? ' is-drawing' : ''}`} role="group" aria-label={heading}>
          <ApprovalHead icon={<ShieldAlert size={14} />} title={heading} />
          {drawing ? <DrawingProposal preview={drawing} approval={approval} call={call} edits={edits} />
          : command ? <CommandProposal call={call} /> : <div className="tool-approval-meta">
            {preview?.kind === 'configuration' ? <div className="tool-approval-field"><span className="tool-approval-label">作用范围：</span><span className="tool-approval-value">{call.scope}</span></div>
              : preview ? <div className="tool-approval-file-meta"><strong className="file-change-path">{preview.path}</strong><span className="tool-approval-file-dir">工作目录：<code className="tool-approval-code">{call.scope}</code></span></div>
                : <>
                  {summary && <div className="tool-approval-field"><span className="tool-approval-label">调用目标：</span><code className="tool-approval-code">{summary}</code></div>}
                  <div className="tool-approval-field"><span className="tool-approval-label">访问范围：</span><span className="tool-approval-value">{call.scope}</span></div>
                </>}
          </div>}
          {preview && <ChangePreview preview={preview} trial />}
          {!drawing && <p className="tool-approval-notice">发起者：{approval.actor} · 聊天连接：{approval.connection}</p>}
          {approval.notice && <p className="tool-approval-notice">{approval.notice}</p>}
          {call.proposedText && <details className={drawing ? 'tool-approval-params' : 'inspector-disclosure tool-approval-disclosure'}>
            <summary>查看或修改本次提示词</summary>
            <div className="tool-approval-prompt-fields">{Object.entries(edits ?? call.proposedText).map(([key, value]) =>
              <label key={key}>{key}<textarea aria-label={key} value={value} onChange={e => editText(key, e.target.value)} /></label>)}</div>
          </details>}
          {issue && <p role="alert" className="error-box">{issue}</p>}
          {call.proposedText && !!choices.length && !drawing && <ApprovalModes options={choices} selected={selected} choose={setSelectedOption} busy={busy} edited={!!edits} />}
          {selected?.notice && <p className="tool-approval-notice">{selected.notice}</p>}
          {edits && <p className="tool-approval-notice">修改后的文本仅用于本次调用。</p>}
          <div ref={actions} className="tool-approval-actions">
            {drawing && !!choices.length && <DrawingScope options={choices} selected={selected} choose={setSelectedOption} disabled={busy || !!edits} />}
            <Button type="button" disabled={busy || !!issue} onClick={() => selected ? grant(selected) : decide('once')}>{primaryLabel}</Button>
            {!call.proposedText && choices.map(option => <Button key={`${option.duration}:${option.range}`} type="button" variant="secondary" className="tool-approval-scope-btn" disabled={busy} onClick={() => grant(option)}>{option.label}</Button>)}
            {denial}
          </div>
        </div>
        {!command && !drawing && <details className="tool-details tool-approval-params" onToggle={e => setShowParameters(e.currentTarget.open)}><summary>参数与结果</summary>{expanded && showParameters && 'result' in call && <ToolDiagnostics call={call} />}</details>}
      </> : <div className="tool-details">{expanded && <>
        {direct && call.status === 'succeeded' && <p className="tool-approval-notice">{[call.tool?.label ?? call.name, summary, outcome || status].filter(Boolean).join(' · ')}</p>}
        {'result' in call ? <CompletedCall call={call} />
          : <SavedCall key={`${call.runId}:${call.callId}`} sessionId={sessionId!} runId={call.runId} callId={call.callId} />}
      </>}</div>}
    </details>
    {call.localError && <p className="error-box mt-2">仅本机可见：{call.localError}</p>}
    {preview && !call.localError && call.status === 'failed' && <p className="error-box mt-2">{failureText(call)}</p>}
    {call.status === 'unknown' && <p className="warning-box mt-2">外部操作可能已经发生，请先核实，不要直接重做。</p>}
  </article>
})

function approvalStatus(calls: ToolCallView[]) {
  if (calls.some(call => call.approval)) return '等待授权'
  return calls.length ? '正在下载图片' : null
}

export function ToolCallBatch({ calls, state, send, busy, direct = false }: Actions & { calls: ToolCallView[]; direct?: boolean }) {
  const id = useId()
  const approvals = calls.filter((call) => (call.approval || call.imageDownload) && state.active.some((run) => run.runId === call.runId))
  const issue = toolIssue(calls)
  const disclosureKey = JSON.stringify([approvals.map((call) => call.approval?.id ?? call.callId), issue])
  const defaultOpen = approvals.length > 0 || calls.some((call) => call.status === 'unknown' || call.status === 'failed')
  const [expanded, setExpanded] = useActivityExpansion(direct, { key: disclosureKey, defaultOpen })
  const status = approvalStatus(approvals) ?? issue
  return <section className={`tool-batch ${issue ? 'has-issue' : approvals.length ? 'is-awaiting' : ''}`} data-testid="tool-batch" data-expanded={expanded}>
    {!direct && <button type="button" className="tool-batch-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={12} className={expanded ? 'is-expanded' : ''} aria-hidden="true" /><span className="tool-batch-label">{toolCallSummary(calls)}</span>{status && <span className="activity-status">{status}</span>}
    </button>}
    <div id={id} hidden={!expanded} className={direct ? 'activity-segment' : 'tool-batch-calls'}>{calls.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}</div>
  </section>
}

function ExecutionStep({ step, calls, state, send, busy }: TraceView & { step: RunStep; calls: ToolCallView[] }) {
  const [choice, setChoice] = useState<{ key: string; expanded: boolean } | null>(null)
  const id = useId()
  const active = !!send && state.active.some((run) => run.runId === step.runId)
  const approvals = active ? calls.filter((call) => (call.approval || call.imageDownload)) : []
  const disclosureKey = approvals.map((call) => call.approval?.id ?? call.callId).join(',')
  const expanded = choice?.key === disclosureKey ? choice.expanded : approvals.length > 0
  const issue = toolIssue(calls)
  const status = approvalStatus(approvals) ?? issue
  return <section className={`execution-step ${issue ? 'has-issue' : ''}`} data-testid="execution-step" data-step={step.sequence}>
    <ActivityToggle variant="step" expanded={expanded} controls={id} toggle={() => setChoice({ key: disclosureKey, expanded: !expanded })}>
      <span>步骤 {step.sequence} · {step.toolCallIds.length} 次调用</span>{status && <span className="step-status">{status}</span>}
    </ActivityToggle>
    <div id={id} hidden={!expanded} className="step-content">
      {step.thinking && <div className="step-thinking" data-testid="step-thinking"><ThinkingPanel thinking={step.thinking} /></div>}
      {step.text && <MarkdownContent text={step.text} className="step-text" />}
      {calls.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}
      {step.toolCallIds.some((id) => !calls.some((call) => call.callId === id)) && <p className="hint">此步骤还有未进入执行的工具请求，不能视为已经执行。</p>}
    </div>
  </section>
}

export function carrierTitle(step: RunStep) {
  return `步骤 ${step.sequence} · 正文传输原始响应 · 只读`
}

export function CarrierContent({ step }: { step: RunStep }) {
  return <>
    <p className="hint">以下是正文载体的模型返回，不是工具执行结果。</p>
    <pre tabIndex={0}>{JSON.stringify(step.outputCarrier, null, 2)}</pre>
  </>
}

function CarrierRecord({ step }: { step: RunStep }) {
  return <details className="tool-details inspector-disclosure">
    <summary>{carrierTitle(step)}</summary>
    <CarrierContent step={step} />
  </details>
}

export function AttemptTrace({ run, adopted, state, send, busy, live, showProcessing = false }: TraceView & { showProcessing?: boolean; run: RunSummary; adopted?: boolean; live?: RunProgress }) {
  const calls = state.toolCalls.filter((call) => call.runId === run.id)
  const allSteps = state.runSteps.filter((step) => step.runId === run.id)
  const steps = allSteps.filter((step) => step.toolCallIds.length)
  const unlinked = calls.filter((call) => call.step === null)
  const metrics = formatAttemptMetrics(allSteps)
  const usageBadge = metrics && <span className="ui-pill is-mono">{metrics}</span>
  const information = adopted === undefined ? usageBadge : <>
    <div className="attempt-badges">
      <span className={`ui-pill ${runStatusTones[run.status]}`}>{runStatusNames[run.status]}</span>
      <span className="ui-pill">{triggerNames[run.trigger]}</span>
      {adopted && <span className="ui-pill is-accent">当前采用</span>}
      {usageBadge}
    </div>
    <p className="hint attempt-summary-line">{triggerNames[run.trigger]} · {runStatusNames[run.status]} · {adopted ? '当前正文来源' : run.status === 'running' ? '尚未完成' : '未采用到当前正文'} · {new Date(run.createdAt).toLocaleString()}</p>
    {run.retriedRunId && <p className="hint">{run.trigger === 'resume' ? '从已完成的工具批次继续，复用结果，不重放调用。' : '从头重试，不带入被重试轮次的工具历史。'}</p>}
    {run.error && <p className={`run-notice my-2 ${runStatusTones[run.status]}`}>{run.error}</p>}
  </>
  return <div className={`attempt-trace ${adopted ? 'is-adopted' : ''}`} data-testid="run-attempt" data-run-id={run.id}>
    {information}
    {showProcessing && run.processing && <ProcessingTrace run={run} />}
    {steps.map((step) => <ExecutionStep key={step.sequence} {...{ step, state, send, busy }} calls={calls.filter((call) => call.step === step.sequence)} />)}
    {run.status === 'running'
      ? live && <ThinkingPanel thinking={live.thinking} active={live.phase === 'thinking'} showStatus={false} />
      : <ThinkingPanel thinking={allSteps.findLast((step) => !step.toolCallIds.length)?.thinking ?? ''} />}
    {!!unlinked.length && <section className="execution-step"><p className="step-heading">旧调用 · 生成步骤未记录</p>{unlinked.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}</section>}
    {allSteps.filter(step => step.outputCarrier).map(step => <CarrierRecord key={step.sequence} step={step} />)}
    {!calls.length && <p className="hint my-2">本次没有工具执行记录。</p>}
    {run.status !== 'running' && run.text && !(showProcessing && run.processing && run.status === 'succeeded' && run.result.kind !== 'extend') && !steps.some((step) => step.text === run.text) && <details className="tool-details inspector-disclosure"><summary>这次尝试的输出 · 只读</summary><MarkdownContent text={run.text} className="activity-markdown" /></details>}
  </div>
}

function ActivityDisclosure({ label, run, calls, thinking, showRunStatus = true, children }: {
  label: string; run: RunSummary; calls: ToolCallView[]; thinking: boolean; showRunStatus?: boolean; children: ReactNode
}) {
  const [choice, setChoice] = useState<{ key: string; expanded: boolean } | null>(null)
  const id = useId()
  const active = run.status === 'running'
  const approvals = active ? calls.filter((call) => (call.approval || call.imageDownload)) : []
  const disclosureKey = JSON.stringify(approvals.map((call) => call.approval?.id ?? call.callId))
  const expanded = choice?.key === disclosureKey ? choice.expanded : approvals.length > 0
  const issue = toolIssue(calls)
  const executing = active && calls.find(call => call.status === 'executing')
  const progress = approvalStatus(approvals) ?? (executing ? executing.progress ?? '执行中' : null)
  const status = issue ?? (showRunStatus && !calls.length && run.status !== 'succeeded' && !active ? runStatusNames[run.status] : null)
  return <section className={`reply-activity ${issue || (showRunStatus && !calls.length && run.status === 'failed') ? 'has-issue' : approvals.length ? 'is-awaiting' : ''}`} data-testid="reply-activity" data-expanded={expanded}>
    <div className="activity-header">
      <ActivityToggle expanded={expanded} controls={id} toggle={() => setChoice({ key: disclosureKey, expanded: !expanded })}>
        <span>{label}</span>{progress && <span className="activity-status">{progress}</span>}{status && <span className="activity-status">{status}</span>}{thinking && <GenerationStatus phase="thinking" label="思考中" />}
      </ActivityToggle>
    </div>
    <div id={id} hidden={!expanded} className="activity-content">{children}</div>
  </section>
}

function ActivityGroup({ segments, run, thinkingStep, displayMode, renderText, state, send, busy }: Actions & {
  segments: ActivitySegment[]; run: RunSummary; thinkingStep?: number; displayMode: ReplyDisplayMode; renderText: (text: string) => ReactNode
}) {
  const calls = segments.flatMap((segment) => segment.calls)
  const renderCalls = (items: ToolCallView[], standalone = false) => {
    if (items.length === 1) return <ToolCard key={items[0].callId} call={items[0]} {...{ standalone, state, send, busy }} />
    if (!standalone) return <ToolCallBatch calls={items} {...{ state, send, busy }} />
    return <ActivityDisclosure label={toolCallSummary(items)} run={run} calls={items} thinking={false}>
      {items.map((call) => <ToolCard key={call.callId} {...{ call, state, send, busy }} />)}
    </ActivityDisclosure>
  }
  const legacyNote = <p className="hint mb-2">旧调用 · 未记录思考位置</p>
  const only = segments.length === 1 ? segments[0] : undefined
  if (only && !only.text) {
    const thinking = only.sequence === thinkingStep
    if (!calls.length) return <ThinkingPanel thinking={only.thinking} active={thinking} />
    if (!only.thinking && !thinking) return <>{only.sequence === null && legacyNote}{renderCalls(calls, true)}</>
  }
  const summary = activitySummary(segments, state.modules)
  const label = displayMode === 'compact' ? ['生成过程', summary].filter(Boolean).join(' · ') : summary
  return <ActivityDisclosure label={label} run={run} calls={calls} thinking={segments.some((segment) => segment.sequence === thinkingStep)}>
    {segments.map((segment) => <section className="activity-segment" data-testid="activity-segment" data-sequence={segment.sequence} key={segment.key}>
      {segment.sequence === null && legacyNote}
      <ThinkingPanel thinking={segment.thinking} active={segment.sequence === thinkingStep} showStatus={false} />
      {segment.text && renderText(segment.text)}
      {segment.calls.length > 0 && renderCalls(segment.calls)}
    </section>)}
  </ActivityDisclosure>
}

export function ReplyActivity({ activity, attempts, message, displayMode, state, send, busy, live, renderText, children }: Actions & {
  activity: ReturnType<typeof import('./timeline-data').activityIndex>
  attempts: RunSummary[]; message: ChatMessage | null; displayMode: ReplyDisplayMode; live?: RunProgress; renderText: (text: string) => ReactNode; children: ReactNode
}) {
  const adoptedRunId = message?.runId
  const latest = attempts.at(-1)
  if (!latest) return children
  const runs = attempts.map(run => ({ run, steps: activity.steps.get(run.id) ?? [], calls: activity.calls.get(run.id) ?? [] }))
  const hasTools = runs.some(({ steps, calls }) => calls.length || steps.some((step) => step.toolCallIds.length))
  if (!hasTools && (attempts.length > 1 || latest.error || (latest.status !== 'running' && latest.status !== 'succeeded'))) {
    const thoughtCount = runs.reduce((count, { run, steps }) => count + replyThoughts(steps, run === latest ? live : undefined).length, 0)
    if (!thoughtCount && !latest.error && attempts.length === 1) return children
    const label = `${thoughtCount ? `思考 ×${thoughtCount} · ` : ''}生成记录${attempts.length > 1 ? ` · ${attempts.length} 次尝试` : ''}`
    return <><ActivityDisclosure key={latest.id} label={label} run={latest} calls={[]} showRunStatus={!!message} thinking={live?.phase === 'thinking'}>
      {[...attempts].reverse().map((run, index) => index === 0 ? <AttemptTrace key={run.id} {...{ run, state, send, busy, live }} adopted={run.id === adoptedRunId} /> :
        <details className="previous-attempt chat-sub-disclosure" key={run.id}><summary>历史尝试 {attempts.length - index} · {triggerNames[run.trigger]} · {runStatusNames[run.status]}{run.id === adoptedRunId && ' · 当前正文来源'}</summary><AttemptTrace {...{ run, state, send, busy }} adopted={run.id === adoptedRunId} /></details>)}
    </ActivityDisclosure>{children}</>
  }
  return runs.map(({ run, steps, calls }, index) => {
    const progress = run === latest ? live : undefined
    return <Fragment key={run.id}>
      {runs.length > 1 && <p className="hint mb-2">尝试 {index + 1} · {run.id === adoptedRunId ? '正文来源' : runStatusNames[run.status]}</p>}
      {replyTimeline(run, steps, calls, { live: progress, displayMode, edited: run.id === adoptedRunId && message?.edited }).map((block) => block.kind === 'activity'
        ? <ActivityGroup key={block.key} segments={block.segments} thinkingStep={progress?.phase === 'thinking' ? progress.sequence : undefined} {...{ run, state, send, busy, displayMode, renderText }} />
        : <Fragment key={block.key}>{block.kind === 'text' ? renderText(block.text) : run === latest && children}</Fragment>)}
    </Fragment>
  })
}

export function executionOwner(run: RunSummary, state: ChatState): string {
  if (run.replyId === null) return '旧记录 · 无法确定所属回复'
  const index = state.session!.messages.findIndex((message) => message.id === run.replyId && message.author === 'model')
  if (index >= 0) return `所属助手回复：聊天 #${index + 1}`
  if (state.executions.some((item) => item.replyId === run.replyId && (item.outputMessageId !== null || item.result.kind === 'replace' || item.result.kind === 'extend'))) return '所属助手回复已删除 · 记录保留'
  return '所属助手回复尚未产生正文'
}
