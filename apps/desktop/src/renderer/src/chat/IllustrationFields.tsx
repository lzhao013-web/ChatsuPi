import { createContext, useContext, useState } from 'react'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import { drawingLimits, imageModels, imageRatio, type ImagePreset, type ImageLibrary as Library } from '@chatsupi/core/illustration'
import { DrawingModelDiscovery } from './settings/MediaModelDiscovery'
import { AssetImage } from './Appearance'

export const DrawingPresets = createContext<ImagePreset[]>([])
export function ImagePresetField({ value, model, ratio, change }: { value: string; model: string; ratio: string; change: (id: string, model: string, ratio: string) => void }) {
  const presets = useContext(DrawingPresets)
  const preset = presets.find(p => p.id === value)
  const models = preset && (preset.service === 'seedream' || preset.service === 'siliconflow') ? imageModels[preset.service] : undefined
  let allowRatio = false, issue = ''
  if (preset) try { allowRatio = drawingLimits(preset.service === 'comfy' ? preset : { ...preset, model: model || preset.model }).ratio }
  catch (e) { issue = (e as Error).message }
  return <><label className="mt-3">绘图预设<select value={value} onChange={e => change(e.target.value, model, ratio)}><option value="">请选择全局绘图预设</option>{value && !presets.some(p => p.id === value) && <option value={value}>预设已不存在</option>}{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {(model || preset && preset.service !== 'comfy') && <label className="mt-3">云端模型覆盖（留空跟随预设）{models ? <select value={model} onChange={e => change(value, e.target.value, ratio)}><option value="">跟随全局预设</option>{model && !models.some(id => id === model) && <option disabled>{model}</option>}{models.map(id => <option key={id}>{id}</option>)}</select> : <input value={model} onChange={e => change(value, e.target.value, ratio)} />}</label>}
    {preset && preset.service !== 'comfy' && <DrawingModelDiscovery preset={preset} current={model || preset.model} choose={id => change(value, id, ratio)} />}
    {(allowRatio || ratio) && <label className="mt-3">默认画幅<select value={ratio} onChange={e => change(value, model, e.target.value)}><option value="">跟随全局预设</option>{(allowRatio ? imageRatio.options : [ratio]).map(r => <option key={r}>{r}</option>)}</select></label>}
    {(issue || !allowRatio && (ratio || preset?.ratio) || model && preset?.service === 'comfy') && <p className="warning-box">{issue || '当前预设不支持已有覆盖，请清除覆盖或更换预设。'}</p>}
  </>
}
export function ReferenceUpload({ add }: { add: (image: { id: string; name: string }) => void }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  return <label>导入参考图<input type="file" accept="image/png,image/jpeg" disabled={busy} onChange={async e => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(true); setError(''); try { if (f.size > maxImageImportBytes) throw new Error('单张图片不能超过 16 MiB')
      add({ id: await window.chatsupiImages.importImage(new Uint8Array(await f.arrayBuffer())), name: f.name.slice(0,120) })
    } catch (cause) { setError((cause as Error).message) } finally { setBusy(false) }
  }} />{error && <span className="error-box" role="alert">{error}</span>}</label>
}
export function ImageLibrary({ assets, change }: { assets: Library; change: (a: Library) => void }) {
  return <fieldset className="grid gap-2 mt-3"><legend>实体素材库</legend>{assets.map((a, i) => <div key={a.id} className="flex items-center gap-2"><AssetImage id={a.id} alt={a.name} className="size-12 object-contain" /><label>素材名称<input maxLength={120} value={a.name} onChange={e => change(assets.map((s,j) => j === i ? { ...s, name: e.target.value } : s))} /></label><button type="button" className="text-button" onClick={() => change(assets.filter(s => s.id !== a.id))}>移除</button></div>)}<ReferenceUpload add={a => change([...assets, a])} /></fieldset>
}
