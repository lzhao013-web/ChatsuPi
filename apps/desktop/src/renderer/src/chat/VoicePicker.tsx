import { createContext, useContext } from 'react'
import type { VoicePreset } from '@chatsupi/core/speech'
import { SpeechAudio } from './SpeechAudio'

export const VoiceLibraryOptions = createContext<VoicePreset[]>([])

export function VoicePicker({ label, value, change }: { label: string; value: string | null; change: (id: string | null) => void }) {
  const voices = useContext(VoiceLibraryOptions)
  const selected = voices.find(({ id }) => id === value)
  return <div className="grid gap-2 mt-3">
    <label>{label}<select value={value ?? ''} onChange={(event) => change(event.target.value || null)}>
      <option value="">未选择音色</option>
      {value && !selected && <option value={value} disabled>音色已不存在</option>}
      {voices.map(({ id, name, reference, transcript }) => <option key={id} value={id}>{name}{!reference || !transcript ? '（未配齐）' : ''}</option>)}
    </select></label>
    {selected?.note && <p className="hint speech-turn-text">{selected.note}</p>}
    {selected?.reference && <SpeechAudio key={selected.reference.id} kind="reference" id={selected.reference.id} label={`试听${label}`} />}
  </div>
}
