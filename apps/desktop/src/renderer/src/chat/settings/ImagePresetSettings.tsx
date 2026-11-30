import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { imageRatio, imageServices, sceneDraftPromptLimit, type ImagePreset } from '@chatsupi/core/illustration'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { ResourceAdd, ResourceEditor, ResourceItem, ResourceRemove, SettingsSection } from '../../components/ui/settings'
import { ModelOptions } from '../ModelOptions'
import type { ModuleSettingsProps } from './ModuleSettings'

function newPreset(service: ImagePreset['service']): ImagePreset {
  const common = { id: crypto.randomUUID(), name: imageServices[service] }
  return service === 'comfy' ? { ...common, service, port: 8188, workflow: '', outputNode: '9' }
    : { ...common, service, model: { openai: 'gpt-image-1.5', google: 'gemini-2.5-flash-image', qwen: 'qwen-image-3.0-pro' }[service] }
}

export function ImagePresetSettings({ config, change, act, markDirty }: ModuleSettingsProps) {
  const { ask, confirmDialog } = useConfirm()
  const removeKey = async (service: Exclude<ImagePreset['service'], 'comfy'>) => {
    const name = imageServices[service]
    if (await ask({
      title: '移除绘图服务凭据？', description: `确定移除 ${name} 已保存的 API Key 吗？`,
      impact: `移除后立即生效。所有使用 ${name} 的绘图预设都需要重新设置凭据才能生成图片。`,
      confirmLabel: '移除凭据', destructiveIcon: true,
    })) await act(() => window.drawing.saveKey(service, ''), '绘图凭据已移除')
  }
  const presets = config.imagePresets ?? []
  const [selected, select] = useState(presets[0]?.id ?? ''), [creating, setCreating] = useState(false), [key, setKey] = useState('')
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const preset = presets.find(p => p.id === selected)
  const save = (updated: ImagePreset) => change({ ...config, imagePresets: presets.map(p => p.id === updated.id ? updated : p) })
  const add = (service: ImagePreset['service']) => {
    const next = newPreset(service)
    change({ ...config, imagePresets: [...presets, next] }); select(next.id); setCreating(false)
  }
  return <>
    <ResourceEditor label="绘图预设列表"
      items={presets.map(p => <ResourceItem key={p.id} aria-pressed={selected === p.id} disabled={!!key} onClick={() => select(p.id)}>
        <strong>{p.name || '未命名预设'}</strong><small>{imageServices[p.service]}</small>
      </ResourceItem>)}
      actions={<ResourceAdd disabled={!!key} onClick={() => setCreating(true)}>新建绘图预设</ResourceAdd>}>
      {preset ? <div className="grid gap-5">
        <SettingsSection title="预设参数" action={<ResourceRemove disabled={!!key} onClick={() => {
          const remaining = presets.filter(p => p.id !== selected)
          change({ ...config, imagePresets: remaining }); select(remaining[0]?.id ?? '')
        }}>移除预设</ResourceRemove>}>
          <label>预设名称<input value={preset.name} onChange={e => save({ ...preset, name: e.target.value })} /></label>
          <div className="settings-field-grid settings-name-choice">
            <label>默认画面描述模型<select value={preset.draftModelProfileId ?? ''} onChange={e => save({ ...preset, draftModelProfileId: e.target.value || undefined })}><option value="">跟随会话模型</option><ModelOptions config={config} /></select></label>
            <label>预设画幅<select className="settings-choice" value={preset.ratio ?? ''} onChange={e => save({ ...preset, ratio: e.target.value ? imageRatio.parse(e.target.value) : undefined })}><option value="">服务或工作流默认</option>{imageRatio.options.map(r => <option key={r}>{r}</option>)}</select></label>
          </div>
          {preset.service === 'comfy' ? <>
            <div className="settings-field-grid">
              <label>本机端口<input type="number" min="1" max="65535" value={preset.port} onChange={e => save({ ...preset, port: Number(e.target.value) })} /></label>
              <label>SaveImage 输出节点 ID<input value={preset.outputNode} onChange={e => save({ ...preset, outputNode: e.target.value })} /></label>
            </div>
            <label>API 格式工作流<textarea rows={7} value={preset.workflow} onChange={e => save({ ...preset, workflow: e.target.value })} /></label>
            <p className="hint">从 ComfyUI 导出 API 格式 JSON。用 %prompt% 替换正向文本，可选 %negative%、%seed%。LoadImage 的图片名可替换为 %ref1%、%ref2% 等，使用时须按顺序选足参考图。要支持可变张数，可在节点的可选 IMAGE 输入写 %image1?%、%image2?% 等。</p>
          </> : <label>模型 ID<input value={preset.model} onChange={e => save({ ...preset, model: e.target.value })} /></label>}
        </SettingsSection>
        <SettingsSection title="画面描述拟写">
          <label>拟写提示词<textarea rows={4} value={preset.draftPrompt ?? ''} maxLength={sceneDraftPromptLimit}
            onChange={e => save({ ...preset, draftPrompt: e.target.value || undefined })}
            placeholder="例如：用英文描述成图，交代主体、动作、镜头和光线。" /></label>
          <p className="hint">仅在使用此预设拟写画面描述时生效。填写后追加到内置拟写指令，留空只用内置指令。不会作为常驻提示词发送给绘图服务。</p>
        </SettingsSection>
        {preset.service !== 'comfy' && <SettingsSection title={`${imageServices[preset.service]} 服务凭据`} action={<span className="settings-tag">独立保存</span>}>
          <label>{imageServices[preset.service]} API Key<input type="password" autoComplete="off" value={key} placeholder="输入新 Key，不回显已保存凭据" onChange={e => updateKey(e.target.value)} /></label>
          <p className="hint">使用 {imageServices[preset.service]} 的所有预设共用此凭据。</p>
          <div className="settings-inline-actions"><Button type="button" variant="secondary" disabled={!key.trim()} onClick={() => void act(async () => { await window.drawing.saveKey(preset.service, key); updateKey('') }, '绘图凭据已保存')}>保存此服务凭据</Button>
            <button type="button" className="text-button danger-button" onClick={() => void removeKey(preset.service)}>移除此服务凭据</button></div>
        </SettingsSection>}
      </div> : <section className="settings-empty-state"><h4>{presets.length ? '选择绘图预设' : '还没有绘图预设'}</h4><p>{presets.length ? '从列表选择一份预设进行编辑。' : '新建一份绘图预设后，可供多个实体使用。'}</p></section>}
    </ResourceEditor>
    {confirmDialog}
    {creating && <Dialog title="选择绘图服务" className="context-compact-dialog" closeLabel="取消新建" onClose={() => setCreating(false)}>
      <div className="grid gap-1">{(Object.keys(imageServices) as ImagePreset['service'][]).map(service => <button key={service} type="button" className="navigation-action justify-between" onClick={() => add(service)}>
        {imageServices[service]}<ChevronRight size={15} aria-hidden="true" />
      </button>)}</div>
    </Dialog>}
  </>
}
