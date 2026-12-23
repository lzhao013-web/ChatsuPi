import { useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import type { FieldRef, ProcessingStage, ProcessingStep } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { ProcessorContentPicker } from './EntityContentPicker'
import { refId, selectedInputs, type ProcessorPeer } from './processing-preview'

export function ProcessorInputs({ step, stage, refs, peers, contentDraft, patch }: {
  step: ProcessingStep; stage: ProcessingStage; peers: ProcessorPeer[]; contentDraft?: ContentDraft
  refs: { ref: FieldRef; label: string }[]; patch: (p: Partial<ProcessingStep>) => void
}) {
  const [open, setOpen] = useState(false)
  const privateText = useRef<HTMLTextAreaElement>(null)
  const editPrivate = () => {
    setOpen(true)
    requestAnimationFrame(() => privateText.current?.focus())
  }
  const selected = selectedInputs(step, peers)
  const available = peers.filter(p => p.material)
  const toggle = (key: 'user' | 'raw' | 'draft', label: string) => <button type="button" className="ui-chip" aria-pressed={step[key]} onClick={() => patch({ [key]: !step[key] })}>{label}</button>
  return <div className="processor-inputs" role="group" aria-label="参考内容">
    <div className="processor-chips">
      <span>参考内容</span>
      {selected.map(({ label, remove }, i) => <button type="button" className="ui-chip" key={i}
        aria-label={remove ? `移除参考：${label}` : '编辑专用资料'} onClick={() => remove ? patch(remove()) : editPrivate()}>
        {label}{remove && <X size={12} aria-hidden="true" />}
      </button>)}
      <Button size="sm" type="button" variant="quiet" data-section="inputs" aria-expanded={open} onClick={() => setOpen(!open)}>
        {!open && <Plus size={14} />}{open ? '收起选择器' : '选择内容'}
      </Button>
    </div>
    {open && <div className="processor-picker">
      <div className="processor-chips">{toggle('user', '用户原话')}{stage === 'after' && <>{toggle('raw', '模型原答')}{toggle('draft', '当前稿')}</>}</div>
      {stage === 'after' && <p className="hint">模型原答不含修订。要接着上一步改写，请选当前稿。</p>}
      <label className="flow-inline">最近有效历史条数（不含本次输入）<input type="number" min="0" step="1" value={step.history} onChange={e => patch({ history: Number(e.target.value) })} /></label>
      {[false, true].map(previous => {
        const options = refs.filter(r => r.ref.previous === previous)
        return !!options.length && <div key={String(previous)}><p className="hint">{previous ? '以前回合的结果' : '前面步骤的结果'}</p>
          <div className="processor-chips">{options.map(({ ref, label }) => {
            const id = refId(ref), on = step.fields.some(f => refId(f) === id)
            return <button type="button" className="ui-chip" key={id} aria-pressed={on} onClick={() => patch({ fields: on ? step.fields.filter(f => refId(f) !== id) : [...step.fields, ref] })}>{label}</button>
          })}</div>
        </div>
      })}
      {!!available.length && <details className="inspector-disclosure"><summary>模块资料 · {step.modules.length} 项</summary>
        <div className="processor-chips">{available.map(p => {
          const on = step.modules.some(r => r.$instance === p.id)
          return <button type="button" className="ui-chip" key={p.id} aria-pressed={on} onClick={() => patch({ modules: on ? step.modules.filter(r => r.$instance !== p.id) : [...step.modules, { $instance: p.id }] })}>{p.name}</button>
        })}</div>
      </details>}
      {contentDraft && <ProcessorContentPicker draft={contentDraft} selected={step.contentInputs ?? []} change={contentInputs => patch({ contentInputs })} />}
      <label>专用资料（仅发送给此步模型）<textarea ref={privateText} value={step.privateText} onChange={e => patch({ privateText: e.target.value })} /></label>
    </div>}
  </div>
}
