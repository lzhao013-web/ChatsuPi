import { useEffect, useRef, useState } from 'react'
import { type RemoteVoice, type SpeechPreset } from '@chatsupi/core/speech'
import { Button } from '../../components/ui/button'

export function VoiceAudition({ service, voice, expanded = true }: { service: SpeechPreset; voice: RemoteVoice; expanded?: boolean }) {
  const task = useRef<string | null>(null), media = useRef('')
  const [url, setUrl] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => () => {
    if (media.current) URL.revokeObjectURL(media.current)
    if (task.current) { void window.chatsupiSpeech.cancelVoiceRequest(task.current); task.current = null }
  }, [])
  async function audition() {
    const id = crypto.randomUUID(); task.current = id
    setBusy(true); setError('')
    try {
      const data = await window.chatsupiSpeech.audition(id, service, voice)
      if (task.current !== id) return
      if (media.current) URL.revokeObjectURL(media.current)
      media.current = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }))
      setUrl(media.current)
    } catch (e) { if (task.current === id) setError((e as Error).message) }
    finally { if (task.current === id) { task.current = null; setBusy(false) } }
  }
  if (!expanded && !busy && !error) return null
  return <div className="grid gap-2">
    {(expanded || busy) && <>
      <div>{busy ? <Button variant="secondary" onClick={() => { const id = task.current; if (id) { task.current = null; setBusy(false); void window.chatsupiSpeech.cancelVoiceRequest(id) } }}>取消试听</Button>
        : <Button variant="secondary" onClick={() => void audition()}>生成试听</Button>}</div>
      <p className="hint">朗读「你好，这是我的声音。」使用「{service.name}」{service.provider !== 'sovits' && '，可能计费'}。{service.provider === 'minimax' && '试听也会正式合成，首次使用复刻音色可能收取复刻费。'}</p>
    </>}
    {expanded && url && <audio controls className="speech-player" aria-label="播放试听" src={url} />}
    {error && <p className="error-box" role="alert">{error}</p>}
  </div>
}
