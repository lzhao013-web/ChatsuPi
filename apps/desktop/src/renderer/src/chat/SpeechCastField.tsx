import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { maxAdditionalSpeechSpeakers, type SpeechSpeaker } from '@chatsupi/core/speech'
import { Button } from '../components/ui/button'
import { VoicePicker } from './VoicePicker'

export function SpeechCastField({ label, presetId, speakers, change }: { label: string; presetId: unknown; speakers: SpeechSpeaker[]; change: (speakers: SpeechSpeaker[]) => void }) {
  const [added, setAdded] = useState<string>()
  const patch = (id: string, value: Partial<SpeechSpeaker>) => change(speakers.map((speaker) => speaker.id === id ? { ...speaker, ...value } : speaker))
  return <fieldset className="mt-2 grid gap-2 min-w-0">
    <legend className="sr-only">{label}</legend>
    <p className="hint">主说话人使用实体名称。添加其他说话人后，每行台词都要确认说话人。</p>
    {speakers.map((speaker, index) => <details key={speaker.id} className="speech-cast-entry" open={speaker.id === added || undefined}>
      <summary>{speaker.name || `说话人 ${index + 1}`}</summary>
      <div className="grid gap-2 mt-2">
        <label>说话人名称<input maxLength={120} value={speaker.name} onChange={(event) => patch(speaker.id, { name: event.target.value })} /></label>
        <label>说话人别名（可选）<input maxLength={240} value={speaker.aliases} onChange={(event) => patch(speaker.id, { aliases: event.target.value })} /></label>
        <VoicePicker label="说话人音色" presetId={presetId} value={speaker.voiceId} change={(voiceId) => patch(speaker.id, { voiceId })} />
        <div><Button type="button" variant="quiet" onClick={() => change(speakers.filter(({ id }) => id !== speaker.id))}><Trash2 size={14} aria-hidden="true" />移除说话人</Button></div>
      </div>
    </details>)}
    <div><Button type="button" variant="secondary" disabled={speakers.length >= maxAdditionalSpeechSpeakers} onClick={() => {
      const id = crypto.randomUUID()
      setAdded(id)
      change([...speakers, { id, name: `说话人 ${speakers.length + 1}`, aliases: '', voiceId: null }])
    }}><Plus size={14} aria-hidden="true" />添加说话人</Button></div>
  </fieldset>
}
