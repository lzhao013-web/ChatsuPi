import { createContext, useContext } from 'react'
import { voiceMatches, speechProviders, type SpeechConnection, type VoicePreset } from '@chatsupi/core/speech'
import { SpeechAudio } from './SpeechAudio'

export const VoiceLibraryOptions = createContext<{ voices: VoicePreset[]; connection?: SpeechConnection }>({ voices: [] })

export function VoicePicker({ label, value, change }: { label: string; value: string | null; change: (id: string | null) => void }) {
  const { voices, connection } = useContext(VoiceLibraryOptions)
  const available = voices.filter(v => !connection || voiceMatches(v.remote, connection))
  const selected = voices.find(({ id }) => id === value)
  return <div className="grid gap-2 mt-3">
    <label>{label}<select value={value ?? ''} onChange={(event) => change(event.target.value || null)}>
      <option value="">未选择音色</option>
      {value && !selected && <option value={value} disabled>音色已不存在</option>}
      {selected && !available.includes(selected) && <option disabled value={value!}>{selected.name}（不属于当前服务）</option>}
      {available.map(({ id, name, reference, transcript, remote }) => <option key={id} value={id}>{name}{remote ? ` · ${speechProviders[remote.provider]}` : !reference || !transcript ? '（未配齐）' : ''}</option>)}
    </select></label>
    {selected?.note && <p className="hint speech-turn-text">{selected.note}</p>}
    {selected?.reference && <SpeechAudio key={selected.reference.id} kind="reference" id={selected.reference.id} label={`试听${label}`} />}
  </div>
}
