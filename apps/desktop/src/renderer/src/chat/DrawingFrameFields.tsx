import { useState } from 'react'
import { checkResolution, commonRatios, framePixels, hasFrame, parseDimensions, resolutionKey, resolveFrame, type DrawingFrame, type DrawingLimits, type DrawingParams, type ImagePreset, type Pixels } from '@chatsupi/core/illustration'
import { Button } from '../components/ui/button'

type Layer = '预设' | '默认' | '本次'
interface FrameProps {
  layer: Layer; preset: ImagePreset; limits: DrawingLimits; value: DrawingFrame; set: (frame: DrawingFrame) => void
}
function summary(f: DrawingFrame) { return f.size ? `${f.size.width} × ${f.size.height}` : f.tier || f.ratio }
function fallback(layer: Layer, p: ImagePreset, limits: DrawingLimits) {
  if (layer === '预设') return limits.defaultSize ? `默认 · ${limits.defaultSize.join(' × ')}` : p.service === 'comfy' ? '工作流默认' : '服务默认'
  const label = layer === '本次' ? '跟随实体' : '跟随全局预设'
  return summary(p) ? `${label} · ${summary(p)}` : label
}
export function DrawingFrameSelect({ layer, preset, limits, value, set }: FrameProps) {
  if (!limits.ratio && !limits.pixels && !limits.tiers?.length && !limits.fixed && !hasFrame(value)) return null
  const ratios = limits.flexibleSize ? commonRatios : limits.ratios ?? []
  const selected = value.size ? limits.fixed ? `${value.size.width}x${value.size.height}` : 'pixels' : value.tier || value.ratio || ''
  const pixels = limits.pixels || limits.flexibleSize
  const change = (s: string) => {
    if (!s) set({})
    else if (s === 'pixels') {
      const pair = framePixels(limits, hasFrame(value) || layer === '预设' ? value : preset) ?? limits.sizes?.[ratios[0]] ?? [1024, 1024]
      set({ size: { width: pair[0], height: pair[1] } })
    } else if (limits.fixed?.includes(s)) set({ size: parseDimensions(s) })
    else if (limits.tiers?.includes(s)) set({ tier: s })
    else set({ ratio: s })
  }
  return <label className={layer === '预设' ? 'image-preset-ratio' : undefined}>{layer}画幅<select value={selected} onChange={e => change(e.target.value)}>
    <option value="">{fallback(layer, preset, limits)}</option>
    {limits.tiers?.map(t => <option key={t} value={t}>{t} · 自动比例</option>)}
    {ratios.map(r => <option key={r} value={r}>{r}{limits.sizes?.[r] && ` · ${limits.sizes[r].join(' × ')}`}</option>)}
    {limits.fixed?.map(s => <option key={s} value={s}>{s.replace('x',' × ')}</option>)}
    {pixels && <option value="pixels">自定义宽高</option>}
    {selected && !ratios.includes(selected) && !limits.fixed?.includes(selected) && !limits.tiers?.includes(selected) && !(pixels && selected === 'pixels') && <option disabled value={selected}>不可用 · {summary(value)}</option>}
  </select></label>
}

