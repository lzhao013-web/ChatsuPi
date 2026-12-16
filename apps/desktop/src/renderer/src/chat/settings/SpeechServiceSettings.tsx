import { useState } from 'react'
import { speechEmotions, speechModels, speechProviders, speechProvider, type SpeechServiceConfig } from '@chatsupi/core/speech'
import { SettingsSection } from '../../components/ui/settings'
import { VoiceLibrarySettings } from './VoiceLibrarySettings'
import { MediaModelDiscovery } from './MediaModelDiscovery'
import { MediaCredential } from './MediaCredential'
import type { ModuleSettingsProps } from './module-settings-props'

export function SpeechServiceSettings({ state, config, change, act, markDirty }: ModuleSettingsProps) {
  const current = config.speechService ?? { baseUrl: '', model: '' }
  const provider = current.active
  const [key, setKey] = useState('')
  const save = (patch: Partial<SpeechServiceConfig>) => change({ ...config, speechService: { ...current, ...patch } })
  const model = provider ? current[provider]?.model ?? (provider === 'compatible' ? '' : speechModels[provider][0]) : current.model
  const url = current.compatible?.baseUrl ?? ''
  const chooseModel = (model: string) => save(provider === 'compatible' ? { compatible: { baseUrl: url, model } } : provider ? { [provider]: { ...current[provider], model } } : { model })
  const mini = current.minimax ?? { model: speechModels.minimax[0] }
  return <div className="grid gap-6"><SettingsSection title="语音服务">
    <label className="setting-row">语音供应商<select className="settings-choice" value={provider ?? 'local'} disabled={!!key} onChange={e => {
      const active = e.target.value === 'local' ? undefined : speechProvider.parse(e.target.value)
      save({ active })
    }}>{Object.entries(speechProviders).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {!provider && <><label>语音服务地址<input spellCheck={false} maxLength={2048} value={current.baseUrl} placeholder="http://127.0.0.1:8080" onChange={e => save({ baseUrl: e.target.value })} /></label>
      <p className="hint">参考音频、逐字稿和台词会发送到这个地址。仅在可信网络使用 HTTP。</p></>}
    {provider === 'compatible' && <label>语音服务根地址<input disabled={!!key} value={url} placeholder="https://example.com/v1" onChange={e => save({ compatible: { baseUrl: e.target.value, model } })} /></label>}
    <MediaModelDiscovery field={<label>语音模型 ID{provider && provider !== 'compatible' ? <select value={model} onChange={e => chooseModel(e.target.value)}>{model && !speechModels[provider].some(id => id === model) && <option>{model}</option>}{speechModels[provider].map(id => <option key={id}>{id}</option>)}</select>
      : <input spellCheck={false} maxLength={256} value={model} onChange={e => chooseModel(e.target.value)} />}</label>}
      key={`${provider ?? 'local'}:${provider === 'compatible' ? url : !provider ? current.baseUrl : ''}`} current={model} name={speechProviders[provider ?? 'local']} pendingKey={!!key} choose={chooseModel}
      target={!provider ? { kind: 'speech', provider: 'local', baseUrl: current.baseUrl } : provider === 'compatible' ? { kind: 'speech', provider, baseUrl: url } : { kind: 'speech', provider }} />
    {provider === 'openai' && <p className="hint">OpenAI 计划于 2027 年 1 月 6 日停用这些 Speech API 模型。</p>}
    {provider === 'minimax' && <details className="settings-disclosure settings-fold"><summary><span>朗读设置</span><small>{mini.emotion ? speechEmotions[mini.emotion] : '模型默认'} · {mini.speed ?? 1} 倍速</small></summary><div className="settings-rows">
      <label className="setting-row">情绪<select value={mini.emotion ?? ''} onChange={e => save({ minimax: { ...mini, emotion: e.target.value as keyof typeof speechEmotions || undefined } })}><option value="">模型默认</option>{Object.entries(speechEmotions).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label className="setting-row">语速倍数<input type="number" min="0.5" max="2" step="0.1" placeholder="1" value={mini.speed ?? ''} onChange={e => save({ minimax: { ...mini, speed: e.target.value ? Number(e.target.value) : undefined } })} /></label>
    </div></details>}
  </SettingsSection>
    {provider && <MediaCredential kind="语音" name={speechProviders[provider]} address={provider === 'compatible' ? url : undefined} value={key} update={value => { setKey(value); markDirty(!!value) }} act={act} save={value => window.chatsupiSpeech.saveKey(provider, value, url)} />}
    <VoiceLibrarySettings {...{ state, config, change }} />
  </div>
}
