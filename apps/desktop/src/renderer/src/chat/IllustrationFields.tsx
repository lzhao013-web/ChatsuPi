import { createContext, useContext, useState } from 'react'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import type { ImagePreset, ImageLibrary as Library } from '@chatsupi/core/illustration'
import { AssetImage } from './Appearance'

export const DrawingPresets = createContext<ImagePreset[]>([])
export function ImagePresetField({ value, change }: { value: string; change: (id: string) => void }) {
  const presets = useContext(DrawingPresets)
  return <label className="mt-3">绘图预设<select value={value} onChange={e => change(e.target.value)}><option value="">请选择全局绘图预设</option>{value && !presets.some(p => p.id === value) && <option value={value}>预设已不存在</option>}{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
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
