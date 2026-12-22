import { createContext, useContext, useState } from 'react'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import { DrawingOptions } from './DrawingOptions'
import { DrawingFrameSelect, DrawingFrameDetails } from './DrawingFrameFields'
import { drawingLimits, imageModelChoices, withDrawingModel, type ModelCatalog, type DrawingFrame, type DrawingParams, type ImagePreset } from '@chatsupi/core/illustration'
import { DrawingModelDiscovery } from './settings/MediaModelDiscovery'
import { FileInputButton } from '../components/ui/file-input-button'

export const DrawingPresets = createContext<ImagePreset[]>([])
export function ImagePresetField({ value, model, catalog, frame, change, params, setParams }: {
  params?: DrawingParams; setParams: (v: DrawingParams) => void; value: string; model: string; catalog?: ModelCatalog; frame: DrawingFrame
  change: (id: string, model: string, frame: DrawingFrame, catalog?: ModelCatalog) => void
}) {
  const presets = useContext(DrawingPresets)
  const preset = presets.find(p => p.id === value)
  const models = preset && imageModelChoices(preset.service, model)
  const effective = preset && withDrawingModel(preset, model, catalog)
  let limits, issue = ''
  if (effective) try { limits = drawingLimits(effective) } catch (e) { issue = (e as Error).message }
  const props = effective && limits && { layer: '默认' as const, preset: effective, limits, value: frame, set: (next: DrawingFrame) => change(value, model, next, catalog) }
  const invalidModel = model && (preset?.service === 'comfy' || preset?.service === 'webui')
  const modelField = <label>云端模型覆盖（留空跟随预设）{models ? <select value={model} onChange={e => change(value, e.target.value, frame)}><option value="">跟随全局预设</option>{model && !models.some(id => id === model) && <option disabled>{model}</option>}{models.map(id => <option key={id}>{id}</option>)}</select> : <input value={model} onChange={e => change(value, e.target.value, frame)} />}</label>
  return <><label className="mt-3">绘图预设<select value={value} onChange={e => change(e.target.value, model, frame)}><option value="">请选择全局绘图预设</option>{value && !presets.some(p => p.id === value) && <option value={value}>预设已不存在</option>}{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {(preset && preset.service !== 'comfy' && preset.service !== 'webui' || model) && <div className="mt-3">
      {preset && preset.service !== 'comfy'
        ? <DrawingModelDiscovery preset={preset} current={model || preset.model} choose={(id, snapshot) => change(value, id, frame, snapshot)} field={modelField} />
        : modelField}
    </div>}
    {props && <div className="grid gap-3 mt-3 min-w-0"><DrawingFrameSelect {...props} /><DrawingFrameDetails {...props} params={params} setParams={setParams} /></div>}
    {effective && <DrawingOptions preset={effective} values={params} set={setParams} />}
    {(issue || invalidModel) && <p className="warning-box">{issue || '当前预设不支持已有覆盖，请清除覆盖或更换预设。'}</p>}
  </>
}
export function ReferenceUpload({ add }: { add: (image: { id: string; name: string }) => void }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  async function importFile(file: File) {
    setBusy(true); setError('')
    try {
      if (file.size > maxImageImportBytes) throw new Error('单张图片不能超过 16 MiB')
      add({ id: await window.chatsupiImages.importImage(new Uint8Array(await file.arrayBuffer())), name: file.name.slice(0, 120) })
    } catch (cause) { setError((cause as Error).message) } finally { setBusy(false) }
  }
  return <div className="grid justify-items-start gap-2">
    <FileInputButton label="导入参考图" buttonLabel={busy ? '正在导入…' : '导入参考图'} accept="image/png,image/jpeg" disabled={busy} onFile={(file) => void importFile(file)} />
    {error && <p className="error-box" role="alert">{error}</p>}
  </div>
}
