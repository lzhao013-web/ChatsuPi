import { useId, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Copy, Star, Trash2 } from 'lucide-react'
import { newSpeechPreset, speechModels, speechPresetBindings, speechProviders, type RouterSpeechCatalog, type SpeechPreset } from '@chatsupi/core/speech'
import { ConfirmDialog } from '../../components/ui/confirm-dialog'
import { Dialog } from '../../components/ui/dialog'
import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceSwitcher, SettingsSection, SettingSelect } from '../../components/ui/settings'
import { ActionMenu } from '../EntityActions'
import { SpeechOptions } from './SpeechOptions'
import { VoiceLibrarySettings } from './VoiceLibrarySettings'
import { MediaModelDiscovery } from './MediaModelDiscovery'
import { ServiceCredential } from './MediaCredential'
import type { ModuleSettingsProps } from './module-settings-props'

function SpeechFields({ preset, save, credential, updateKey, act }: {
  preset: SpeechPreset; save: (next: SpeechPreset) => void; credential: string; updateKey: (value: string) => void; act: ModuleSettingsProps['act']
}) {
  const { provider, model } = preset
  function choose(model: string, catalog?: RouterSpeechCatalog) {
    if (preset.provider === 'openrouter') save({ ...preset, model, catalog })
    else if (preset.provider !== 'sovits') save({ ...preset, model })
  }
  const field = <label>{provider === 'doubao' ? '资源 ID' : '语音模型 ID'}{provider !== 'local' && provider !== 'compatible'
    ? <SettingSelect value={model} onChange={e => choose(e.target.value)}>{model && !speechModels[provider].some(id => id === model) && <option>{model}</option>}{speechModels[provider].map(id => <option key={id}>{id}</option>)}</SettingSelect>
    : <input spellCheck={false} maxLength={256} value={model} onChange={e => choose(e.target.value)} />}</label>
  const address = provider === 'compatible' ? preset.baseUrl : undefined
  return <SettingsSection>
    <label>预设名称<input maxLength={120} value={preset.name} onChange={e => save({ ...preset, name: e.target.value })} /></label>
    {provider === 'aliyun' && <label>北京地域工作空间 ID<input spellCheck={false} maxLength={63} value={preset.workspace} onChange={e => save({ ...preset, workspace: e.target.value })} /></label>}
    {'baseUrl' in preset && <label>{provider === 'compatible' ? '语音服务根地址' : '语音服务地址'}
      <input spellCheck={false} maxLength={2048} disabled={!!credential} value={preset.baseUrl} placeholder={provider === 'compatible' ? 'https://example.com/v1' : provider === 'sovits' ? 'http://127.0.0.1:9880' : 'http://127.0.0.1:8080'} onChange={e => save({ ...preset, baseUrl: e.target.value })} />
    </label>}
    {provider === 'local' && <p className="hint">参考音频、逐字稿和台词会发送到这个地址。仅在可信网络使用 HTTP。</p>}
    {provider === 'sovits' && <p className="hint">使用 api_v2 已加载的模型。向该地址发送台词、服务端录音路径和参考文本，不上传录音。</p>}
    {provider === 'sovits' ? null : provider === 'aliyun' || provider === 'fish' || provider === 'doubao' ? field : <MediaModelDiscovery field={field}
      key={`models:${'baseUrl' in preset ? preset.baseUrl : provider}`} current={model} name={speechProviders[provider]} pendingKey={!!credential} choose={(id, _, catalog) => choose(id, catalog)}
      target={provider === 'local' || provider === 'compatible' ? { kind: 'speech', provider, baseUrl: preset.baseUrl } : { kind: 'speech', provider }} />}
    {provider === 'openai' && <p className="hint">OpenAI 计划于 2027 年 1 月 6 日停用这些 Speech API 模型。</p>}
    <div className="min-w-0 mt-2">
      {provider !== 'local' && provider !== 'sovits' && <ServiceCredential key={address ?? provider} kind="语音" service={provider} address={address} value={credential} update={updateKey} act={act} />}
      <SpeechOptions preset={preset} save={save} />
    </div>
  </SettingsSection>
}

