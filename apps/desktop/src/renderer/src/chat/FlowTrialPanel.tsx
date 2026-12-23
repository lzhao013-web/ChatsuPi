import { useEffect, useRef, useState } from 'react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { flowNodes, type ProcessingDetail, type ProcessingFlow } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { StepBody } from './ProcessingTrace'

export function FlowTrialPanel({ flow, global, invalid }: { flow: ProcessingFlow; global: GlobalConfiguration; invalid: boolean }) {
  const [modelId, choose] = useState(global.defaultModelProfileId)
  const [sample, input] = useState(''), [history, setHistory] = useState('')
  const [materials, setMaterials] = useState<Record<string, string>>({})
  const [result, show] = useState<{ detail: ProcessingDetail; signature: string }>()
  const [error, report] = useState(''), [running, setRunning] = useState(false)
  const job = useRef<string | null>(null)
  useEffect(() => () => { if (job.current) void window.chatsupiChat.cancelProcessorTrial(job.current) }, [])
  const nodes = flowNodes(flow).filter(n => n.enabled && n.step.triggers.includes('send'))
  const mock = nodes.filter(n => n.step.modules.length || n.step.contentInputs?.length)
  const signature = JSON.stringify([flow, sample, history, materials, modelId])
  const submit = async () => {
    const id = crypto.randomUUID()
    job.current = id; setRunning(true); report(''); show(undefined)
    try {
      const detail = await window.chatsupiChat.trialFlow(id, { flow, modelId, sample, materials, history: history.split('\n').filter(line => line.trim()) })
      show({ detail, signature })
    } catch (e) { report(e instanceof Error ? e.message : '流程试运行失败') }
    finally { job.current = null; setRunning(false) }
  }
  const steps = (stage: 'before' | 'after') => result?.detail.attempts.filter(a => a.stage === stage).map(a => <div key={a.instanceId}>
    <strong>{a.name} · {a.state === 'done' ? '已完成' : a.state === 'skipped' ? '已跳过' : '未完成'}</strong>
    <p className={a.state === 'failed' ? 'error-box' : 'hint'}>{a.note}</p>
    <StepBody a={a} requests={[]} />
  </div>)
  const describe = (id: string) => {
    const model = global.models.find(m => m.id === id)
    return model ? `${model.name} · ${global.connections.find(c => c.id === model.connectionId)?.name}` : '模型不可用'
  }
  return <details className="flow-trial inspector-disclosure"><summary>试运行整个流程</summary>
    <div className="processor-editor">
      <p className="hint">模拟一次发送，按当前草稿中启用的步骤执行。仅使用手填样本、步骤指令和专用资料，不读取实际聊天、角色设定或以前回合的字段。不调用工具，不保存回复或投递结果。</p>
      <label>试运行主模型<select value={modelId} disabled={running} onChange={e => choose(e.target.value)}>{global.models.map(m => <option key={m.id} value={m.id}>{describe(m.id)}</option>)}</select></label>
      <label>模拟用户消息<textarea value={sample} disabled={running} onChange={e => input(e.target.value)} /></label>
      <label>模拟历史（可选，每行一条用户消息）<textarea value={history} disabled={running} onChange={e => setHistory(e.target.value)} /></label>
      {mock.map(n => <label key={n.id}>{n.name} · 代替模块资料和公开内容<textarea value={materials[n.id] ?? ''} disabled={running} onChange={e => setMaterials({ ...materials, [n.id]: e.target.value })} /></label>)}
      <div className="hint">将实际请求主模型和以下步骤的模型，最多 {nodes.length + 1} 次，可能产生费用。
        {nodes.map(n => <p key={n.id}>{n.name} → {describe(n.step.model ?? modelId)}{n.step.privateText && ' · 含专用资料'}</p>)}
      </div>
      {invalid && <p className="error-box">请先修正流程中的配置或引用。</p>}
      <div className="settings-inline-actions">{running ? <Button type="button" variant="secondary" onClick={() => job.current && void window.chatsupiChat.cancelProcessorTrial(job.current)}>停止试运行</Button> :
        <Button type="button" variant="tinted" disabled={invalid || !sample.trim() || !global.models.some(m => m.id === modelId) || mock.some(n => !materials[n.id]?.trim())} onClick={() => void submit()}>开始试运行</Button>}</div>
      {error && <p role="alert" className="error-box">{error}</p>}
      {result && <>
        {signature !== result.signature && <p className="hint">配置或样本已更改，以下是上次试运行的结果。</p>}
        {steps('before')}
        {result.detail.raw !== undefined && <div><strong>主模型原答</strong><pre>{result.detail.raw}</pre></div>}
        {steps('after')}
        {result.detail.final !== undefined && <div><strong>最终回复</strong><pre>{result.detail.final}</pre>
          {result.detail.attempts.flatMap(a => a.routes.filter(o => o.to === 'display' && a.outputs?.[o.key]).map(o => <div key={a.instanceId + o.key}><strong>附文 · {o.key}</strong><pre>{String(a.outputs![o.key])}</pre></div>))}</div>}
      </>}
    </div>
  </details>
}
