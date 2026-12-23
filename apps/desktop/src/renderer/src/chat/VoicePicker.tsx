import { createContext, useContext, useId, useState } from 'react'
import { ChevronDown, ChevronUp, Headphones, Play } from 'lucide-react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { selectedSpeechPreset, speechConnection, voiceMatches, speechProviders, type SpeechSpeaker } from '@chatsupi/core/speech'
import { Button } from '../components/ui/button'
import { SettingSelect } from '../components/ui/settings'
import { VoiceAudition } from './settings/VoiceAudition'
import { SpeechAudio } from './SpeechAudio'

type VoiceLibrary = Pick<GlobalConfiguration, 'voiceLibrary' | 'speechPresets' | 'defaultSpeechPresetId'>
export const VoiceLibraryOptions = createContext<VoiceLibrary>({})

function presetIdOf(value: unknown) {
  return typeof value === 'string' || value === null ? value : undefined
}

export function speechCastSummary(speakers: SpeechSpeaker[], presetId: unknown, library: VoiceLibrary) {
  const connection = speechConnection(selectedSpeechPreset(library, presetIdOf(presetId)))
  const incomplete = speakers.filter(s => {
    const voice = library.voiceLibrary?.find(v => v.id === s.voiceId)
    return !s.name.trim() || !voice || !connection || !voiceMatches(voice.remote, connection) || !voice.remote && (!voice.reference || !voice.transcript)
  })
  return `${speakers.length} 人${incomplete.length ? ` · ${incomplete.length} 人待配置` : ''}`
}

export function SpeechPresetPicker({ label, value, change }: { label: string; value: unknown; change: (id?: string) => void }) {
  const library = useContext(VoiceLibraryOptions)
  const fallback = selectedSpeechPreset(library)
  const id = presetIdOf(value)
  const preset = selectedSpeechPreset(library, id)
  const connection = speechConnection(preset)
  const detailsId = useId(), [expanded, setExpanded] = useState(false)
  const Chevron = expanded ? ChevronUp : ChevronDown
  return <div className="settings-field-with-action mt-3">
    <div className="settings-field-with-action-row">
      <label>{label}<SettingSelect value={id === null ? 'missing' : id ?? ''} onChange={e => change(e.target.value || undefined)}>
        <option value="">跟随全局默认 · {fallback?.name ?? '未设置'}</option>
        {id !== undefined && !preset && <option value={id ?? 'missing'} disabled>预设已不存在，请重新选择</option>}
        {library.speechPresets?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </SettingSelect></label>
      {connection && <button type="button" className="text-button settings-manage-link" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
        服务详情<Chevron size={14} aria-hidden="true" />
      </button>}
    </div>
    {connection ? <div id={detailsId} hidden={!expanded}>
      <dl className="hint grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 wrap-anywhere">
        <dt>服务</dt><dd>{speechProviders[connection.provider]}</dd>
        <dt>模型 ID</dt><dd>{connection.model}</dd>
        <dt>地址</dt><dd>{connection.baseUrl}</dd>
      </dl>
      {connection.provider === 'local' && <p className="hint mt-2">合成时会向此地址发送参考录音、逐字稿和台词。</p>}
    </div> : <p className="hint" role="status">请选择可用的预设，或在「全局设置 → 语音合成」中配置。</p>}
  </div>
}

export function VoicePicker({ label, presetId, value, change, manageVoices }: {
  label: string; presetId: unknown; value: string | null; change: (id: string | null) => void; manageVoices?: () => void
}) {
  const library = useContext(VoiceLibraryOptions), voices = library.voiceLibrary ?? []
  const preset = selectedSpeechPreset(library, presetIdOf(presetId))
  const connection = speechConnection(preset)
  const available = voices.filter(v => connection && voiceMatches(v.remote, connection))
  const selected = voices.find(({ id }) => id === value)
  const matches = selected && available.includes(selected)
  const remote = matches && preset ? selected.remote : undefined
  const [preview, setPreview] = useState(false)
  const Icon = preview ? ChevronUp : remote ? Headphones : Play
  return <div className="settings-field-with-action mt-3">
    <div className="settings-field-with-action-row">
      <label>{label}<SettingSelect value={value ?? ''} onChange={event => { setPreview(false); change(event.target.value || null) }}>
        <option value="">未选择音色</option>
        {value && !selected && <option value={value} disabled>音色已不存在</option>}
        {selected && !matches && <option disabled value={selected.id}>{selected.name}（当前预设不可用）</option>}
        {available.map(({ id, name, reference, transcript, remote }) => <option key={id} value={id}>{name}{remote ? ` · ${remote.voiceId}` : !reference || !transcript ? '（未配齐）' : ''}</option>)}
      </SettingSelect></label>
      {(remote || selected?.reference) && <Button variant="secondary" aria-label={preview ? `收起${label}试听` : `试听${label}`} aria-expanded={preview} onClick={() => setPreview(!preview)}>
        <Icon size={14} aria-hidden="true" />{preview ? '收起' : '试听'}
      </Button>}
      {manageVoices && <button type="button" className="text-button" aria-label="打开音色库" onClick={manageVoices}>音色库</button>}
    </div>
    {selected && !matches ? <p className="warning-box">此音色与当前预设不匹配，请更换音色或预设。</p>
      : connection && !available.length && <p className="hint">音色库中还没有适用于此预设的音色。</p>}
    {selected?.note && <p className="hint speech-turn-text">{selected.note}</p>}
    {remote && preset && <VoiceAudition key={`${preset.id}:${value}`} service={preset} voice={remote} expanded={preview} />}
    {preview && selected?.reference && <SpeechAudio key={selected.reference.id} kind="reference" id={selected.reference.id} label={`${label}参考录音`} autoPlay />}
  </div>
}
