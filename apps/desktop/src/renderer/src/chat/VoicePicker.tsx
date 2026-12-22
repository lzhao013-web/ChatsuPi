import { createContext, useContext } from 'react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { selectedSpeechPreset, speechConnection, voiceMatches, speechProviders } from '@chatsupi/core/speech'
import { SettingSelect } from '../components/ui/settings'
import { VoiceAudition } from './settings/VoiceAudition'
import { SpeechAudio } from './SpeechAudio'

export const VoiceLibraryOptions = createContext<Pick<GlobalConfiguration, 'voiceLibrary' | 'speechPresets' | 'defaultSpeechPresetId'>>({})

export function SpeechPresetPicker({ label, value, change }: { label: string; value: unknown; change: (id?: string) => void }) {
  const library = useContext(VoiceLibraryOptions)
  const fallback = selectedSpeechPreset(library)
  const id = typeof value === 'string' ? value : value === null ? null : undefined
  const preset = selectedSpeechPreset(library, id)
  const connection = speechConnection(preset)
  return <div className="grid gap-2 mt-3">
    <label>{label}<SettingSelect value={id === null ? 'missing' : id ?? ''} onChange={e => change(e.target.value || undefined)}>
      <option value="">跟随全局默认 · {fallback?.name ?? '未设置'}</option>
      {id !== undefined && !preset && <option value={id ?? 'missing'} disabled>预设已不存在，请重新选择</option>}
      {library.speechPresets?.map(p => <option key={p.id} value={p.id}>{p.name} · {p.model || '未配置模型'}</option>)}
    </SettingSelect></label>
    {connection ? <p className="hint wrap-anywhere">{speechProviders[connection.provider]} · {connection.model} · {connection.baseUrl}</p>
      : <p className="hint" role="status">请选择可用的预设，或在「全局设置 → 语音合成」中配置。</p>}
  </div>
}

export function VoicePicker({ label, presetId, value, change }: { label: string; presetId: unknown; value: string | null; change: (id: string | null) => void }) {
  const library = useContext(VoiceLibraryOptions), voices = library.voiceLibrary ?? []
  const preset = selectedSpeechPreset(library, typeof presetId === 'string' || presetId === null ? presetId : undefined)
  const connection = speechConnection(preset)
  const available = voices.filter(v => connection && voiceMatches(v.remote, connection))
  const selected = voices.find(({ id }) => id === value)
  const matches = selected && available.includes(selected)
  return <div className="grid gap-2 mt-3">
    <label>{label}<SettingSelect value={value ?? ''} onChange={(event) => change(event.target.value || null)}>
      <option value="">未选择音色</option>
      {value && !selected && <option value={value} disabled>音色已不存在</option>}
      {selected && !matches && <option disabled value={value!}>{selected.name}（当前预设不可用）</option>}
      {available.map(({ id, name, reference, transcript, remote }) => <option key={id} value={id}>{name}{remote ? ` · ${remote.voiceId}` : !reference || !transcript ? '（未配齐）' : ''}</option>)}
    </SettingSelect></label>
    {selected && !matches ? <p className="warning-box">此音色与当前预设不匹配，请更换音色或预设。</p>
      : connection && !available.length && <p className="hint">音色库中还没有适用于此预设的音色。</p>}
    {selected?.note && <p className="hint speech-turn-text">{selected.note}</p>}
    {matches && selected.remote && preset && <VoiceAudition key={`${preset.id}:${selected.id}`} service={preset} voice={selected.remote} />}
    {selected?.reference && <SpeechAudio key={selected.reference.id} kind="reference" id={selected.reference.id} label={`试听${label}`} />}
  </div>
}
