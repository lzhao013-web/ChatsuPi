import { useState } from 'react'
import { imageRatio, imageServices, type ImagePreset } from '@chatsupi/core/illustration'
import { ModelOptions } from '../ModelOptions'
import { Button } from '../../components/ui/button'
import type { ModuleSettingsProps } from './ModuleSettings'

function newPreset(service: ImagePreset['service']): ImagePreset {
  const common = { id: crypto.randomUUID(), name: imageServices[service] }
  return service === 'comfy' ? { ...common, service, port: 8188, workflow: '', outputNode: '9' }
    : { ...common, service, model: { openai: 'gpt-image-1.5', google: 'gemini-2.5-flash-image', qwen: 'qwen-image-3.0-pro' }[service] }
}
export function ImagePresetSettings({ config, change, act, markDirty }: ModuleSettingsProps) {
  const presets = config.imagePresets ?? []
  const [selected, select] = useState(presets[0]?.id ?? ''), [service, setService] = useState<ImagePreset['service']>('comfy'), [key, setKey] = useState('')
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const preset = presets.find(p => p.id === selected)
  const save = (p: ImagePreset) => change({ ...config, imagePresets: presets.map(x => x.id === p.id ? p : x) })
  return <section className="grid gap-3"><h3>绘图预设库</h3><p className="hint">多个实体可以引用同一预设。云端凭据按服务独立加密保存。</p>
    <div className="flex flex-wrap items-end gap-2"><label>服务<select value={service} onChange={e => setService(e.target.value as ImagePreset['service'])}>{Object.entries(imageServices).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    <Button variant="secondary" type="button" disabled={!!key} onClick={() => { const p = newPreset(service); change({ ...config, imagePresets: [...presets, p] }); select(p.id); updateKey('') }}>新建绘图预设</Button></div>
    <label>编辑预设<select disabled={!!key} value={selected} onChange={e => { select(e.target.value); updateKey('') }}><option value="">请选择</option>{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {preset && <><label>预设名称<input value={preset.name} onChange={e => save({ ...preset, name: e.target.value })} /></label>
      <label>默认画面描述模型<select value={preset.draftModelProfileId ?? ''} onChange={e => save({ ...preset, draftModelProfileId: e.target.value || undefined })}><option value="">跟随会话模型</option><ModelOptions config={config} /></select></label>
      <label>预设画幅<select value={preset.ratio ?? ''} onChange={e => save({ ...preset, ratio: e.target.value ? imageRatio.parse(e.target.value) : undefined })}><option value="">服务或工作流默认</option>{imageRatio.options.map(r => <option key={r}>{r}</option>)}</select></label>
      {preset.service === 'comfy' ? <><label>本机端口<input type="number" min="1" max="65535" value={preset.port} onChange={e => save({ ...preset, port: Number(e.target.value) })} /></label>
        <label>API 格式工作流<textarea rows={7} value={preset.workflow} onChange={e => save({ ...preset, workflow: e.target.value })} /></label><p className="hint">从 ComfyUI 导出 API 格式 JSON。用 %prompt% 替换正向文本，可选 %negative%、%seed%。LoadImage 的图片名可替换为 %ref1%、%ref2% 等，使用时须按顺序选足参考图。要支持可变张数，可在节点的可选 IMAGE 输入写 %image1?%、%image2?% 等。</p>
        <label>SaveImage 输出节点 ID<input value={preset.outputNode} onChange={e => save({ ...preset, outputNode: e.target.value })} /></label></> : <>
        <label>模型 ID<input value={preset.model} onChange={e => save({ ...preset, model: e.target.value })} /></label>
        <label>{imageServices[preset.service]} API Key<input type="password" autoComplete="off" value={key} placeholder="输入新 Key，不回显已保存凭据" onChange={e => updateKey(e.target.value)} /></label>
        <div className="flex gap-2"><Button type="button" variant="secondary" disabled={!key.trim()} onClick={() => void act(async () => { await window.drawing.saveKey(preset.service, key); updateKey('') }, '绘图凭据已保存')}>保存此服务凭据</Button>
        <button type="button" className="text-button" onClick={() => void act(() => window.drawing.saveKey(preset.service, ''), '绘图凭据已移除')}>移除此服务凭据</button></div></>}
      <button type="button" disabled={!!key} className="text-button" onClick={() => { change({ ...config, imagePresets: presets.filter(p => p.id !== selected) }); select(''); updateKey('') }}>从库中移除此预设</button></>}
  </section>
}
