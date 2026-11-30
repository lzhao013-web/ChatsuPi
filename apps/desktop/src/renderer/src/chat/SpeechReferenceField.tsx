import { useLayoutEffect, useRef, useState } from 'react'
import type { SpeechReference } from '@chatsupi/core/speech'
import { Button } from '../components/ui/button'
import { FileInputButton } from '../components/ui/file-input-button'
import { decodeSpeechReference, SpeechAudio } from './SpeechAudio'

export function SpeechReferenceField({ label, value, change }: { label: string; value: SpeechReference | null; change: (value: SpeechReference | null) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const reference = value
  const onChange = useRef<typeof change | null>(change)
  useLayoutEffect(() => { onChange.current = change; return () => { onChange.current = null } }, [change])
  async function pick(file: File) {
    setBusy(true); setError('')
    try {
      const imported = await window.chatsupiSpeech.importReference(file.name, await decodeSpeechReference(file))
      onChange.current?.(imported)
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '参考音频导入失败。') }
    finally { setBusy(false) }
  }
  return <div className="mt-3 grid gap-2">
    <div><FileInputButton label={label} buttonLabel={`${reference ? '更换' : '导入'}${label}`} accept=".mp3,.wav,audio/mpeg,audio/wav"
      disabled={busy} onFile={(file) => void pick(file)} /></div>
    <p className="hint">MP3 或 WAV，最长 30 秒。建议只录一人说话，尽量无背景音乐。</p>
    {busy && <p className="hint" role="status">正在导入参考音频…</p>}
    {error && <p className="error-box" role="alert">{error}</p>}
    {reference && <div className="speech-attachment">
      <div className="speech-attachment-heading"><span className="truncate" title={reference.name}>{reference.name}</span>
        <Button type="button" variant="quiet" disabled={busy} onClick={() => onChange.current?.(null)}>移除引用</Button></div>
      <SpeechAudio key={reference.id} kind="reference" id={reference.id} label="试听参考音频" />
    </div>}
  </div>
}
