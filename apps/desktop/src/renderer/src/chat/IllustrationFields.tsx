import { createContext, useContext } from 'react'
import { DrawingOptions } from './DrawingOptions'
import { DrawingFrameSelect, DrawingFrameDetails } from './DrawingFrameFields'
import { imageServices, checkResolution, drawingLimits, hasFrame, imageModelChoices, resolveFrame, resolveParams, resolutionKey, withDrawingModel, type ModelCatalog, type DrawingFrame, type DrawingParams, type ImagePreset } from '@chatsupi/core/illustration'
import { DrawingModelDiscovery } from './settings/MediaModelDiscovery'

export const ManageDrawingPresets = createContext<((create: boolean) => void) | null>(null)
export const DrawingPresets = createContext<ImagePreset[]>([])
export function ImagePresetField({ value, model, catalog, frame, change, params, setParams }: {
  params?: DrawingParams; setParams: (v: DrawingParams) => void; value: string; model: string; catalog?: ModelCatalog; frame: DrawingFrame
  change: (id: string, model: string, frame: DrawingFrame, catalog?: ModelCatalog) => void
}) {
  const presets = useContext(DrawingPresets)
  const manage = useContext(ManageDrawingPresets)
  const preset = presets.find(p => p.id === value)
  const models = preset && imageModelChoices(preset.service, model)
  const effective = preset && withDrawingModel(preset, model, catalog)
  let limits, issue = ''
  if (effective) try {
    limits = drawingLimits(effective)
    const values = resolveParams(effective, params)
    checkResolution(limits, resolveFrame(limits, effective, frame), values[resolutionKey(effective) ?? ''])
  } catch (e) { issue = (e as Error).message }
  const props = effective && limits && { layer: '默认' as const, preset: effective, limits, value: frame, set: (next: DrawingFrame) => change(value, model, next, catalog) }
  const invalidModel = model && (preset?.service === 'comfy' || preset?.service === 'webui')
  const overrides = !!model || hasFrame(frame) || !!Object.keys(params ?? {}).length
  const problem = issue || (invalidModel ? '当前预设不支持已有覆盖，请清除覆盖或更换预设。' : '')
  const modelField = <label>云端模型覆盖（留空跟随预设）{models ? <select value={model} onChange={e => change(value, e.target.value, frame)}><option value="">跟随全局预设</option>{model && !models.some(id => id === model) && <option disabled>{model}</option>}{models.map(id => <option key={id}>{id}</option>)}</select> : <input value={model} onChange={e => change(value, e.target.value, frame)} />}</label>
  return <><label className="mt-3">绘图预设<select value={value} onChange={e => change(e.target.value, model, frame)}><option value="">请选择全局绘图预设</option>{value && !presets.some(p => p.id === value) && <option value={value}>预设已不存在</option>}{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {manage && <button type="button" className="text-button" onClick={() => manage(!presets.length)}>{presets.length ? '管理绘图预设' : '新建绘图预设'}</button>}
    {!preset && <p className={value ? 'warning-box' : 'hint'}>{!presets.length ? '请先在「全局设置 → 绘图预设」新建预设。' : value ? '原绘图预设已不存在，请重新选择。' : '请选择预设后再绘图。'}</p>}
    {effective && <p className="hint break-all">{effective.service === 'comfy' ? `本机 ComfyUI · 端口 ${effective.port}` : `${imageServices[effective.service]} · ${model && !invalidModel ? '模块覆盖' : '跟随预设'} · ${effective.model || '当前 Checkpoint'}`}</p>}
    {problem && <p className="warning-box" role="alert">{problem}</p>}
    {(preset || model) && <details className="settings-disclosure mt-2"><summary>覆盖预设设置{overrides && ' · 已覆盖'}</summary>
      <div className="grid gap-3 mt-3 min-w-0">
        {preset && preset.service !== 'comfy' && preset.service !== 'webui'
          ? <DrawingModelDiscovery preset={preset} current={model || preset.model} choose={(id, snapshot) => change(value, id, frame, snapshot)} field={modelField} />
          : model && modelField}
        {props && <><DrawingFrameSelect {...props} /><DrawingFrameDetails {...props} params={params} setParams={setParams} /></>}
        {effective && <DrawingOptions preset={effective} values={params} set={setParams} />}
      </div>
    </details>}
  </>
}
