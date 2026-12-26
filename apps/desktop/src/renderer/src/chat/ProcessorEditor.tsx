import { useEffect, useRef, useState } from 'react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { configSchemaFor, destinations, type FieldRef, type Output, type ProcessingAttempt, type ProcessingStage, type ProcessingStep } from '@chatsupi/core/processing'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import { Button } from '../components/ui/button'
import { SettingSelect } from '../components/ui/settings'
import { ProcessorInputs } from './ProcessorInputs'
import { refId, triggers, type ProcessorPeer } from './processing-preview'
import './processing.css'

const types = { text: '文字', boolean: '是 / 否', number: '数值', list: '文字列表' }
const dest = (stage: ProcessingStage) => (stage === 'before' ? ['system','tail','user','history','field'] : ['display','draft','field']) as Output['to'][]
function Check({ label, value, change }: { label: string; value: boolean; change: (v: boolean) => void }) {
  return <label className="check-label"><input type="checkbox" checked={value} onChange={e => change(e.target.checked)} />{label}</label>
}
export function ProcessorEditor({ step, stage, peers, currentId, global, change, contentDraft }: { contentDraft?: ContentDraft; step: ProcessingStep; stage: ProcessingStage; peers: ProcessorPeer[]; currentId: string; global: GlobalConfiguration; change: (s: ProcessingStep) => void }) {
  const [sample, setSample] = useState(''), [trialModel, setTrialModel] = useState(global.defaultModelProfileId)
  const [attempt, setAttempt] = useState<ProcessingAttempt | null>(null), [error, setError] = useState(''), [testing, setTesting] = useState(false)
  const job = useRef<string | null>(null)
  const firstOutput = useRef<HTMLInputElement>(null)
  const advanced = useRef<HTMLDetailsElement>(null)
  useEffect(() => () => { if (job.current) void window.chatsupiChat.cancelProcessorTrial(job.current) }, [])
  const patch = (p: Partial<ProcessingStep>) => change({ ...step, ...p })
  const check = configSchemaFor(stage).safeParse({ step })
  const model = global.models.find(m => m.id === step.model), trial = global.models.find(m => m.id === (step.model ?? trialModel))
  const connection = (id?: string) => global.connections.find(c => c.id === id)?.name
  const models = global.models.map(m => <option key={m.id} value={m.id}>{m.name} · {connection(m.connectionId)}</option>)
  const index = peers.findIndex(p => p.id === currentId)
  const refs = peers.flatMap((p, i) => (p.outputs ?? []).flatMap(f => [false,true].flatMap(previous => {
    if (previous ? !f.retain : i >= index) return []
    const ref: FieldRef = { source: { $instance: p.id }, key: f.key, previous }
    return [{ ref, label: `${p.name} / ${f.key}${previous ? ' · 最近采用的版本' : ''}${p.enabled ? '' : ' · 默认停用'}`, type: f.type }]
  })))
  const conditions = refs.filter(r => r.type === 'boolean')
  const condition = step.condition ? refId(step.condition) : ''
  const test = async () => {
    const id = crypto.randomUUID(); job.current = id; setTesting(true); setError(''); setAttempt(null)
    try { setAttempt(await window.chatsupiChat.trialProcessor(id, { step, stage, modelId: trial!.id, sample })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '试跑失败') }
    finally { job.current = null; setTesting(false) }
  }
  const output = (i: number, p: Partial<Output>) => patch({ outputs: step.outputs.map((o, n) => n === i ? { ...o, ...p } : o) })
  const operations = step.triggers.map(t => triggers[t]).join('、') || '未选择操作'
  return <div className="processor-editor">
    <label>处理要求<textarea data-section="instruction" value={step.instruction} onChange={e => patch({ instruction: e.target.value })} /></label>
    <ProcessorInputs {...{ step, stage, refs, peers, contentDraft, patch }} />
    {step.outputs.length === 1 && step.outputs[0].type === 'text' ? <label className="flow-inline">处理结果<SettingSelect value={step.outputs[0].to} onChange={e => output(0, { to: e.target.value as Output['to'] })}>
      {dest(stage).map(k => <option key={k} value={k}>{k === 'field' ? '供其他步骤引用' : destinations[k]}</option>)}
    </SettingSelect></label> : <div className="flow-inline">处理结果<button type="button" className="text-button" onClick={() => {
      advanced.current!.open = true
      firstOutput.current?.focus({ preventScroll: true })
      firstOutput.current?.scrollIntoView({ block: 'center' })
    }}>{step.outputs.length} 个字段 · 编辑输出与去向</button></div>}
    <label className="flow-inline">处理模型<SettingSelect data-section="model" value={step.model ?? ''} onChange={e => patch({ model: e.target.value || null })}>
      <option value="">跟随发言模型和连接</option>{step.model && !model && <option value={step.model}>已删除的模型配置</option>}{models}
    </SettingSelect></label>
    {step.model && !model ? <p className="error-box">请重新选择处理模型。此步不会改用发言模型。</p> : <p className="hint">所选材料将发给{model ? `「${connection(model.connectionId)}」的 ${model.modelId}` : '本次发言模型（成员单独指定时优先）'}。</p>}
    <label className="flow-inline">执行条件<SettingSelect data-section="condition" value={condition} onChange={e => patch({ condition: conditions.find(r => refId(r.ref) === e.target.value)?.ref ?? null })}>
      <option value="">每次符合所选操作时</option>
      {step.condition && !conditions.some(r => refId(r.ref) === condition) && <option value={condition}>来源不可用 · {step.condition.key}</option>}
      {conditions.map(({ label, ref }) => <option key={refId(ref)} value={refId(ref)}>仅当「{label}」为是</option>)}
    </SettingSelect></label>
    <details ref={advanced} className="inspector-disclosure"><summary data-section="advanced">高级设置<span className="inspector-summary-meta">{Object.keys(triggers).every(t => step.triggers.includes(t as keyof typeof triggers)) ? '全部操作' : operations} · {step.outputs.length} 个字段</span></summary>
      <fieldset className="processor-outputs"><legend>适用操作</legend><div className="processor-checks">{(Object.keys(triggers) as ProcessingStep['triggers']).map(t => <Check key={t} label={triggers[t]} value={step.triggers.includes(t)} change={on => patch({ triggers: on ? [...step.triggers,t] : step.triggers.filter(v => v !== t) })} />)}</div></fieldset>
      <fieldset className="processor-outputs"><legend>输出与去向</legend>{step.outputs.map((f, i) => <div key={i} className="processor-output">
        <label>字段名<input ref={i === 0 ? firstOutput : undefined} value={f.key} onChange={e => output(i, { key: e.target.value })} /></label><label>类型<select value={f.type} onChange={e => { const type = e.target.value as Output['type']; output(i, { type, ...(type !== 'text' && { to: 'field' }) }) }}>{Object.entries(types).map(([id,label]) => <option value={id} key={id}>{label}</option>)}</select></label>
        <label>去向<select value={f.to} onChange={e => output(i, { to: e.target.value as Output['to'] })}>{dest(stage).filter(k => f.type === 'text' || k === 'field').map(k => <option value={k} key={k}>{destinations[k]}</option>)}</select></label>
        <Check label="供以后回合引用" value={f.retain} change={retain => output(i, { retain })} />
        {stage === 'after' && <Check label="公开给视觉联动等模块" value={!!f.publish} change={publish => output(i, { publish })} />}
        <button type="button" className="text-button" disabled={step.outputs.length === 1} onClick={() => patch({ outputs: step.outputs.filter((_,n) => n !== i) })}>移除字段</button>
      </div>)}<button type="button" className="text-button" onClick={() => patch({ outputs: [...step.outputs,{ key: `字段${step.outputs.length + 1}`, type: 'text', to: 'field', retain: false }] })}>＋ 添加输出字段</button></fieldset>
    </details>
    {!check.success && <p className="error-box">{check.error.issues.map(i => i.message).join('、')}</p>}
    <details className="inspector-disclosure"><summary>试跑此步</summary><p className="hint">用手填素材代替会话和上游字段，仍会发送专用资料。不执行触发条件，不保存或投递结果。点击试跑会实际请求一次模型，可能产生费用。</p>
      {!step.model && <label>试跑模型<select value={trialModel} disabled={!models.length} onChange={e => setTrialModel(e.target.value)}>{!trialModel && <option value="" disabled>{models.length ? '请选择模型' : '请先配置模型'}</option>}{models}</select></label>}
      <label>测试素材<textarea value={sample} onChange={e => setSample(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={!check.success || !trial || testing} onClick={() => void test()}>试跑此步</Button>{testing && <button type="button" className="text-button" onClick={() => job.current && void window.chatsupiChat.cancelProcessorTrial(job.current)}>停止试跑</button>}
      {error && <p className="error-box">{error}</p>}{attempt && <div><p>{attempt.profile} · {attempt.connection}</p><p className={attempt.state === 'failed' ? 'error-box' : 'hint'}>{attempt.note}</p><pre>{attempt.rawOutput}</pre><details><summary>实际指令和素材</summary><pre>{attempt.instruction}{'\n'}{JSON.stringify(attempt.material,null,2)}</pre></details></div>}
    </details>
  </div>
}