function PixelEditor({ size, change, limits, issue }: { size: Pixels; change: (s: Pixels) => void; limits: DrawingLimits; issue: string }) {
  const { width, height } = size, { step, minSide, maxSide, minPixels, maxPixels, maxAspect } = limits.pixels ?? { step: 32, minSide: 32, maxSide: 8192, minPixels: 1024, maxPixels: 32000000 }
  const [locked, lock] = useState<number>(), [ratio, setRatio] = useState('')
  const match = /^([1-9]\d{0,4})\s*[:：]\s*([1-9]\d{0,4})$/.exec(ratio.trim())
  const requested = match ? Number(match[1]) / Number(match[2]) : 0
  const align = (v: number) => step * Math.round(v / step)
  const total = width * height
  const target = Math.max(minPixels, Math.min(maxPixels, total || 1024 ** 2))
  const suggested = { width: align(Math.sqrt(target * requested)), height: requested ? align(Math.sqrt(target / requested)) : 0 }
  const swap = () => { change({ width: height, height: width }); if (locked) lock(1 / locked) }
  return <div className="grid gap-2 min-w-0">
    <div className="settings-field-grid">
      <label>宽度（像素）<input type="number" min={minSide} max={maxSide} step={step} value={width || ''} onChange={e => {
        const w = Number(e.target.value); change({ width: w, height: locked ? align(w / locked) : height })
      }} /></label>
      <label>高度（像素）<input type="number" min={minSide} max={maxSide} step={step} value={height || ''} onChange={e => {
        const h = Number(e.target.value); change({ height: h, width: locked ? align(h * locked) : width })
      }} /></label>
    </div>
    {issue && <p role="alert" className="error-box">{issue}</p>}
    <div className="settings-inline-actions">
      <label className="check-label"><input type="checkbox" checked={!!locked} disabled={!locked && !(width > 0 && height > 0)} onChange={e => lock(e.target.checked ? width / height : undefined)} />锁定比例</label>
      <Button size="sm" type="button" variant="secondary" onClick={swap}>交换宽高</Button>
      <span className="hint">{(total / 1e6).toFixed(2)} MP</span>
    </div>
    <p className="hint">单边 {minSide}–{maxSide} 像素{step > 1 && `，按 ${step} 对齐`}{maxAspect && `，长短边比不超过 ${maxAspect}:1`}。总像素 {minPixels.toLocaleString()}–{maxPixels.toLocaleString()}。高分辨率可能增加费用或显存占用。</p>
    <details className="settings-disclosure"><summary>按比例换算</summary>
      <div className="grid gap-2 mt-2"><label>自定义比例<input value={ratio} placeholder="例如 16:9" onChange={e => setRatio(e.target.value)} /></label>
        <p className="hint">按当前总像素估算，再按步长对齐。应用后可继续修改。</p>
        <Button className="justify-self-start" type="button" size="sm" variant="secondary" disabled={!requested} onClick={() => { change(suggested); lock(undefined) }}>应用{requested ? ` ${suggested.width} × ${suggested.height}` : '建议尺寸'}</Button>
      </div>
    </details>
  </div>
}
export function DrawingFrameDetails({ layer, preset, limits, value, set, params, setParams, references = 0 }: FrameProps & {
  params?: DrawingParams; setParams: (params: DrawingParams) => void; references?: number
}) {
  const key = resolutionKey(preset), levels = limits.resolutions, selected = key && params?.[key]
  const inherited = layer !== '预设' && key ? preset.params?.[key] : undefined
  const effective = layer === '预设' || hasFrame(value) ? value : preset
  let issue = '', expected: Pixels | undefined
  try {
    resolveFrame(limits, effective)
    expected = checkResolution(limits, effective, selected ?? inherited)
  } catch (e) {
    issue = layer === '预设' && value.ratio && !limits.ratio ? '该模型不接受画幅，请清除预设画幅。' : (e as Error).message
  }
  const pixels = value.size && !limits.fixed && (limits.pixels || limits.flexibleSize)
  const editHint = references && !hasFrame(effective) ? limits.editHint : undefined
  if (!issue && !pixels && !levels?.length && !value.tier && !editHint) return null
  return <div className="grid gap-2 min-w-0">
    {pixels && value.size && <PixelEditor size={value.size} limits={limits} issue={layer === '本次' ? '' : issue} change={size => set({ size })} />}
    {key && !!levels?.length && <label>{layer}{key === 'megapixels' ? '总像素（百万）' : '分辨率'}<select value={String(selected ?? '')} onChange={e => {
      const next = { ...params }; if (e.target.value) next[key] = e.target.value; else delete next[key]; setParams(next)
    }}>
      <option value="">{inherited ? `跟随 · ${inherited}` : '服务默认'}</option>
      {selected && !levels.includes(String(selected)) && <option disabled value={String(selected)}>不可用 · {selected}</option>}
      {levels.map(t => <option key={t} value={t}>{t === '512' ? '512 px' : t}</option>)}
    </select></label>}
    {(!!levels?.length || value.tier) && <p className="hint">{expected && `预计 ${expected.width} × ${expected.height} 像素。`}分辨率可能影响费用，实际尺寸以成图为准。</p>}
    {editHint && <p className="hint">{editHint}</p>}
    {issue && !pixels && layer !== '本次' && <p role="alert" className="error-box">{issue}</p>}
  </div>
}
