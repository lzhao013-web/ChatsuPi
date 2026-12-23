import { useEffect, useRef, useState } from 'react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { configSchemaFor, destinations, type FieldRef, type Output, type ProcessingAttempt, type ProcessingStage, type ProcessingStep } from '@chatsupi/core/processing'
import { ProcessorContentPicker } from './EntityContentPicker'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import { Button } from '../components/ui/button'
import './processing.css'

export interface ProcessorPeer { id: string; name: string; enabled: boolean; stage?: ProcessingStage; outputs?: Output[]; material: boolean }
export const triggers = { send: '发送', generate: '直接生成', regenerate: '重新生成', continue: '续写', retry: '重试' }
const types = { text: '文字', boolean: '是 / 否', number: '数值', list: '文字列表' }
const dest = (stage: ProcessingStage) => (stage === 'before' ? ['system','tail','user','history','field'] : ['display','draft','field']) as Output['to'][]
const equalRef = (a: FieldRef | null, b: FieldRef) => a?.source.$instance === b.source.$instance && a.key === b.key && a.previous === b.previous
function Check({ label, value, change }: { label: string; value: boolean; change: (v: boolean) => void }) {
  return <label className="check-label"><input type="checkbox" checked={value} onChange={e => change(e.target.checked)} />{label}</label>
}
export function ProcessorEditor({ step, stage, peers, currentId, global, change, contentDraft }: { contentDraft?: ContentDraft; step: ProcessingStep; stage: ProcessingStage; peers: ProcessorPeer[]; currentId?: string; global: GlobalConfiguration; change: (s: ProcessingStep) => void }) {
  const [sample, setSample] = useState(''), [trialModel, setTrialModel] = useState(global.defaultModelProfileId)
  const [attempt, setAttempt] = useState<ProcessingAttempt | null>(null), [error, setError] = useState(''), [testing, setTesting] = useState(false)
  const job = useRef<string | null>(null)
  useEffect(() => () => { if (job.current) void window.chatsupiChat.cancelProcessorTrial(job.current) }, [])
  const patch = (p: Partial<ProcessingStep>) => change({ ...step, ...p })
  const check = configSchemaFor(stage).safeParse({ step })
  const model = global.models.find(m => m.id === step.model), trial = global.models.find(m => m.id === (step.model ?? trialModel))
  const connection = (id?: string) => global.connections.find(c => c.id === id)?.name
  const models = global.models.map(m => <option key={m.id} value={m.id}>{m.name} · {connection(m.connectionId)}</option>)
  const index = peers.findIndex(p => p.id === currentId)
  const refs = peers.flatMap((p, i) => (p.outputs ?? []).flatMap(f => [false,true].flatMap(previous => {
    if (previous ? !f.retain : p.stage !== 'before' && stage === 'before' || p.stage === stage && i >= index) return []
    const ref: FieldRef = { source: { $instance: p.id }, key: f.key, previous }
    return [{ ref, label: `${p.name} / ${f.key}${previous ? ' · 最近采用的版本' : ''}${p.enabled ? '' : ' · 默认停用'}`, type: f.type }]
  })))
  const test = async () => {
    const id = crypto.randomUUID(); job.current = id; setTesting(true); setError(''); setAttempt(null)
    try { setAttempt(await window.chatsupiChat.trialProcessor(id, { step, stage, modelId: trial!.id, sample })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '试跑失败') }
    finally { job.current = null; setTesting(false) }
  }
  const output = (i: number, p: Partial<Output>) => patch({ outputs: step.outputs.map((o, n) => n === i ? { ...o, ...p } : o) })
  return <div className="processor-editor">
    <label>让 AI 做什么？<textarea value={step.instruction} onChange={e => patch({ instruction: e.target.value })} /></label>
    <label>处理模型<select value={step.model ?? ''} onChange={e => patch({ model: e.target.value || null })}><option value="">跟随会话模型和连接</option>{step.model && !model && <option value={step.model}>已删除的模型配置</option>}{models}</select></label>
    {step.model && !model ? <p className="error-box">请重新选择处理模型。此步不会改用会话模型。</p> : <p className="hint">所选材料将发给{model ? `「${connection(model.connectionId)}」的 ${model.modelId}` : '本次会话选择的模型'}。</p>}
    <label>什么时候执行？<select value={step.condition ? JSON.stringify(step.condition) : ''} onChange={e => patch({ condition: e.target.value ? JSON.parse(e.target.value) : null })}><option value="">每次符合所选操作时</option>{step.condition && !refs.some(r => r.type === 'boolean' && equalRef(step.condition, r.ref)) && <option value={JSON.stringify(step.condition)}>来源不可用 · {step.condition.key}</option>}{refs.filter(r => r.type === 'boolean').map(r => <option key={r.label + JSON.stringify(r.ref)} value={JSON.stringify(r.ref)}>仅当「{r.label}」为是</option>)}</select></label>
    <details className="inspector-disclosure"><summary>适用操作 · {step.triggers.map(t => triggers[t]).join('、') || '未选择'}</summary>
      <div className="processor-checks">{(Object.keys(triggers) as ProcessingStep['triggers']).map(t => <Check key={t} label={triggers[t]} value={step.triggers.includes(t)} change={on => patch({ triggers: on ? [...step.triggers,t] : step.triggers.filter(v => v !== t) })} />)}</div>
    </details>
    <fieldset className="processor-outputs"><legend>参考哪些内容？</legend>
      <Check label="本次提交的用户消息" value={step.user} change={user => patch({ user })} />
      <label>最近有效历史条数（不含本次输入）<input type="number" min="0" step="1" value={step.history} onChange={e => patch({ history: Number(e.target.value) })} /></label>
      {stage === 'after' && <div className="processor-checks"><Check label="模型原答" value={step.raw} change={raw => patch({ raw })} /><Check label="当前稿" value={step.draft} change={draft => patch({ draft })} /></div>}
      {stage === 'after' && <p className="hint">原答是主模型最初的回复。当前稿包含此前步骤已做的修订。</p>}
      {[false, true].map(previous => {
        const options = refs.filter(r => r.ref.previous === previous)
        const selected = options.filter(r => step.fields.some(f => equalRef(f, r.ref)))
        return !!options.length && <details key={String(previous)} className="inspector-disclosure"><summary>{previous ? '以前回合的结果' : '前面步骤的结果'} · {selected.map(r => r.label).join('、') || '未选择'}</summary>
          {options.map(({ ref, label }) => <Check key={JSON.stringify(ref)} label={label} value={step.fields.some(f => equalRef(f,ref))} change={on => patch({ fields: on ? [...step.fields,ref] : step.fields.filter(f => !equalRef(f,ref)) })} />)}
        </details>
      })}
      {peers.some(p => p.material) && <details className="inspector-disclosure"><summary>模块资料 · {step.modules.length} 项</summary>
        {peers.filter(p => p.material).map(p => <Check key={p.id} label={p.name} value={step.modules.some(r => r.$instance === p.id)} change={on => patch({ modules: on ? [...step.modules,{ $instance: p.id }] : step.modules.filter(r => r.$instance !== p.id) })} />)}
      </details>}
      {step.fields.filter(f => !refs.some(r => equalRef(f,r.ref))).map(f => <Check key={JSON.stringify(f)} label={`来源不可用 · ${f.key}（取消可移除）`} value change={() => patch({ fields: step.fields.filter(v => v !== f) })} />)}
      {step.modules.filter(m => !peers.some(p => p.id === m.$instance)).map(m => <Check key={m.$instance} label="资料实例不存在（取消可移除）" value change={() => patch({modules:step.modules.filter(v=>v!==m)})} />)}
      {contentDraft && <ProcessorContentPicker draft={contentDraft} selected={step.contentInputs ?? []} change={contentInputs => patch({ contentInputs })} />}
      <details className="inspector-disclosure"><summary>此步专用资料{step.privateText && ' · 已填写'}</summary><label>仅发送给此步模型<textarea value={step.privateText} onChange={e => patch({ privateText: e.target.value })} /></label></details>
    </fieldset>
    {step.outputs.length === 1 && step.outputs[0].type === 'text' && <label>处理结果怎么用？<select value={step.outputs[0].to} onChange={e => output(0, { to: e.target.value as Output['to'] })}>{dest(stage).map(k => <option key={k} value={k}>{k === 'field' ? '供其他步骤引用' : destinations[k]}</option>)}</select></label>}
    <details className="inspector-disclosure"><summary>高级输出 · {step.outputs.map(o => `${o.key} → ${destinations[o.to]}`).join('、')}</summary>
    <fieldset className="processor-outputs"><legend>输出与去向</legend>{step.outputs.map((f, i) => <div key={i} className="processor-output">
      <label>字段名<input value={f.key} onChange={e => output(i, { key: e.target.value })} /></label><label>类型<select value={f.type} onChange={e => { const type = e.target.value as Output['type']; output(i, { type, ...(type !== 'text' && { to: 'field' }) }) }}>{Object.entries(types).map(([id,label]) => <option value={id} key={id}>{label}</option>)}</select></label>
      <label>去向<select value={f.to} onChange={e => output(i, { to: e.target.value as Output['to'] })}>{dest(stage).filter(k => f.type === 'text' || k === 'field').map(k => <option value={k} key={k}>{destinations[k]}</option>)}</select></label>
      <Check label="供以后回合引用" value={f.retain} change={retain => output(i, { retain })} />
      {stage === 'after' && <Check label="公开给视觉联动等模块" value={!!f.publish} change={publish => output(i, { publish })} />}
      <button type="button" className="text-button" disabled={step.outputs.length === 1} onClick={() => patch({ outputs: step.outputs.filter((_,n) => n !== i) })}>移除字段</button>
    </div>)}<button type="button" className="text-button" onClick={() => patch({ outputs: [...step.outputs,{ key: `字段${step.outputs.length + 1}`, type: 'text', to: 'field', retain: false }] })}>＋ 添加输出字段</button></fieldset></details>
    {!check.success && <p className="error-box">{check.error.issues.map(i => i.message).join('、')}</p>}
    <details className="inspector-disclosure"><summary>试跑此步</summary><p className="hint">用手填素材代替会话和上游字段，仍会发送专用资料。不执行触发条件，不保存或投递结果。点击试跑会实际请求一次模型，可能产生费用。</p>
      {!step.model && <label>试跑模型<select value={trialModel} onChange={e => setTrialModel(e.target.value)}>{models}</select></label>}
      <label>测试素材<textarea value={sample} onChange={e => setSample(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={!check.success || !trial || testing} onClick={() => void test()}>试跑此步</Button>{testing && <button type="button" className="text-button" onClick={() => job.current && void window.chatsupiChat.cancelProcessorTrial(job.current)}>停止试跑</button>}
      {error && <p className="error-box">{error}</p>}{attempt && <div><p>{attempt.profile} · {attempt.connection}</p><p className={attempt.state === 'failed' ? 'error-box' : 'hint'}>{attempt.note}</p><pre>{attempt.rawOutput}</pre><details><summary>实际指令和素材</summary><pre>{attempt.instruction}{'\n'}{JSON.stringify(attempt.material,null,2)}</pre></details></div>}
    </details>
  </div>
}
