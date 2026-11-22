import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { RegexResult, RegexRule } from '@chatsupi/core/regex-contracts'
import { Button } from '../components/ui/button'
import './regex.css'

export function RegexRulesField({ label, rules, change }: { label: string; rules: RegexRule[]; change: (rules: RegexRule[]) => void }) {
  const [text, setText] = useState(''), [depth, setDepth] = useState(0), [scope, setScope] = useState<'display' | 'context'>('display')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [preview, setPreview] = useState<{ key: string; result: RegexResult } | null>(null)
  const key = JSON.stringify([rules, text, depth, scope])
  const patch = (index: number, value: Partial<RegexRule>) => change(rules.map((rule, at) => at === index ? { ...rule, ...value } : rule))
  const move = (index: number, offset: number) => {
    const next = [...rules]; [next[index], next[index + offset]] = [next[index + offset], next[index]]; change(next)
  }
  const test = async () => {
    setBusy(true); setError('')
    try {
      const result = await window.chatsupiChat.processRegex({ rules: rules.map((rule) => ({ ...rule, origin: '测试' })), items: [{ id: 'test', text, depth }], scope, trace: true })
      setPreview({ key, result: result[0] })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '正则测试失败') }
    finally { setBusy(false) }
  }
  return <section className="module-list-field mt-3" aria-label={label}>
    <div className="module-list-field-head"><span className="module-list-field-label">{label}</span>
      <Button type="button" variant="secondary" disabled={rules.length >= 100} onClick={() => change([...rules, {
        id: crypto.randomUUID(), name: `规则 ${rules.length + 1}`, enabled: false, pattern: '', flags: 'g', replacement: '', target: 'display', minDepth: null, maxDepth: null,
      }])}><Plus size={13} />添加规则</Button>
    </div>
    <p className="hint">规则顺序决定处理顺序，新规则默认停用。表达式与标志分开填写，例如表达式 <code>&lt;summary&gt;[\s\S]*?&lt;/summary&gt;</code>，标志 <code>gi</code>。</p>
    <div className="module-list-items">{rules.map((rule, index) => <section className="module-list-item" aria-label={`规则 #${index + 1}`} key={rule.id}>
      <div className="module-list-item-head"><strong>规则 #{index + 1}</strong><div className="module-list-item-actions">
        <button type="button" className="icon-button" aria-label={`上移规则 #${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
        <button type="button" className="icon-button" aria-label={`下移规则 #${index + 1}`} disabled={index === rules.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
        <button type="button" className="icon-button danger-button" aria-label={`删除规则 #${index + 1}`} onClick={() => change(rules.filter((_, at) => at !== index))}><Trash2 size={14} /></button>
      </div></div>
      <label>规则名称<input maxLength={120} value={rule.name} onChange={(event) => patch(index, { name: event.target.value })} /></label>
      <label>表达式<textarea maxLength={4096} value={rule.pattern} onChange={(event) => patch(index, { pattern: event.target.value })} /></label>
      <label>标志<input maxLength={16} value={rule.flags} onChange={(event) => patch(index, { flags: event.target.value })} /></label>
      <label>替换文本<textarea maxLength={65536} value={rule.replacement} onChange={(event) => patch(index, { replacement: event.target.value })} /></label>
      <label>作用范围<select value={rule.target} onChange={(event) => patch(index, { target: event.target.value as RegexRule['target'] })}>
        <option value="display">仅显示</option><option value="context">仅下次发送</option><option value="both">显示和下次发送</option>
      </select></label>
      <label>最小深度<input type="number" min={0} step={1} value={rule.minDepth ?? ''} placeholder="不限制" onChange={(event) => patch(index, { minDepth: event.target.value === '' ? null : event.target.valueAsNumber })} /></label>
      <label>最大深度<input type="number" min={0} step={1} value={rule.maxDepth ?? ''} placeholder="不限制" onChange={(event) => patch(index, { maxDepth: event.target.value === '' ? null : event.target.valueAsNumber })} /></label>
      <label className="check-label"><input type="checkbox" checked={rule.enabled} onChange={(event) => patch(index, { enabled: event.target.checked })} />启用规则</label>
    </section>)}</div>
    <details className="inspector-disclosure mt-3"><summary>测试规则 · 处理前后预览</summary>
      <label>测试原文<textarea maxLength={262144} value={text} onChange={(event) => setText(event.target.value)} /></label>
      <label>测试深度<input type="number" min={0} step={1} value={depth} onChange={(event) => setDepth(event.target.valueAsNumber)} /></label>
      <label>测试用途<select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}><option value="display">显示</option><option value="context">下次发送</option></select></label>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void test()}>{busy ? '测试中…' : '测试规则'}</Button>
      {error && <p role="alert" className="error-box">{error}</p>}
      {preview && preview.key !== key && <p className="hint">配置或测试文本已改变，请重新测试。</p>}
      {preview?.key === key && <>
        {preview.result.error && <p role="alert" className="error-box">{preview.result.error}</p>}
        <label>处理后文本<textarea readOnly value={preview.result.text} /></label>
        {preview.result.steps.map((step, index) => <details key={index}><summary>{step.name} · 匹配 {step.matches} 次</summary><pre className="regex-original">{step.before}</pre><pre className="regex-original">{step.after}</pre></details>)}
      </>}
    </details>
  </section>
}
