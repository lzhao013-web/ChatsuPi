import { useState } from 'react'
import { drawingFields, parameterSchema, resolutionKey, resolveParams, type DrawingField, type DrawingParams, type ImagePreset } from '@chatsupi/core/illustration'
import { Button } from '../components/ui/button'

const labels: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', transparent: '透明', opaque: '不透明', 'image,text': '图片和文字', image: '仅图片' }
function display(value: string | boolean | number | undefined) {
  if (value === undefined) return ''
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return Object.hasOwn(labels, value) ? labels[value] : String(value)
}
function OptionInput({ field: f, value, fallback, change }: {
  field: DrawingField; value?: DrawingParams[string]; fallback: string; change: (value?: DrawingParams[string]) => void
}) {
  const invalid = value !== undefined && !parameterSchema(f).safeParse(value).success
  if (f.kind === 'select' || f.kind === 'toggle') {
    const choices = f.kind === 'toggle' ? [true, false] : f.choices ?? []
    return <label>{f.label}<select value={value === undefined ? '' : String(value)} aria-invalid={invalid}
      onChange={e => change(choices.find(v => String(v) === e.target.value))}>
      <option value="">{fallback}</option>
      {invalid && <option value={String(value)} disabled>不可用 · {String(value)}</option>}
      {choices.map(v => <option key={String(v)} value={String(v)}>{display(v)}</option>)}
    </select></label>
  }
  if (f.kind === 'text') return <label>{f.label}<input value={String(value ?? '')} placeholder={fallback} onChange={e => change(e.target.value)} /></label>
  const step = f.step ?? (f.kind === 'integer' ? 1 : 'any')
  return <div className="grid gap-1 min-w-0">
    <label>{f.label}<input type="number" min={f.min} max={f.max} step={step} value={String(value ?? '')} placeholder={fallback} aria-invalid={invalid}
      onChange={e => change(e.target.value === '' ? undefined : Number(e.target.value))} /></label>
    {f.kind === 'slider' && <input className="w-full" type="range" aria-label={`${f.label}滑块`} min={f.min} max={f.max} step={step}
      value={Number(value ?? f.initial ?? f.min)} onChange={e => change(Number(e.target.value))} />}
    {invalid && <span className="error-box">请检查{f.kind === 'integer' ? '整数' : '数值'}范围{f.min !== undefined && `，最小 ${f.min}`}{f.max !== undefined && `，最大 ${f.max}`}{f.step && `，步长 ${f.step}`}。</span>}
  </div>
}

type Comfy = Extract<ImagePreset, { service: 'comfy' }>
function Variants({ preset, save }: { preset: Comfy; save: (p: ImagePreset) => void }) {
  const [name, setName] = useState('')
  const variants = preset.variants ?? []
  return <details className="settings-disclosure"><summary>参数方案 · {variants.length}</summary>
    <div className="grid gap-2 mt-2">
      <p className="hint">保存此工作流的默认参数组合。套用时替换当前参数，不修改节点和绑定。</p>
      {variants.map((v, i) => <div key={v.name} className="settings-inline-actions">
        <Button variant="secondary" size="sm" type="button" onClick={() => save({ ...preset, params: v.params })}>套用「{v.name}」</Button>
        <Button variant="danger-quiet" size="sm" type="button" aria-label={`移除方案 ${v.name}`} onClick={() => save({ ...preset, variants: variants.filter((_, j) => i !== j) })}>移除</Button>
      </div>)}
      <label>方案名称<input value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>
      <Button className="justify-self-start" type="button" variant="secondary" disabled={!name.trim() || variants.some(v => v.name === name.trim()) || variants.length >= 40}
        onClick={() => { save({ ...preset, variants: [...variants, { name: name.trim(), params: preset.params ?? {} }] }); setName('') }}>保存当前参数为方案</Button>
    </div>
  </details>
}

export function DrawingOptions({ preset, values = {}, set, save, manual = false, references }: {
  preset: ImagePreset; values?: DrawingParams; set: (values: DrawingParams) => void; save?: (p: ImagePreset) => void; manual?: boolean; references?: number
}) {
  let fields: DrawingField[] = [], error = ''
  try {
    fields = drawingFields(preset, references).filter(f => !manual || f.manual !== false)
    resolveParams(preset, values, manual ? 'manual' : 'preset', references)
  } catch (e) { error = (e as Error).message }
  const variants = preset.service === 'comfy' ? preset.variants : undefined
  const options = fields.filter(f => f.key !== resolutionKey(preset))
  const count = options.filter(f => values[f.key] !== undefined).length
  if (!options.length && !error && !(save && (variants?.length || fields.length))) return null
  const tool = preset.toolParams ?? []
  const reset = (k: string) => { const next = { ...values }; delete next[k]; set(next) }
  const title = save ? '默认绘图参数' : manual ? '本次绘图参数' : '绘图参数覆盖'
  return <div className="grid gap-2 min-w-0">
    {error && <div className="error-box" role="alert">{error}
      {Object.keys(values).length > 0 && <Button type="button" size="sm" variant="quiet" onClick={() => set({})}>清除参数</Button>}
      {save && tool.length > 0 && <Button type="button" size="sm" variant="quiet" onClick={() => save({ ...preset, toolParams: [] })}>关闭角色调参</Button>}
    </div>}
    {!fields.length && save && preset.service === 'comfy' && !!variants?.length && <Variants preset={preset} save={save} />}
    {(options.length > 0 || !!save && fields.length > 0) && <details className="settings-disclosure"><summary>{title}{count > 0 && ` · 已设置 ${count} 项`}</summary>
      <div className="grid gap-3 mt-3 min-w-0">
        {!save && !!variants?.length && <div className="settings-inline-actions">
          <span className="hint">用方案替换当前覆盖</span>
          {variants.map(v => {
            const locked = Object.keys(v.params).some(k => !fields.some(f => f.key === k))
            return <Button key={v.name} size="sm" type="button" variant="secondary" disabled={locked} onClick={() => set(v.params)}>{v.name}{locked && '（含未开放参数）'}</Button>
          })}
        </div>}
        <div className="settings-field-grid">
          {options.map(f => {
            const initial = (save ? undefined : preset.params?.[f.key]) ?? f.initial
            const fallback = initial !== undefined ? `跟随 · ${display(initial)}` : f.key === 'seed' ? '随机' : '服务默认'
            return <div className="grid gap-1 min-w-0 content-start" key={f.key}>
              <OptionInput field={{ ...f, initial }} value={values[f.key]} fallback={fallback} change={v => v === undefined ? reset(f.key) : set({ ...values, [f.key]: v })} />
              {values[f.key] !== undefined && <Button type="button" size="sm" className="justify-self-start" variant="quiet" aria-label={`重置${f.label}`} onClick={() => reset(f.key)}>恢复默认</Button>}
            </div>
          })}
        </div>
        {save && preset.service === 'comfy' && <Variants preset={preset} save={save} />}
        {save && fields.some(f => f.kind !== 'text') && <details className="settings-disclosure"><summary>允许角色调整 · {tool.length} 项</summary>
          <p className="hint">仅勾选的参数会提供给绘图工具。分辨率、画质等可能影响费用。</p>
          <div className="settings-field-grid">{fields.filter(f => f.kind !== 'text').map(f => <label key={f.key} className="check-label">
            <input type="checkbox" checked={tool.includes(f.key)} onChange={e => save({ ...preset, toolParams: e.target.checked ? [...tool, f.key] : tool.filter(k => k !== f.key) })} />{f.label}
          </label>)}</div>
        </details>}
      </div>
    </details>}
  </div>
}
