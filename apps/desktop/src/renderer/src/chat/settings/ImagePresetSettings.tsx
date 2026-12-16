import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { drawingLimits, imageModels, imageRatio, imageServices, sceneDraftPromptLimit, type ImagePreset } from '@chatsupi/core/illustration'
import { DrawingModelDiscovery } from './MediaModelDiscovery'
import { ComfyWorkflowModels } from './ComfyWorkflowModels'
import { MediaCredential } from './MediaCredential'
import { Dialog } from '../../components/ui/dialog'

import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection } from '../../components/ui/settings'
import { ModelOptions } from '../ModelOptions'
import type { ModuleSettingsProps } from './module-settings-props'
import './image-preset-settings.css'

function newPreset(service: ImagePreset['service']): ImagePreset {
  const common = { id: crypto.randomUUID(), name: imageServices[service] }
  return service === 'comfy' ? { ...common, service, port: 8188, workflow: '', outputNode: '9' }
    : service === 'compatible' ? { ...common, service, baseUrl: '', model: '', edits: false }
    : { ...common, service, model: { openai: 'gpt-image-1.5', google: 'gemini-2.5-flash-image', qwen: 'qwen-image-3.0-pro', seedream: imageModels.seedream[0], siliconflow: imageModels.siliconflow[0] }[service] }
}

