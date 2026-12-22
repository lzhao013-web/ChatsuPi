import { useState } from 'react'
import { customControl, drawingLimits, protocolSizes, routerCatalog, sizeTemplates, type CapabilityOverrides, type ImagePreset } from '@chatsupi/core/illustration'
import { Button } from '../../components/ui/button'
import { SettingSwitch } from '../../components/ui/settings'
import { ControlEditor } from './ComfyEditor'

type Provider = Exclude<ImagePreset, { service: 'comfy' }>
const bounds = { minSide: '最短边', maxSide: '最长边', step: '像素步长', maxAspect: '最大长短边比', minPixels: '最少总像素', maxPixels: '最多总像素' } as const
export function DrawingCapabilities({ preset: p, save }: { preset: Provider; save: (p: ImagePreset) => void }) {
  const [key, setKey] = useState('')
  const c = p.capabilities ?? {}, catalog = routerCatalog(p), protocol = protocolSizes(p)
  const source = p.capabilities ? '自定义' : catalog ? '来自服务' : p.service === 'compatible' ? '协议默认' : '内置'
  let base: ReturnType<typeof drawingLimits> | undefined
  try { base = drawingLimits({ ...p, capabilities: undefined }) } catch { return null }
  const patch = (values: CapabilityOverrides) => save({ ...p, capabilities: { ...c, ...values } })
  const useTemplate = (values: CapabilityOverrides) => save({ ...p, capabilities: { maxRefs: c.maxRefs, negative: c.negative, followInput: c.followInput, ...values } })
  const canPixels = protocol.pixels && !!(base?.ratio || base?.pixels), canRatio = protocol.ratios
  const modes = [['none', '由服务决定', !base?.defaultSize], ['fixed','固定尺寸列表',canPixels], ['pixels','自定义宽高',canPixels], ['ratios','指定比例',canRatio]] as const
  const controls = p.service === 'compatible' ? p.controls ?? [] : []
  const canAdd = !!key && !controls.some(v => v.key === key) && customControl.shape.key.safeParse(key).success
  return <details className="settings-disclosure"><summary>模型能力设置 · {source}</summary>
    <div className="grid gap-3 mt-3 min-w-0">
      <p className="hint">仅在接口与默认选项不一致时调整。规则只用于这份预设，不会替你选择分辨率或开通角色权限。</p>
      <div className="settings-field-grid">
        <label>套用尺寸模板<select value="" onChange={e => { if (e.target.value) useTemplate(sizeTemplates[e.target.value].values) }}>
          <option value="">选择模板</option>
          {Object.entries(sizeTemplates).filter(([k, t]) => (k !== 'gemini' || p.service !== 'replicate') && (k !== 'openai' || p.service === 'compatible' || p.service === 'openai' || p.service === 'openrouter') && modes.some(([m,,enabled]) => m === t.values.mode && enabled)).map(([k,t]) => <option key={k} value={k}>{t.label}</option>)}
        </select></label>
        <label>尺寸方式<select value={c.mode ?? ''} onChange={e => useTemplate({ mode: (e.target.value || undefined) as CapabilityOverrides['mode'] })}>
          <option value="">跟随{catalog ? '服务目录' : '默认规则'}</option>
          {modes.filter(([, ,enabled]) => enabled).map(([m,name]) => <option key={m} value={m}>{name}</option>)}
        </select></label>
      </div>
      {c.mode === 'fixed' && <label>尺寸列表（空格分隔）<input value={c.sizes ?? ''} placeholder="1024x1024 1536x1024" onChange={e => patch({ sizes: e.target.value })} /></label>}
      {c.mode === 'pixels' && <div className="settings-field-grid">
        {(Object.keys(bounds) as (keyof typeof bounds)[]).map(k => <label key={k}>{bounds[k]}<input type="number" min={1} step={k === 'maxAspect' ? 'any' : 1} value={c[k] ?? ''} placeholder={String(base?.pixels?.[k] ?? '跟随默认')} onChange={e => patch({ [k]: e.target.value ? Number(e.target.value) : undefined })} /></label>)}
      </div>}
      {c.mode !== 'none' && c.mode !== 'fixed' && <>
        {canRatio && <label>可用比例（空格分隔）<input value={c.ratios ?? ''} placeholder={base?.ratios?.join(' ') || '例如 1:1 4:3'} onChange={e => patch({ ratios: e.target.value || undefined })} /></label>}
        {protocol.resolution && <label>可用档位（空格分隔）<input value={c.resolutions ?? ''} placeholder={(base?.resolutions ?? base?.tiers)?.join(' ') || '例如 1K 2K'} onChange={e => patch({ resolutions: e.target.value || undefined })} /></label>}
      </>}
      {!!base?.maxRefs && <label>参考图上限<input type="number" min={base.minRefs} max={base.maxRefs} placeholder={String(base.maxRefs)} value={c.maxRefs ?? ''} onChange={e => patch({ maxRefs: e.target.value ? Number(e.target.value) : undefined })} /></label>}
      {!!base?.maxRefs && !base.defaultSize && base.ratio && <SettingSwitch label="有参考图时由服务决定尺寸" description="有参考图时不能指定画幅或分辨率。请将预设和实体的尺寸留空。" checked={!!c.followInput} change={followInput => patch({ followInput })} />}
      {base?.negative && <SettingSwitch label="独立负面提示词" description="关闭后不再提供单独的负面提示词输入。" checked={c.negative ?? true} change={negative => patch({ negative })} />}
      {(p.capabilities || catalog) && <Button type="button" className="justify-self-start" variant="secondary" size="sm" onClick={() => save({ ...p, capabilities: undefined, ...(p.service === 'openrouter' && !p.capabilities && { catalog: undefined }) })}>{p.capabilities && catalog ? '恢复服务目录规则' : '恢复默认规则'}</Button>}
      {p.service === 'compatible' && <details className="settings-disclosure"><summary>自定义请求控件 · {controls.length} 项</summary>
        <div className="grid gap-3 mt-2">
          <p className="hint">只添加接口支持的普通参数。{p.protocol === 'gemini' ? '参数传到 generationConfig。' : '参数传到请求顶层。'}不能填写凭据、地址、输入内容或生成数量。</p>
          {controls.map(c => <ControlEditor key={c.key} control={c} change={next => save({ ...p, controls: controls.map(v => v === c ? next : v) })} remove={() => save({ ...p, controls: controls.filter(v => v !== c) })} />)}
          <label>请求字段名<input placeholder="例如 guidance_scale" maxLength={64} value={key} onChange={e => setKey(e.target.value)} /></label>
          <Button type="button" className="justify-self-start" variant="secondary" disabled={!canAdd || controls.length >= 32} onClick={() => {
            save({ ...p, controls: [...controls, { key, label: key, kind: 'number' }] }); setKey('')
          }}>添加控件</Button>
        </div>
      </details>}
    </div>
  </details>
}
