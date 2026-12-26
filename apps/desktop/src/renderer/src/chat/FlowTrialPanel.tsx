import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { flowNodes, type ProcessingDetail, type ProcessingFlow, type ProcessingNode } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { StepBody, TraceRow } from './ProcessingTrace'
import { budgetWarning } from './processing-preview'

export interface TrialRun { id: string; flow: ProcessingFlow; running: boolean; detail: ProcessingDetail; error?: string }

export function FlowTrialPanel({ flow, global, invalid, trial, show }: {
  flow: ProcessingFlow; global: GlobalConfiguration; invalid: boolean; trial?: TrialRun; show: Dispatch<SetStateAction<TrialRun | undefined>>
}) {
  const [modelId, choose] = useState(global.defaultModelProfileId)
  const [sample, input] = useState(''), [history, setHistory] = useState('')
  const [materials, setMaterials] = useState<Record<string, string>>({})
  const job = useRef<string | null>(null), status = useRef<HTMLDivElement>(null)
  useEffect(() => () => { if (job.current) void window.chatsupiChat.cancelProcessorTrial(job.current) }, [])
  useLayoutEffect(() => {
    status.current?.focus({ preventScroll: true })
    status.current?.scrollIntoView({ block: 'start' })
  }, [trial?.id])
  const running = trial?.running
  const nodes = flowNodes(flow).filter(n => n.enabled && n.step.triggers.includes('send'))
  const mock = nodes.filter(n => n.step.modules.length || n.step.contentInputs?.length)
  const budget = budgetWarning(nodes, global.runBudget?.requests)
  const submit = async () => {
    const id = crypto.randomUUID()
    job.current = id
    show({ id, flow, running: true, detail: { attempts: [], mainRequests: [] } })
    try {
      const detail = await window.chatsupiChat.trialFlow(id, { flow, modelId, sample, materials, history: history.split('\n').filter(line => line.trim()) }, update => {
        show(current => {
          if (current?.id !== id || !current.running) return current
          const detail = current.detail
          if ('main' in update) return { ...current, detail: { ...detail, ...update } }
          const attempts = detail.attempts.filter(a => a.instanceId !== update.attempt.instanceId)
          return { ...current, detail: { ...detail, attempts: [...attempts, update.attempt] } }
        })
      })
      show({ id, flow, running: false, detail })
    } catch (e) {
      const error = e instanceof Error ? e.message : '流程试运行失败'
      show(current => current && { ...current, running: false, error })
    } finally { job.current = null }
  }
  const describe = (id: string) => {
    if (!id) return '未选择模型'
    const model = global.models.find(m => m.id === id)
    return model ? `${model.name} · ${global.connections.find(c => c.id === model.connectionId)?.name}` : '模型不可用'
  }
  const failed = trial?.detail.attempts.find(a => a.state === 'failed')
  const failure = trial?.error ?? (failed && `「${failed.name}」：${failed.note}`)
  return <>
    <details className="flow-trial inspector-disclosure"><summary>试运行整个流程</summary>
      <div className="processor-editor" onChange={() => show(undefined)}>
        <p className="hint">模拟一次发送，条件由实际输出决定，不使用预览选择。仅使用手填样本、步骤指令和专用资料，不读取实际聊天、角色设定或以前回合的字段。不调用工具，不保存回复或投递结果。</p>
        <label>试运行主模型<select value={modelId} disabled={running || !global.models.length} onChange={e => choose(e.target.value)}>{!modelId && <option value="" disabled>{global.models.length ? '请选择模型' : '请先配置模型'}</option>}{global.models.map(m => <option key={m.id} value={m.id}>{describe(m.id)}</option>)}</select></label>
        <label>模拟用户消息<textarea value={sample} disabled={running} onChange={e => input(e.target.value)} /></label>
        <label>模拟历史（可选，每行一条用户消息）<textarea value={history} disabled={running} onChange={e => setHistory(e.target.value)} /></label>
        {mock.map(n => <label key={n.id}>{n.name} · 代替模块资料和公开内容<textarea value={materials[n.id] ?? ''} disabled={running} onChange={e => setMaterials({ ...materials, [n.id]: e.target.value })} /></label>)}
        <div className="hint">将实际请求主模型和以下步骤的模型，最多 {nodes.length + 1} 次，可能产生费用。
          {nodes.map(n => <p key={n.id}>{n.name} → {describe(n.step.model ?? modelId)}{n.step.privateText && ' · 含专用资料'}</p>)}
        </div>
        {budget && <p className="flow-warning">{budget.message}</p>}
        {invalid && <p className="error-box">请先修正流程中的配置或引用。</p>}
        {!running && <div><Button type="button" variant="tinted" disabled={invalid || !sample.trim() || !global.models.some(m => m.id === modelId) || mock.some(n => !materials[n.id]?.trim())} onClick={() => void submit()}>开始试运行</Button></div>}
      </div>
    </details>
    {trial && <div className="flow-preview flow-trial-status" ref={status} tabIndex={-1}>
      <strong role="status">{running ? '试运行中' : failure ? '试运行未全部完成' : '试运行结果'}</strong>
      {running ? <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.cancelProcessorTrial(trial.id)}>停止试运行</Button> :
        <Button type="button" variant="secondary" onClick={() => show(undefined)}>返回预览</Button>}
      {failure && <p role="alert" className="error-box">{failure}</p>}
    </div>}
  </>
}