export function ImagePresetSettings({ config, change, act, markDirty }: ModuleSettingsProps) {

  const presets = config.imagePresets ?? []
  const [selected, select] = useState(''), [creating, setCreating] = useState(false), [key, setKey] = useState('')
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const preset = presets.find(p => p.id === selected)
  const save = (updated: ImagePreset) => change({ ...config, imagePresets: presets.map(p => p.id === updated.id ? updated : p) })
  const add = (service: ImagePreset['service']) => {
    const next = newPreset(service)
    change({ ...config, imagePresets: [...presets, next] }); select(next.id); setCreating(false)
  }
  return <>
    <ResourceBrowser label="绘图预设列表" library="绘图预设列表" back={preset && (() => select(''))} backDisabled={!!key}
      items={presets.map(p => <ResourceLink key={p.id} onClick={() => select(p.id)}>
        <strong>{p.name || '未命名预设'}</strong><small>{imageServices[p.service]} · {p.service === 'comfy' ? `本机端口 ${p.port}` : p.model || '待选择模型'}</small>
      </ResourceLink>)}
      actions={<div className="settings-inline-actions">
        {preset && presets.length > 1 && <ResourceSwitcher label="切换绘图预设" value={preset.id} disabled={!!key} select={select}>
          {presets.map(p => <option key={p.id} value={p.id}>{p.name || '未命名预设'}</option>)}
        </ResourceSwitcher>}
        <ResourceAdd disabled={!!key} onClick={() => setCreating(true)}>新建绘图预设</ResourceAdd>
      </div>}>
      {preset ? <div key={preset.id} className="grid gap-5">
        {key && <p className="hint" role="status">请先保存或清空服务凭据，再切换预设。</p>}
        <SettingsSection title="预设参数">
          <div className="image-preset-fields">
            <label>预设名称<input value={preset.name} onChange={e => save({ ...preset, name: e.target.value })} /></label>
            <label>默认画面描述模型<select value={preset.draftModelProfileId ?? ''} onChange={e => save({ ...preset, draftModelProfileId: e.target.value || undefined })}><option value="">跟随会话模型</option><ModelOptions config={config} /></select></label>
            {(preset.service !== 'siliconflow' || drawingLimits(preset).ratio || preset.ratio) && <label className="image-preset-ratio">预设画幅<select value={preset.ratio ?? ''} onChange={e => save({ ...preset, ratio: e.target.value ? imageRatio.parse(e.target.value) : undefined })}><option value="">{preset.service === 'siliconflow' && drawingLimits(preset).ratio ? '默认 · 1:1' : '服务或工作流默认'}</option>{(preset.service !== 'siliconflow' || drawingLimits(preset).ratio ? imageRatio.options : [preset.ratio]).map(r => <option key={r}>{r}</option>)}</select></label>}
            {preset.service === 'siliconflow' && preset.ratio && !drawingLimits(preset).ratio && <p className="error-box">该模型不接受画幅，请清除预设画幅。</p>}
            {preset.service !== 'comfy' && <>
              {preset.service === 'compatible' && <>
                <label>绘图服务根地址<input disabled={!!key} value={preset.baseUrl} placeholder="https://example.com/v1" onChange={e => save({ ...preset, baseUrl: e.target.value })} /></label>
                <label className="check-label image-preset-option"><input type="checkbox" checked={preset.edits} onChange={e => save({ ...preset, edits: e.target.checked })} />支持参考图编辑（/images/edits）</label>
              </>}
              <DrawingModelDiscovery preset={preset} current={preset.model} pendingKey={!!key} choose={model => save({ ...preset, model })}
                field={<label>模型 ID{preset.service === 'seedream' || preset.service === 'siliconflow'
                  ? <select value={preset.model} onChange={e => save({ ...preset, model: e.target.value })}>{imageModels[preset.service].map(id => <option key={id}>{id}</option>)}</select>
                  : <input value={preset.model} onChange={e => save({ ...preset, model: e.target.value })} />}</label>} />
            </>}
          </div>
          {preset.service === 'comfy' && <>
            <div className="settings-field-grid">
              <label>本机端口<input type="number" min="1" max="65535" value={preset.port} onChange={e => save({ ...preset, port: Number(e.target.value) })} /></label>
              <label>SaveImage 输出节点 ID<input value={preset.outputNode} onChange={e => save({ ...preset, outputNode: e.target.value })} /></label>
            </div>
            <label>API 格式工作流<textarea rows={7} value={preset.workflow} onChange={e => save({ ...preset, workflow: e.target.value })} /></label>
            <ComfyWorkflowModels port={preset.port} workflow={preset.workflow} change={workflow => save({ ...preset, workflow })} />
            <p className="hint">从 ComfyUI 导出 API 格式 JSON。用 %prompt% 替换正向文本，可选 %negative%、%seed%。若节点用 0 自动确定尺寸，可成对使用 %width?% 和 %height?% 支持自定义宽高。LoadImage 的图片名可替换为 %ref1%、%ref2% 等，使用时须按顺序选足参考图。要支持可变张数，可在节点的可选 IMAGE 输入写 %image1?%、%image2?% 等。</p>
          </>}
          <div className="settings-danger-zone">
            <span className="hint">移除后不影响已保存的聊天插画，保存全局设置后生效。</span>
            <ResourceRemove disabled={!!key} onClick={() => {
              const remaining = presets.filter(p => p.id !== selected)
              change({ ...config, imagePresets: remaining }); select('')
            }}>移除预设</ResourceRemove>
          </div>
        </SettingsSection>
        <SettingsSection title="画面描述拟写">
          <label>拟写提示词<textarea rows={4} value={preset.draftPrompt ?? ''} maxLength={sceneDraftPromptLimit}
            onChange={e => save({ ...preset, draftPrompt: e.target.value || undefined })}
            placeholder="例如：用英文描述成图，交代主体、动作、镜头和光线。" /></label>
          <p className="hint">手动拟写时，这段提示词会追加到内置指令。本轮角色可用绘图工具时，它也会作为画面描述的拟写规则加入系统指令，即使不绘图也会占用上下文。应用不会把它直接加到绘图提示词里。</p>
        </SettingsSection>
        {preset.service !== 'comfy' && <MediaCredential kind="绘图" name={imageServices[preset.service]} address={preset.service === 'compatible' ? preset.baseUrl : undefined} value={key} update={updateKey} act={act} save={value => window.drawing.saveKey(preset.service, value, preset.service === 'compatible' ? preset.baseUrl : undefined)} />}
      </div> : !presets.length && <section className="settings-empty-state"><h4>还没有绘图预设</h4><p>新建一份绘图预设后，可供多个实体使用。</p></section>}
    </ResourceBrowser>

    {creating && <Dialog title="选择绘图服务" className="context-compact-dialog" closeLabel="取消新建" onClose={() => setCreating(false)}>
      <div className="grid gap-1">{(Object.keys(imageServices) as ImagePreset['service'][]).map(service => <button key={service} type="button" className="navigation-action justify-between" onClick={() => add(service)}>
        {imageServices[service]}<ChevronRight size={15} aria-hidden="true" />
      </button>)}</div>
    </Dialog>}
  </>
}