function SpeechPresetTabs({ settings, voices }: { settings: ReactNode; voices: ReactNode }) {
  const id = useId(), library = useRef<HTMLDivElement>(null)
  const [showVoices, setShowVoices] = useState(false)
  function select(next: boolean) {
    if (!next) library.current?.querySelectorAll('audio').forEach(audio => audio.pause())
    setShowVoices(next)
  }
  return <>
    <div className="ui-segments justify-self-start" role="tablist" aria-label="语音预设详情" onKeyDown={event => {
      const next = event.key === 'Home' ? false : event.key === 'End' ? true
        : event.key === 'ArrowRight' || event.key === 'ArrowLeft' ? !showVoices : null
      if (next === null) return
      event.preventDefault()
      select(next)
      event.currentTarget.querySelectorAll('button')[next ? 1 : 0].focus()
    }}>
      <button type="button" role="tab" id={`${id}-settings-tab`} aria-controls={`${id}-settings`} aria-selected={!showVoices} tabIndex={showVoices ? -1 : 0} onClick={() => select(false)}>预设设置</button>
      <button type="button" role="tab" id={`${id}-voices-tab`} aria-controls={`${id}-voices`} aria-selected={showVoices} tabIndex={showVoices ? 0 : -1} onClick={() => select(true)}>音色库</button>
    </div>
    <div role="tabpanel" id={`${id}-settings`} aria-labelledby={`${id}-settings-tab`} className="pt-2" hidden={showVoices}>{settings}</div>
    <div role="tabpanel" id={`${id}-voices`} aria-labelledby={`${id}-voices-tab`} className="pt-2" ref={library} hidden={!showVoices}>{voices}</div>
  </>
}