const elapsed = (ms?: number) => ms === undefined ? '' : ` · ${ms < 1000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`}`
export function TrialStep({ trial, node }: { trial: TrialRun; node: ProcessingNode }) {
  const a = trial.detail.attempts.find(a => a.instanceId === node.id)
  if (!a) return <TraceRow name={node.name} state="pending" status={!node.enabled ? '已停用' : trial.running ? '待执行' : '未执行'} />
  const status = { done: '已完成', running: a.note, skipped: '已跳过', failed: '未完成' }[a.state]
  const note = a.state === 'done' ? a.routes.filter(o => o.type === 'boolean').map(o => `${o.key}：${a.outputs?.[o.key] ? '是' : '否'}`).join('、') : a.state === 'running' ? '' : a.note
  return <TraceRow name={node.name} state={a.state} status={status + elapsed(a.milliseconds)} note={note}>
    {a.outputs && a.routes.map(o => {
      const value = a.outputs![o.key]
      return <div key={o.key}><h5>{o.key}</h5><pre>{Array.isArray(value) ? value.join('\n') : typeof value === 'boolean' ? value ? '是' : '否' : String(value)}</pre></div>
    })}
    <StepBody a={a} requests={[]} />
  </TraceRow>
}

export function TrialMain({ trial }: { trial: TrialRun }) {
  const { main, raw } = trial.detail
  const state = raw !== undefined ? 'done' : !main ? 'pending' : trial.running ? 'running' : 'failed'
  const status = { done: '已完成', pending: trial.running ? '待执行' : '未执行', running: '等待主模型', failed: '未完成' }[state]
  return <TraceRow name="主模型应答" state={state} status={status + elapsed(main?.milliseconds)} note={state === 'failed' ? trial.error : undefined}>
    {main && <><p className="processor-metrics">{main.connection} / {main.profile}</p>
      {raw !== undefined && <pre>{raw}</pre>}
    </>}
  </TraceRow>
}

export function TrialFinal({ trial }: { trial: TrialRun }) {
  const { raw, final, attempts } = trial.detail
  if (final === undefined) return <TraceRow name="最终回复" state="pending" status={trial.running ? '待生成' : '未生成'} />
  const attachments = attempts.flatMap(a => a.routes.filter(o => o.to === 'display' && a.outputs?.[o.key]).map(o => ({ id: a.instanceId, key: o.key, value: a.outputs![o.key] })))
  const note = `${raw === final ? '正文未修改' : '正文已修订'} · 附文 ${attachments.length} 项`
  return <TraceRow name="最终回复" state="done" status="已完成" note={note}>
    <pre>{final}</pre>
    {attachments.map(o => <div key={o.id + o.key}><h5>附文 · {o.key}</h5><pre>{String(o.value)}</pre></div>)}
  </TraceRow>
}
