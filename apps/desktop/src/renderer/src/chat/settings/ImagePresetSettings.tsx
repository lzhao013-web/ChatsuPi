import { drawingPresetUsers } from '../../../../shared/drawing-references'
import { useState, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { drawingLimits, imageModelChoices, imageModels, frameOf, type DrawingFrame, imageServices, extraParameters, sceneDraftPromptLimit, type ImagePreset } from '@chatsupi/core/illustration'
import { DrawingModelDiscovery } from './MediaModelDiscovery'
import { ComfyEditor } from './ComfyEditor'
import { DrawingOptions } from '../DrawingOptions'
import { DrawingCapabilities } from './DrawingCapabilities'
import { DrawingFrameSelect, DrawingFrameDetails } from '../DrawingFrameFields'
import { DrawingCredential } from './MediaCredential'
import { Dialog } from '../../components/ui/dialog'
import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection, SettingSwitch } from '../../components/ui/settings'
import { ModelOptions } from '../ModelOptions'
import type { ModuleSettingsProps } from './module-settings-props'
import './image-preset-settings.css'

function newPreset(service: ImagePreset['service']): ImagePreset {
  const common = { id: crypto.randomUUID(), name: imageServices[service] }
  if (service === 'comfy') return { ...common, service, port: 8188, workflow: '', outputNode: '', bindings: [] }
  if (service === 'webui') return { ...common, service, port: 7860, model: '' }
  if (service === 'compatible') return { ...common, service, baseUrl: '', model: '', edits: false }
  if (service === 'dashscope') return { ...common, service, workspace: '', model: imageModels.dashscope[0] }
  const model = service === 'openai' ? 'gpt-image-1.5' : service === 'google' ? 'gemini-2.5-flash-image' : service === 'qwen' ? 'qwen-image-3.0-pro'
    : service === 'openrouter' ? 'google/gemini-2.5-flash-image' : imageModels[service][0]
  return { ...common, service, model }
}
const groups = [
  ['本机', ['comfy', 'webui']], ['云端', ['openai', 'google', 'qwen', 'dashscope', 'seedream', 'siliconflow', 'novelai', 'bfl']],
  ['聚合与兼容接口', ['openrouter', 'fal', 'replicate', 'compatible']],
] as const