export function SpeechServiceSettings({ state, config, change, act, markDirty }: ModuleSettingsProps) {
  const presets = config.speechPresets ?? []
  const [selected, select] = useState(''), [creating, setCreating] = useState(false), [credential, setCredential] = useState('')
  const preset = presets.find(p => p.id === selected)
  const updateKey = (value: string) => { setCredential(value); markDirty(!!value) }
  const isDefault = preset && preset.id === config.defaultSpeechPresetId
  const [removing, setRemoving] = useState(false)
  const uses = removing ? [
    ...state.entities.filter(e => speechPresetBindings(e.instances).includes(selected)).map(e => `实体「${e.name}」`),
    ...state.presets.filter(p => speechPresetBindings(p.modules).includes(selected)).map(p => `预设「${p.name}」`),
    ...state.scenes.filter(s => Object.values(s.options?.members ?? {}).some(m => speechPresetBindings(m.instances ?? []).includes(selected))).map(s => `场景「${s.name}」`),
  ] : []
  function add(next: SpeechPreset) {
    const names = new Set(presets.map(p => p.name))
    const base = next.name.slice(0, 110)
    let name = base, suffix = 2
    while (names.has(name)) name = `${base} ${suffix++}`
    change({ ...config, speechPresets: [...presets, { ...next, name }], defaultSpeechPresetId: presets.length ? config.defaultSpeechPresetId : next.id })
    select(next.id); setCreating(false)
  }
  const save = (next: SpeechPreset) => change({ ...config, speechPresets: presets.map(p => p.id === next.id ? next : p) })
  const options = presets.map(p => <option key={`${p.id}:${p.name}`} value={p.id}>{p.name || '未命名预设'}</option>)
  return <div className="grid gap-6 min-w-0">
    <ResourceBrowser label="语音预设列表" back={preset && (() => select(''))} backDisabled={!!credential}
      tools={!!presets.length && <label className="setting-row">默认语音预设<SettingSelect className="settings-choice" value={config.defaultSpeechPresetId ?? ''}
        onChange={e => change({ ...config, defaultSpeechPresetId: e.target.value || undefined })}><option value="">不指定</option>{options}</SettingSelect></label>}
      items={presets.map(p => <ResourceLink key={p.id} onClick={() => select(p.id)}>
        <strong>{p.name || '未命名预设'}{p.id === config.defaultSpeechPresetId && ' · 默认'}</strong><small>{speechProviders[p.provider]} · {p.model || '待选择模型'}</small>
      </ResourceLink>)}
      actions={<div className="settings-inline-actions min-w-0">
        {preset ? presets.length > 1 && <ResourceSwitcher label="切换语音预设" value={preset.id} disabled={!!credential} select={select}>{options}</ResourceSwitcher>
          : <ResourceAdd onClick={() => setCreating(true)}>新建语音预设</ResourceAdd>}
      </div>}>
      {preset ? <SettingsSection>
        <div className="settings-section-heading">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h4>{speechProviders[preset.provider]}</h4>
            {isDefault && <span className="settings-tag">全局默认</span>}
          </div>
          <div className="settings-section-actions">
            <ActionMenu label="语音预设" name={preset.name || '未命名预设'} busy={false}>{activate => <>
              {!isDefault && <button type="button" role="menuitem" onClick={() => activate(() => change({ ...config, defaultSpeechPresetId: preset.id }))}><Star size={14} aria-hidden="true" />设为默认</button>}
              <button type="button" role="menuitem" disabled={!!credential} onClick={() => activate(() => add({ ...preset, id: crypto.randomUUID(), name: `${preset.name.slice(0, 100)} 副本` }))}><Copy size={14} aria-hidden="true" />复制预设</button>
              <div className="entity-actions-divider" role="separator" />
              <button type="button" role="menuitem" className="danger-button" disabled={!!credential} onClick={() => activate(() => setRemoving(true))}><Trash2 size={14} aria-hidden="true" />移除预设</button>
            </>}</ActionMenu>
          </div>
        </div>
        {credential && <p className="hint" role="status">请先在「预设设置」中保存或清空服务凭据，再切换预设。</p>}
        <SpeechPresetTabs key={preset.id} settings={<SpeechFields {...{ preset, save, credential, updateKey, act }} />}
          voices={<VoiceLibrarySettings {...{ state, config, change, preset }} pendingKey={!!credential} />} />
      </SettingsSection> : !presets.length && <section className="settings-empty-state"><h4>还没有语音预设</h4><p>先选服务和模型，再为角色添加音色。</p></section>}
    </ResourceBrowser>
    {!preset && (presets.length > 0 || !!config.voiceLibrary?.length) && <VoiceLibrarySettings {...{ state, config, change }} pendingKey={false} />}
    {removing && preset && <ConfirmDialog confirmDisabled={!!uses.length} options={{
      title: '移除语音预设？', description: `移除「${preset.name || '未命名预设'}」后，音色、服务凭据和已有语音都会保留。`,
      impact: uses.length ? '以下对象正在使用此预设，请先为它们更换预设。' : isDefault ? '跟随默认的角色需要重新选择语音预设。' : undefined,
      impactItems: uses, confirmLabel: '移除预设', destructiveIcon: true,
    }} onCancel={() => setRemoving(false)} onConfirm={() => {
      change({ ...config, speechPresets: presets.filter(p => p.id !== selected), defaultSpeechPresetId: isDefault ? undefined : config.defaultSpeechPresetId })
      setRemoving(false); select('')
    }} />}
    {creating && <Dialog title="选择语音服务" className="context-compact-dialog" closeLabel="取消新建" onClose={() => setCreating(false)}>
      <div className="grid gap-1">{(Object.keys(speechProviders) as SpeechPreset['provider'][]).map(provider => <button key={provider} type="button" className="navigation-action justify-between" onClick={() => add(newSpeechPreset(provider))}>
        {speechProviders[provider]}<ChevronRight size={15} aria-hidden="true" />
      </button>)}</div>
    </Dialog>}
  </div>
}
