import { useState } from 'react'
import { speechPresetSchema, type SpeechPreset, speechConnection, voiceInScope, voiceMatches, speechProviders, speechCapabilities, voiceChoices, newRemoteVoice, sovitsLanguages, speechTranscriptLimit, speechVoiceBindings, type VoicePreset } from '@chatsupi/core/speech'
import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection, SettingSelect } from '../../components/ui/settings'
import { Button } from '../../components/ui/button'
import { MiniMaxClone } from './MiniMaxClone'
import { VoiceDirectory } from './VoiceDirectory'
import { VoiceAudition } from './VoiceAudition'
import { SpeechReferenceField } from '../SpeechReferenceField'
import type { ModuleSettingsProps } from './module-settings-props'

export function VoiceLibrarySettings({ state, config, change, preset, pendingKey }: Pick<ModuleSettingsProps, 'state' | 'config' | 'change'> & { preset?: SpeechPreset; pendingKey: boolean }) {
  const voices = config.voiceLibrary ?? []
  const [cloning, setCloning] = useState(false), [created, setCreated] = useState('')
  const [selectedId, select] = useState(''), [filter, setFilter] = useState('')
  const parsed = speechPresetSchema.safeParse(preset ?? config.speechPresets?.find(p => p.id === filter))
  const service = parsed.data
  const connection = speechConnection(service)
  const visible = !preset && !filter ? voices : voices.filter(v => connection && (voiceMatches(v.remote, connection) || v.id === selectedId && voiceInScope(v.remote, connection)))
  const voice = visible.find(({ id }) => id === selectedId)
  const uses = [
    ...state.entities.flatMap(({ name, instances }) => speechVoiceBindings(instances, `实体「${name}」`)),
    ...state.scenes.flatMap(s => Object.values(s.options?.members ?? {}).flatMap(m => speechVoiceBindings(m.instances ?? [], `场景「${s.name}」`))),
    ...state.presets.flatMap(({ name, modules }) => speechVoiceBindings(modules, `预设「${name}」`)),
  ].filter(({ voiceId }) => voiceId === selectedId)
  function add(cloneId?: string) {
    const id = crypto.randomUUID()
    if (!connection) return
    const remote = connection.provider === 'local' ? undefined : newRemoteVoice(connection)
    if (remote && cloneId) { remote.voiceId = cloneId; setCreated(id); setCloning(false) }
    change({ ...config, voiceLibrary: [...voices, { id, name: cloneId?.slice(0, 120) ?? '新音色', note: '', reference: null, transcript: '', remote }] })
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
  return <SettingsSection title={preset ? undefined : '音色库'} aria-label="音色库">
    {!preset && <label className="setting-row">按语音预设筛选<select className="settings-choice" value={filter} onChange={e => { setFilter(e.target.value); select('') }}>
      <option value="">全部音色</option>{config.speechPresets?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>}
    {preset && !parsed.success ? <p className="warning-box wrap-anywhere" role="alert">请检查「预设设置」：{parsed.error.issues[0].message}</p>
      : !voice && <p className="hint wrap-anywhere">{connection ? `「${service?.name}」可用的音色也能用于其他兼容预设。` : preset || filter ? '请先补齐预设名称、地址和模型。' : '选择预设后可以添加或试听对应服务的音色。'}</p>}
    <ResourceBrowser label="音色列表" library="音色列表" back={voice && (() => select(''))} actions={<div className="settings-inline-actions">
      {voice && visible.length > 1 && <ResourceSwitcher label="切换音色" value={voice.id} select={select}>
        {visible.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名音色'}</option>)}
      </ResourceSwitcher>}
      {connection?.provider === 'minimax' && !voice && <Button type="button" variant="secondary" disabled={pendingKey} onClick={() => setCloning(true)}>复刻音色</Button>}
      <ResourceAdd disabled={!connection} onClick={() => add()}>添加音色</ResourceAdd>
    </div>}
      items={visible.map((item) => <ResourceLink key={item.id} onClick={() => select(item.id)}>
        <strong>{item.name || '未命名音色'}</strong>{item.remote ? <small>{speechProviders[item.remote.provider]}</small> : item.reference && item.transcript ? null : <small>未配齐</small>}
      </ResourceLink>)}>
      {voice ? <div key={voice.id} className="grid gap-2">
        <SettingsSection title="音色详情">
          <label>音色名称<input maxLength={120} value={voice.name} onChange={(event) => update({ ...voice, name: event.target.value })} /></label>
          <label>音色备注（可选）<input maxLength={500} value={voice.note} onChange={(event) => update({ ...voice, note: event.target.value })} /></label>
          {voice.remote ? <>
            {(!preset || 'model' in voice.remote || 'baseUrl' in voice.remote) && <p className="hint wrap-anywhere">{speechProviders[voice.remote.provider]}{'model' in voice.remote && ` · ${voice.remote.model}`}{'baseUrl' in voice.remote && ` · ${voice.remote.baseUrl}`}</p>}
            {created === voice.id && <p className="hint" role="status">已在 MiniMax 创建音色，保存全局设置后可在角色中使用。7 天内未正式合成，平台会删除该音色。</p>}
            {voice.remote.provider === 'sovits' ? <>
              <label>服务端参考录音路径<input maxLength={1024} spellCheck={false} value={voice.remote.voiceId} onChange={e => update({ ...voice, remote: { ...voice.remote!, voiceId: e.target.value } })} /></label>
              <label>参考录音语种<SettingSelect value={voice.remote.promptLanguage} onChange={e => {
                if (voice.remote?.provider === 'sovits') update({ ...voice, remote: { ...voice.remote, promptLanguage: e.target.value as keyof typeof sovitsLanguages } })
              }}>{Object.entries(sovitsLanguages).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</SettingSelect></label>
              <label>参考文本<textarea maxLength={speechTranscriptLimit} value={voice.remote.promptText} onChange={e => {
                if (voice.remote?.provider === 'sovits') update({ ...voice, remote: { ...voice.remote, promptText: e.target.value } })
              }} /></label>
            </> : <div className="settings-field-with-action-row">
              <label>服务音色 ID<input maxLength={256} list={`voices-${voice.id}`} value={voice.remote.voiceId} placeholder="选择预置音色或输入账号已有的音色 ID" onChange={e => update({ ...voice, remote: { ...voice.remote!, voiceId: e.target.value } })} /></label>
              <datalist id={`voices-${voice.id}`}>{voiceChoices(voice.remote.provider, service?.model ?? ('model' in voice.remote ? voice.remote.model : '')).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</datalist>
              {service && !pendingKey && speechCapabilities(service).directory && <VoiceDirectory preset={service} current={voice.remote.voiceId} choose={(voiceId, name) => update({ ...voice, name: voice.name === '新音色' ? name.slice(0, 120) : voice.name, remote: { ...voice.remote!, voiceId } })} />}
            </div>}
            {!voice.remote.voiceId.trim() && <p className="warning-box" role="alert">请填写{voice.remote.provider === 'sovits' ? '服务端参考录音路径' : '服务音色 ID'}，或删除未配齐的音色。</p>}
            {connection && !voiceMatches(voice.remote, connection) && <p className="warning-box" role="alert">当前模型不支持这个音色，请更换音色 ID 或模型。</p>}
            {connection && service && !pendingKey && voice.remote.voiceId.trim() && voiceMatches(voice.remote, connection) && <VoiceAudition key={JSON.stringify([connection, voice.remote])} service={service} voice={voice.remote} />}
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
      </div> : !visible.length && !!connection && <section className="settings-empty-state"><h4>此服务还没有音色</h4><p>添加音色后，在实体的角色语音模块里选用。</p></section>}
    </ResourceBrowser>
    {cloning && <MiniMaxClone voices={voices} created={add} close={() => setCloning(false)} />}
  </SettingsSection>
}