export function ImagePresetSettings({ state, config, change, act, markDirty, createDrawingPreset }: ModuleSettingsProps) {
  const presets = config.imagePresets ?? []
  const [selected, select] = useState(''), [creating, setCreating] = useState(!!createDrawingPreset && !presets.length), [key, setKey] = useState('')
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const preset = presets.find(p => p.id === selected)
  const users = useMemo(() => selected ? drawingPresetUsers(state, selected) : [], [selected, state])
  const models = preset && imageModelChoices(preset.service, preset.service === 'comfy' ? undefined : preset.model)
  let limits, problem = ''
  if (preset) try {
    limits = drawingLimits(preset)
    if (preset.service === 'compatible') extraParameters(preset.extra)
  } catch (e) { if (preset.service !== 'comfy') problem = (e as Error).message }
  const save = (updated: ImagePreset) => change({ ...config, imagePresets: presets.map(p => p.id === updated.id ? updated : p) })
  const frame = preset && limits && { layer: '预设' as const, preset, limits, value: preset, set: (next: DrawingFrame) => save({ ...preset, ...frameOf(next) }) }
  const add = (service: ImagePreset['service']) => {
    const next = newPreset(service)
    change({ ...config, imagePresets: [...presets, next] }); select(next.id); setCreating(false)
  }
  return <>
    <ResourceBrowser label="绘图预设列表" library="绘图预设列表" back={preset && (() => select(''))} backDisabled={!!key}
      items={presets.map(p => <ResourceLink key={p.id} onClick={() => select(p.id)}>
        <strong>{p.name || '未命名预设'}</strong><small>{imageServices[p.service]} · {p.service === 'comfy' || p.service === 'webui' ? `本机端口 ${p.port}` : p.model || '待选择模型'}</small>
      </ResourceLink>)}
      actions={<div className="settings-inline-actions">
        {preset && presets.length > 1 && <ResourceSwitcher label="切换绘图预设" value={preset.id} disabled={!!key} select={select}>
          {presets.map(p => <option key={p.id} value={p.id}>{p.name || '未命名预设'}</option>)}
        </ResourceSwitcher>}
        <ResourceAdd disabled={!!key} onClick={() => setCreating(true)}>新建绘图预设</ResourceAdd>
      </div>}>
      {preset ? <div key={preset.id} className="grid gap-5 min-w-0">
        {key && <p className="hint" role="status">请先保存或清空服务凭据，再切换预设。</p>}
        <SettingsSection title="预设参数">
          <div className="image-preset-fields">
            <label>预设名称<input value={preset.name} onChange={e => save({ ...preset, name: e.target.value })} /></label>
            {preset.service !== 'comfy' && <>
              {preset.service === 'compatible' && <>
                <label>绘图服务根地址<input disabled={!!key} value={preset.baseUrl} placeholder="https://example.com/v1" onChange={e => save({ ...preset, baseUrl: e.target.value })} /></label>
                <label>接口协议<select disabled={!!key} value={preset.protocol ?? 'images'} onChange={e => save({ ...preset, protocol: e.target.value as typeof preset.protocol })}>
                  <option value="images">OpenAI Images</option><option value="chat">Chat Completions 图片输出</option><option value="gemini">Gemini generateContent</option>
                </select></label>
              </>}
              {preset.service === 'dashscope' && <label>业务空间 ID<input value={preset.workspace} onChange={e => save({ ...preset, workspace: e.target.value })} /></label>}
              {preset.service === 'webui' && <label>本机端口<input type="number" min={1} max={65535} value={preset.port || ''} onChange={e => save({ ...preset, port: Number(e.target.value) })} /></label>}
              {preset.service !== 'webui' && <DrawingCredential key={preset.service === 'compatible' ? preset.baseUrl : preset.service} preset={preset} value={key} update={updateKey} act={act} />}
              <DrawingModelDiscovery preset={preset} current={preset.model} pendingKey={!!key} choose={(model, catalog) => save({ ...preset, model, ...(preset.service === 'openrouter' && catalog && { catalog }) })}
                field={<label>{preset.service === 'webui' ? 'Checkpoint（留空使用当前模型）' : '模型 ID'}{models
                  ? <select value={preset.model} onChange={e => save({ ...preset, model: e.target.value })}>{models.map(id => <option key={id}>{id}</option>)}</select>
                  : <input value={preset.model} onChange={e => save({ ...preset, model: e.target.value })} />}</label>} />
            </>}
            {frame && <DrawingFrameSelect {...frame} />}
          </div>
          {frame && <DrawingFrameDetails {...frame} params={preset.params} setParams={params => save({ ...preset, params })} />}
          {limits && <p className="hint">角色绘图时可调整支持的画幅和参数。未指定的沿用默认值。分辨率、画质和步数可能影响费用。</p>}
          {preset.service === 'webui' && <p className="hint">需要在本机开启 WebUI 的 --api。选一张参考图使用图生图，不选则使用文生图。</p>}
          {preset.service === 'novelai' && <p className="hint">每张图都需要你决定是否生成。角色调用时仍须逐次确认。</p>}
          {preset.service === 'dashscope' && <p className="hint">使用北京地域的按量付费接口，不使用 Token Plan 的额度和凭据。</p>}
          {preset.service === 'openrouter' && <p className="hint">从模型列表中选择模型，可读取服务提供的尺寸和参考图限制。</p>}
          {preset.service === 'compatible' && <>
            <SettingSwitch label="支持参考图编辑" description={preset.protocol === 'gemini' ? '通过 inlineData 发送图片。根地址请包含版本，如 /v1beta。' : preset.protocol === 'chat' ? '通过消息的 image_url 发送参考图。' : '有参考图时调用 /images/edits。'} checked={preset.edits} change={edits => save({ ...preset, edits })} />
            <details className="settings-disclosure"><summary>额外请求参数</summary>
              <label>额外参数 JSON<textarea rows={4} placeholder={'{"guidance_scale": 4.5}'} value={preset.extra ?? ''} onChange={e => save({ ...preset, extra: e.target.value })} /></label>
              <p className="hint">{preset.protocol === 'gemini' ? '添加到 generationConfig。' : '添加到请求顶层。'}只支持字符串、数字和布尔值。参数会随预设分享，请勿填入凭据。</p>
            </details>
          </>}
          {problem && <p role="alert" className="error-box">{problem}</p>}
        </SettingsSection>
        {preset.service === 'comfy' && <ComfyEditor preset={preset} save={save} />}
        {limits && <DrawingOptions preset={preset} save={save} values={preset.params} set={params => save({ ...preset, params })} />}
        <details className="settings-disclosure"><summary>画面描述拟写</summary>
          <div className="grid gap-3 mt-2">
            <label>默认画面描述模型<select value={preset.draftModelProfileId ?? ''} onChange={e => save({ ...preset, draftModelProfileId: e.target.value || undefined })}><option value="">跟随会话模型</option><ModelOptions config={config} /></select></label>
            <label>拟写提示词<textarea rows={4} value={preset.draftPrompt ?? ''} maxLength={sceneDraftPromptLimit}
              onChange={e => save({ ...preset, draftPrompt: e.target.value || undefined })}
              placeholder="例如：用英文描述成图，交代主体、动作、镜头和光线。" /></label>
            <p className="hint">用于指导手动拟写和角色绘图，不直接加入成图提示词。角色可用绘图工具时，这段要求会加入系统指令，即使不绘图也占用上下文。</p>
          </div>
        </details>
        {preset.service !== 'comfy' && <DrawingCapabilities preset={preset} save={save} />}
        <div className="settings-danger-zone">
          {users.length ? <span className="hint break-all">请先更换或取消引用：{users.join('、')}。</span>
            : state.unavailableEntities.length ? <span className="hint">有实体配置无法读取，暂时无法核实引用。</span>
            : <span className="hint">移除后不影响已保存的聊天插画，保存全局设置后生效。</span>}
          <ResourceRemove disabled={!!key || !!users.length || !!state.unavailableEntities.length} onClick={() => {
            const remaining = presets.filter(p => p.id !== selected)
            change({ ...config, imagePresets: remaining }); select('')
          }}>移除预设</ResourceRemove>
        </div>
      </div> : !presets.length && <section className="settings-empty-state"><h4>还没有绘图预设</h4><p>新建一份绘图预设后，可供多个实体使用。</p></section>}
    </ResourceBrowser>
    {creating && <Dialog title="选择绘图服务" className="context-compact-dialog" closeLabel="取消新建" onClose={() => setCreating(false)}>
      {groups.map(([label, services]) => <SettingsSection key={label} title={label}><div className="grid gap-1">{services.map(service => <button key={service} type="button" className="navigation-action justify-between" onClick={() => add(service)}>
        {imageServices[service]}{service === 'compatible' && <span className="hint">Images · Chat · Gemini</span>}<ChevronRight size={15} aria-hidden="true" />
      </button>)}</div></SettingsSection>)}
    </Dialog>}
  </>
}
