import { useEffect, useMemo, useRef, useState } from 'react'
import { comfyBinding, comfyInputs, inputKey, inspectWorkflow, suggestComfyBindings, type ComfyBinding, type ComfyControl, type DrawingField, type ComfyHint, type ComfyInput, type ComfyReport, type DrawingParams, type ImagePreset } from '@chatsupi/core/illustration'
import { Button } from '../../components/ui/button'
import { FileInputButton } from '../../components/ui/file-input-button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { SettingsSection, SettingSwitch } from '../../components/ui/settings'
import { ComfyWorkflowModels } from './ComfyWorkflowModels'

type Preset = Extract<ImagePreset, { service: 'comfy' }>
const roles = { prompt: '正向提示词', negative: '负面提示词', seed: '随机种子', width: '图片宽度', height: '图片高度',
  ref1: '参考图 1', ref2: '参考图 2', ref3: '参考图 3', ref4: '参考图 4', ref5: '参考图 5', ref6: '参考图 6', ref7: '参考图 7', ref8: '参考图 8' }
const kinds = { integer: '整数', number: '数值', slider: '滑动条', toggle: '开关', select: '下拉选择', text: '文本' }
const title = (input: ComfyInput) => `${input.nodeId} · ${input.nodeClass} · ${input.field}`
const same = (a: Pick<ComfyInput, 'nodeId' | 'field'>, b: Pick<ComfyInput, 'nodeId' | 'field'>) => a.nodeId === b.nodeId && a.field === b.field
function controlFor(input: ComfyInput, hint?: ComfyHint): ComfyControl {
  const { nodeId, field, value } = input
  const kind = typeof value === 'boolean' ? 'toggle' : typeof value === 'string' ? hint?.choices ? 'select' : 'text'
    : hint?.integer ?? (Number.isInteger(value) && /steps|seed|width|height/.test(field)) ? 'integer' : 'number'
  return { nodeId, field, key: `n${nodeId}_${field}`.replace(/[^\w]/g, '_').slice(0, 64), label: `${nodeId} · ${field}`.slice(0, 80), kind,
    min: hint?.min, max: hint?.max, step: hint?.step ?? (kind === 'integer' ? 1 : undefined), choices: hint?.choices }
}
export function ControlEditor<T extends DrawingField>({ control: c, change, remove, node }: { control: T; change: (next: T) => void; remove: () => void; node?: string }) {
  const numeric = c.kind === 'integer' || c.kind === 'number' || c.kind === 'slider'
  return <details className="settings-disclosure"><summary>{c.label || c.key} · {kinds[c.kind]}</summary>
    <div className="grid gap-3 mt-2">
      <p className="hint break-all">{node && `节点 ${node} · `}参数标识 {c.key}</p>
      <div className="settings-field-grid">
        <label>显示名称<input value={c.label} maxLength={80} onChange={e => change({ ...c, label: e.target.value })} /></label>
        {(!node || c.kind !== 'toggle') && <label>控件类型<select value={c.kind} onChange={e => change({ ...c, kind: e.target.value as ComfyControl['kind'], ...(!node && { choices: undefined, min: undefined, max: undefined, step: undefined }) })}>
          {Object.entries(kinds).filter(([k]) => !node || (numeric ? ['integer', 'number', 'slider'].includes(k) : ['text', 'select'].includes(k))).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
        </select></label>}
        {numeric && (['min', 'max', 'step'] as const).map((key, i) => <label key={key}>{['最小值', '最大值', '步长'][i]}
          <input type="number" step="any" value={c[key] ?? ''} onChange={e => change({ ...c, [key]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>)}
      </div>
      {c.kind === 'select' && <label>下拉选项（每行一项）<textarea rows={4} value={c.choices?.join('\n') ?? ''} onChange={e => change({ ...c, choices: e.target.value.split('\n') })} /></label>}
      <SettingSwitch label="允许本次绘图调整" description="关闭后只使用默认值。角色权限在默认绘图参数里单独设置。" checked={c.manual !== false} change={manual => change({ ...c, manual })} />
      <Button type="button" className="justify-self-start" variant="danger-quiet" size="sm" onClick={remove}>移除控件</Button>
    </div>
  </details>
}

export function ComfyEditor({ preset: p, save }: { preset: Preset; save: (p: Preset) => void }) {
  const { ask, confirmDialog } = useConfirm()
  const [error, setError] = useState(''), [selected, setSelected] = useState('')
  const [showJson, setShowJson] = useState(!p.workflow)
  const [report, setReport] = useState<ComfyReport>(), [checking, setChecking] = useState(false)
  const active = useRef<string | null>(null)
  function cancel() {
    if (active.current) void window.chatsupiMediaModels.cancel(active.current)
    active.current = null
  }
  useEffect(() => { setReport(undefined); setChecking(false); setError(''); return cancel }, [p.workflow, p.port])
  const graph = useMemo(() => {
    if (!p.workflow.trim()) return null
    try { return { ...comfyInputs(p.workflow), suggestions: suggestComfyBindings(p.workflow) } }
    catch (e) { return (e as Error).message }
  }, [p.workflow])
  const bindings = p.bindings ?? [], controls = p.controls ?? []
  const parsed = graph && typeof graph !== 'string' ? graph : null
  const available = parsed?.inputs.filter(i => !i.placeholder && ![...bindings, ...controls].some(b => same(b, i))) ?? []
  const suggestion = parsed?.suggestions.bindings.filter(b => available.some(i => same(i, b)) && !bindings.some(a => a.role === b.role)) ?? []
  const candidate = available.find(i => inputKey(i) === selected)
  let problem = '', preview = ''
  if (parsed) try {
    const { wf } = inspectWorkflow(p.workflow, p.outputNode, p.bindings)
    for (const c of controls) if (wf[c.nodeId] && p.params?.[c.key] !== undefined) wf[c.nodeId].inputs[c.field] = p.params[c.key]
    preview = JSON.stringify(wf, null, 2)
  } catch (e) { problem = (e as Error).message }
  function editJson(workflow: string) {
    let outputNode = p.outputNode
    if (!outputNode && workflow.trim()) {
      try { outputNode = suggestComfyBindings(workflow).outputNode }
      catch { /* 编辑中的 JSON 可能不完整，解析错误在输入框下方显示。 */ }
    }
    save({ ...p, workflow, outputNode })
  }
  async function importWorkflow(file: File) {
    try {
      if (file.size > 4_000_000) throw new Error('工作流文件过大。')
      const workflow = await file.text()
      if (workflow.length > 1_000_000) throw new Error('工作流不能超过 100 万个字符。')
      const { outputNode } = suggestComfyBindings(workflow)
      if (p.workflow && !await ask({ title: '替换工作流？', description: '当前工作流的绑定、控件、默认参数和参数方案都会移除。', confirmLabel: '替换工作流', destructiveIcon: true })) return
      save({ ...p, workflow, outputNode, bindings: [], controls: [], params: {}, variants: [], toolParams: [] })
      setSelected(''); setError(''); setShowJson(false)
    } catch (e) { setError((e as Error).message) }
  }
  async function check() {
    const id = crypto.randomUUID(); active.current = id
    setChecking(true); setError(''); setReport(undefined)
    try {
      const data = await window.drawing.inspectComfy(id, p.port, p.workflow)
      if (active.current === id) setReport(data)
    } catch (e) { if (active.current === id) setError(`无法检查本机工作流：${(e as Error).message}`) }
    finally { if (active.current === id) { active.current = null; setChecking(false) } }
  }
  async function removeControl(c: ComfyControl) {
    const variants = p.variants ?? []
    if ((p.params?.[c.key] !== undefined || variants.some(v => v.params[c.key] !== undefined)) && !await ask({ title: '移除控件？', description: '预设和所有方案中的对应参数值都会清除。', confirmLabel: '移除控件', destructiveIcon: true })) return
    const without = (values: DrawingParams = {}) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== c.key))
    save({ ...p, controls: controls.filter(v => v !== c), params: without(p.params), toolParams: p.toolParams?.filter(k => k !== c.key), variants: variants.map(v => ({ ...v, params: without(v.params) })) })
  }
  function bind(role: ComfyBinding['role'], key: string) {
    const input = available.find(i => inputKey(i) === key)
    const next = bindings.filter(b => role !== b.role)
    if (input) next.push({ nodeId: input.nodeId, field: input.field, role })
    save({ ...p, bindings: next })
  }
  return <SettingsSection title="本机工作流" action={<FileInputButton label="导入 API 工作流" accept=".json,application/json" onFile={file => void importWorkflow(file)} />}>
    <div className="settings-field-grid">
      <label>本机端口<input type="number" min="1" max="65535" value={p.port || ''} onChange={e => save({ ...p, port: Number(e.target.value) })} /></label>
      {parsed && <label>输出节点<select value={p.outputNode} onChange={e => save({ ...p, outputNode: e.target.value })}>
        <option value="">选择 SaveImage 节点</option>{parsed.outputs.map(id => <option key={id} value={id}>{id} · SaveImage</option>)}
      </select></label>}
    </div>
    <details className="settings-disclosure" open={showJson} onToggle={e => setShowJson(e.currentTarget.open)}><summary>工作流 JSON</summary>
      <label>API 格式工作流<textarea rows={7} maxLength={1_000_000} value={p.workflow} onChange={e => editJson(e.target.value)} /></label>
      <p className="hint">从 ComfyUI 导出 API 格式。可直接粘贴带 %prompt% 等占位符的旧工作流。</p>
    </details>
    <p className="hint">只导入可信工作流。生成时会执行其中的节点，分享预设时会包含工作流和参数，请勿填写凭据。</p>
    {typeof graph === 'string' && graph && <p role="alert" className="error-box">{graph}</p>}
    {parsed && <>
      <div className="settings-inline-actions">
        <Button type="button" variant="secondary" onClick={() => { if (checking) { cancel(); setChecking(false) } else void check() }}>{checking ? '取消检查' : '检查本机节点和模型'}</Button>
        <span className="hint">仅查询本机，不运行工作流。</span>
      </div>
      {report && (report.issues.length ? <div role="alert" className="warning-box break-all">{report.issues.map((s, i) => <p key={i}>{s}</p>)}</div> : <p className="hint" role="status">已连接，未发现缺失的节点或选项。添加控件时将使用本机输入定义。</p>)}
      {suggestion.length > 0 && <div className="grid gap-2">
        <p className="hint break-all">建议绑定：{suggestion.map(b => `${roles[b.role]} → ${b.nodeId}.${b.field}`).join('、')}</p>
        <Button type="button" className="justify-self-start" variant="tinted" onClick={() => save({ ...p, bindings: [...bindings, ...suggestion] })}>应用建议绑定</Button>
      </div>}
      {problem && <p role="alert" className="warning-box">{problem === '工作流缺少 %prompt% 输入' ? '请绑定正向提示词，或在工作流中填写 %prompt%。' : problem}</p>}
      <details className="settings-disclosure"><summary>输入绑定 · {bindings.length} 项</summary>
        <p className="hint">只替换选定输入，不改连线。宽高须成对绑定，未指定时保留原尺寸。绑定参考图后，每次须按编号选足。要保留节点原值，请取消绑定。</p>
        <div className="settings-field-grid mt-2">{comfyBinding.shape.role.options.map(role => {
          const current = bindings.find(b => role === b.role)
          const type = ['width', 'height', 'seed'].includes(role) ? 'number' : 'string'
          const choices = available.filter(i => typeof i.value === type)
          if (!current && (!choices.length || role.startsWith('ref') && role !== 'ref1' && !bindings.some(b => b.role === `ref${Number(role.slice(3))-1}`))) return null
          return <label key={role}>{roles[role]}<select className="max-w-full" value={current ? inputKey(current) : ''} onChange={e => bind(role, e.target.value)}>
            <option value="">不绑定</option>
            {current && <option value={inputKey(current)}>{current.nodeId} · {current.field}</option>}
            {choices.map(i => <option key={inputKey(i)} value={inputKey(i)}>{title(i)}</option>)}
          </select></label>
        })}</div>
      </details>
      <ComfyWorkflowModels port={p.port} workflow={p.workflow} change={workflow => save({ ...p, workflow })} />
      <details className="settings-disclosure"><summary>自定义控件 · {controls.length} 项</summary>
        <div className="grid gap-3 mt-2">
          <p className="hint">选择未接线的输入，例如采样步数或 LoRA 权重。只向角色开放你信任的输入。</p>
          {controls.map(c => <ControlEditor key={c.key} node={`${c.nodeId} · ${c.field}`} control={c} change={next => save({ ...p, controls: controls.map(v => v === c ? next : v) })} remove={() => void removeControl(c)} />)}
          <label>节点输入<select className="max-w-full" value={selected} onChange={e => setSelected(e.target.value)}><option value="">选择输入</option>
            {available.map(i => <option key={inputKey(i)} value={inputKey(i)}>{title(i)}</option>)}
          </select></label>
          {candidate && <p className="hint break-all">当前值：{String(candidate.value).slice(0, 200)}</p>}
          <Button type="button" className="justify-self-start" variant="secondary" disabled={!candidate || controls.length >= 48} onClick={() => {
            if (!candidate) return
            const control = controlFor(candidate, report?.hints[selected])
            if (controls.some(c => c.key === control.key)) control.key = `param_${crypto.randomUUID().replaceAll('-', '')}`
            save({ ...p, controls: [...controls, control] }); setSelected('')
          }}>添加控件</Button>
        </div>
      </details>
      {preview && <details className="settings-disclosure"><summary>预览绑定后的工作流</summary><label>参数模板<textarea rows={8} readOnly value={preview} /></label></details>}
    </>}
    {error && <p role="alert" className="error-box break-all">{error}</p>}
    {confirmDialog}
  </SettingsSection>
}
