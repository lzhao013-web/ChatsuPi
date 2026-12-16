import { useState } from 'react'
import { speechServiceSchema, speechConnection, voiceMatches, speechProviders, speechVoices, speechTranscriptLimit, speechVoiceBindings, type VoicePreset } from '@chatsupi/core/speech'
import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection } from '../../components/ui/settings'
import { VoiceAudition } from './VoiceAudition'
import { SpeechReferenceField } from '../SpeechReferenceField'
import type { ModuleSettingsProps } from './module-settings-props'

export function VoiceLibrarySettings({ state, config, change }: Pick<ModuleSettingsProps, 'state' | 'config' | 'change'>) {
  const voices = config.voiceLibrary ?? []
  const [selectedId, select] = useState('')
  const voice = voices.find(({ id }) => id === selectedId)
  const service = speechServiceSchema.safeParse(config.speechService).data
  const connection = speechConnection(service)
  const matches = voice && connection && voiceMatches(voice.remote, connection)
  const uses = [
    ...state.entities.flatMap(({ name, instances }) => speechVoiceBindings(instances, `实体「${name}」`)),
    ...state.presets.flatMap(({ name, modules }) => speechVoiceBindings(modules, `预设「${name}」`)),
  ].filter(({ voiceId }) => voiceId === selectedId)
  function add() {
    const id = crypto.randomUUID()
    const provider = config.speechService?.active
    const remote = provider === 'compatible' ? { provider, baseUrl: config.speechService?.compatible?.baseUrl ?? '', voiceId: '' } : provider ? { provider, voiceId: speechVoices[provider][0][0] } : undefined
    change({ ...config, voiceLibrary: [...voices, { id, name: '新音色', note: '', reference: null, transcript: '', remote }] })
    select(id)
  }
  function update(updated: VoicePreset) {
    change({ ...config, voiceLibrary: voices.map((item) => item.id === updated.id ? updated : item) })
  }
  function remove() {
    const remaining = voices.filter(({ id }) => id !== selectedId)
    change({ ...config, voiceLibrary: remaining })
    select('')
  }
  return <SettingsSection title="音色库" aria-label="音色库">
    <p className="hint">新音色使用当前语音服务。主角和配角可以分别选音色，修改只影响之后的合成。</p>
    <ResourceBrowser label="音色列表" library="音色列表" back={voice && (() => select(''))} actions={<div className="settings-inline-actions">
      {voice && voices.length > 1 && <ResourceSwitcher label="切换音色" value={voice.id} select={select}>
        {voices.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名音色'}</option>)}
      </ResourceSwitcher>}
      <ResourceAdd disabled={config.speechService?.active === 'compatible' && !connection} onClick={add}>添加音色</ResourceAdd>
    </div>}
      items={voices.map((item) => <ResourceLink key={item.id} onClick={() => select(item.id)}>
        <strong>{item.name || '未命名音色'}</strong>{item.remote ? <small>{speechProviders[item.remote.provider]}</small> : item.reference && item.transcript ? null : <small>未配齐</small>}
      </ResourceLink>)}>
      {voice ? <div key={voice.id} className="grid gap-2">
        <SettingsSection title="音色详情">
          <label>音色名称<input maxLength={120} value={voice.name} onChange={(event) => update({ ...voice, name: event.target.value })} /></label>
          <label>音色备注（可选）<input maxLength={500} value={voice.note} onChange={(event) => update({ ...voice, note: event.target.value })} /></label>
          {connection && !matches && <p className="warning-box">此音色不属于当前语音服务。要在当前服务中使用，请添加对应音色并重新绑定角色。</p>}
          {voice.remote ? <>
            <p className="hint">{speechProviders[voice.remote.provider]}{voice.remote.provider === 'compatible' && ` · ${voice.remote.baseUrl}`}</p>
            <label>服务音色 ID<input list={`voices-${voice.id}`} value={voice.remote.voiceId} placeholder="选择预置音色或输入账号已有的音色 ID" onChange={e => update({ ...voice, remote: { ...voice.remote!, voiceId: e.target.value } })} /></label>
            <datalist id={`voices-${voice.id}`}>{speechVoices[voice.remote.provider].map(([id,name]) => <option key={id} value={id}>{name}</option>)}</datalist>
            {matches && service && voice.remote.voiceId.trim() && <VoiceAudition key={JSON.stringify([connection, voice.remote])} service={service} voice={voice.remote} />}
          </> : <><SpeechReferenceField label="参考音频" value={voice.reference} change={(reference) => update({ ...voice, reference })} />
          <label>参考逐字稿<textarea maxLength={speechTranscriptLimit} value={voice.transcript} onChange={(event) => update({ ...voice, transcript: event.target.value })} /></label></>}
          {!!uses.length && <div className="hint speech-turn-text"><p>以下角色正在使用此音色。请先更换或取消引用，再删除。</p>
            <ul>{uses.map(({ label }, index) => <li key={index}>{label}</li>)}</ul>
          </div>}
          <div className="settings-danger-zone">
            <span className="hint">{uses.length > 0 ? '取消所有引用后可删除此音色。' : '删除后保存全局设置生效，已合成的对话语音保留。'}</span>
            <ResourceRemove disabled={uses.length > 0} onClick={remove}>删除音色</ResourceRemove>
          </div>
        </SettingsSection>
      </div> : !voices.length && <section className="settings-empty-state"><h4>还没有音色</h4><p>添加音色后，在实体的角色语音模块里选用。</p></section>}
    </ResourceBrowser>
  </SettingsSection>
}
