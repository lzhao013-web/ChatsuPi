import { useState } from 'react'
import { regexRuleSchema, type RegexResult, type RegexRule } from '@chatsupi/core/regex-contracts'
import { Button } from '../components/ui/button'
import { copyRuleName, RuleList } from './RuleList'
import './regex.css'

const targets = { display: '仅显示', context: '仅下次发送', both: '显示和下次发送' }

function issueFor(rule: RegexRule) {
  const parsed = regexRuleSchema.safeParse(rule)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue.path[0] === 'name') return '请填写规则名称'
    return issue.code === 'custom' ? issue.message : '深度应为非负整数'
  }
  try { new RegExp(rule.pattern, rule.flags) } catch { return '表达式或标志无效' }
}

function brief(value: string) {
  return value.length > 60 ? value.slice(0, 60) + '…' : value
}

function describe(rule: RegexRule) {
  const { minDepth: min, maxDepth: max, target, pattern, flags, replacement } = rule
  const depth = min === null ? max === null ? '不限深度' : `深度 ≤ ${max}` : max === null ? `深度 ≥ ${min}` : `深度 ${min}–${max}`
  return {
    target, summary: `${targets[target]} · ${depth}${flags ? ` · ${flags}` : ''}`,
    detail: `${brief(pattern) || '空表达式'} → ${brief(replacement) || '删除'}`,
    keywords: [pattern, replacement], issue: issueFor(rule),
  }
}

export function RegexRulesField({ label, rules, change }: { label: string; rules: RegexRule[]; change: (rules: RegexRule[]) => void }) {
  return <div className="module-list-field mt-3">
    <p className="hint">规则从上到下依次处理。新增和复制的规则默认停用，检查后再启用。</p>
    <RegexTest rules={rules} />
    <RuleList<RegexRule> label={label} items={rules} change={change} limit={100} describe={describe} targets={targets} placeholder="搜索名称、表达式或替换文本…"
      create={source => source ? { ...source, id: crypto.randomUUID(), name: copyRuleName(rules, source.name, 120), enabled: false } : {
        id: crypto.randomUUID(), name: `规则 ${rules.length + 1}`, enabled: false, pattern: '', flags: 'g', replacement: '', target: 'display', minDepth: null, maxDepth: null,
      }}
      editor={(rule, index) => {
        const patch = (value: Partial<RegexRule>) => change(rules.map((r, i) => i === index ? { ...r, ...value } : r))
        return <>
          <label>规则名称<input maxLength={120} value={rule.name} onChange={e => patch({ name: e.target.value })} /></label>
          <label>表达式<textarea maxLength={4096} value={rule.pattern} onChange={e => patch({ pattern: e.target.value })} /></label>
          <p className="hint">表达式与标志分开填写，例如表达式 <code>&lt;summary&gt;[\s\S]*?&lt;/summary&gt;</code>，标志 <code>gi</code>。</p>
          <label>替换文本<textarea maxLength={65536} value={rule.replacement} onChange={e => patch({ replacement: e.target.value })} /></label>
          <div className="regex-options">
            <label>标志<input maxLength={16} value={rule.flags} onChange={e => patch({ flags: e.target.value })} /></label>
            <label>作用范围<select value={rule.target} onChange={e => patch({ target: e.target.value as RegexRule['target'] })}>
              {Object.entries(targets).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select></label>
            <label>最小深度<input type="number" min={0} step={1} value={rule.minDepth ?? ''} placeholder="不限制" onChange={e => patch({ minDepth: e.target.value === '' ? null : e.target.valueAsNumber })} /></label>
            <label>最大深度<input type="number" min={0} step={1} value={rule.maxDepth ?? ''} placeholder="不限制" onChange={e => patch({ maxDepth: e.target.value === '' ? null : e.target.valueAsNumber })} /></label>
          </div>
        </>
      }} />
  </div>
}

function RegexTest({ rules }: { rules: RegexRule[] }) {
  const [text, setText] = useState(''), [depth, setDepth] = useState(0), [scope, setScope] = useState<'display' | 'context'>('display')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [preview, setPreview] = useState<{ rules: RegexRule[]; text: string; depth: number; scope: string; result: RegexResult } | null>(null)
  const current = preview && preview.rules === rules && preview.text === text && preview.depth === depth && preview.scope === scope
  const test = async () => {
    setBusy(true); setError(''); setPreview(null)
    try {
      const result = await window.chatsupiChat.processRegex({ rules: rules.map((rule) => ({ ...rule, origin: '测试' })), items: [{ id: 'test', text, depth }], scope, trace: true })
      setPreview({ rules, text, depth, scope, result: result[0] })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '正则测试失败') }
    finally { setBusy(false) }
  }
  return <details className="settings-disclosure settings-fold"><summary>测试规则 · 处理前后预览</summary>
    <p className="hint">测试按原顺序执行所有符合用途和深度的已启用规则，不受列表筛选影响。</p>
    <label>测试原文<textarea maxLength={262144} value={text} onChange={event => setText(event.target.value)} /></label>
    <label>测试深度<input type="number" min={0} step={1} value={depth} onChange={event => setDepth(event.target.valueAsNumber)} /></label>
    <label>测试用途<select className="settings-choice" value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="display">显示</option><option value="context">下次发送</option></select></label>
    <Button variant="secondary" disabled={busy} onClick={() => void test()}>{busy ? '测试中…' : '测试规则'}</Button>
    {error && <p role="alert" className="error-box">{error}</p>}
    {preview && !current && <p className="hint">配置或测试文本已改变，请重新测试。</p>}
    {current && <>
      {preview.result.error && <p role="alert" className="error-box">{preview.result.error}</p>}
      <label>处理后文本<textarea readOnly value={preview.result.text} /></label>
      {preview.result.steps.map((step, index) => <details key={index}><summary>{step.name} · 匹配 {step.matches} 次</summary><pre className="regex-original">{step.before}</pre><pre className="regex-original">{step.after}</pre></details>)}
    </>}
  </details>
}
