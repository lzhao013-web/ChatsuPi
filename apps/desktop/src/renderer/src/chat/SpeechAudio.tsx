import { useEffect, useRef, useState } from 'react'
import { Pause, Play, SlidersHorizontal } from 'lucide-react'
import { IconButton } from '../components/ui/button'
import { speechAudioLimit, speechRate, speechReferenceSeconds } from '@chatsupi/core/speech'

export async function decodeSpeechReference(file: File): Promise<ArrayBuffer> {
  if (!/\.(mp3|wav)$/i.test(file.name) || !file.size || file.size > speechAudioLimit) throw new Error('请选择不超过 16 MiB 的 MP3 或 WAV 文件。')
  const context = new OfflineAudioContext(1, 1, speechRate)
  const input = await file.arrayBuffer()
  let decoded: AudioBuffer
  try { decoded = await context.decodeAudioData(input) }
  catch { throw new Error('无法解码参考音频，请选择完整的 MP3 或 WAV 文件。') }
  if (decoded.duration > speechReferenceSeconds) throw new Error('参考音频不能超过 30 秒，请先裁剪并使用对应片段的逐字稿。')
  const wav = new ArrayBuffer(44 + decoded.length * 2), view = new DataView(wav)
  const label = (position: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(position + i, value.charCodeAt(i))
  }
  label(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true); label(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, speechRate, true); view.setUint32(28, speechRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  label(36, 'data'); view.setUint32(40, decoded.length * 2, true)
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
  for (let i = 0; i < decoded.length; i++) {
    const mixed = channels.reduce((sum, samples) => sum + samples[i], 0) / channels.length
    const sample = Math.min(1, Math.max(-1, mixed))
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
  }
  return wav
}

let playing: HTMLAudioElement | null = null

function playbackTime(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function SpeechAudio({ kind, id, label, autoPlay = false, consumed, compact = false }: {
  kind: 'reference' | 'clip' | 'asset'; id: string; label: string; autoPlay?: boolean; consumed?: (id?: string) => void; compact?: boolean
}) {
  const player = useRef<HTMLAudioElement>(null)
  const [error, setError] = useState('')
  const [full, setFull] = useState(false)
  const [active, setActive] = useState(false)
  const [duration, setDuration] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!compact) return
    const audio = player.current!
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      audio.preload = 'metadata'
      observer.disconnect()
    })
    observer.observe(audio.parentElement!)
    return () => observer.disconnect()
  }, [compact, id])
  useEffect(() => {
    const audio = player.current!
    return () => {
      audio.pause()
      if (playing === audio) playing = null
    }
  }, [])
  useEffect(() => {
    if (!autoPlay) return
    const audio = player.current!
    if (document.visibilityState !== 'visible' || (consumed && playing && !playing.paused)) {
      consumed?.()
      return
    }
    void audio.play().catch((error: DOMException) => {
      if (audio.isConnected && error.name !== 'AbortError') setError('未能自动播放，请手动点击播放。')
      consumed?.(id)
    })
    return () => {
      if (consumed) { audio.pause(); consumed(id) }
    }
  }, [autoPlay, consumed, id])
  function toggle() {
    const audio = player.current!
    if (!audio.paused) audio.pause()
    else void audio.play().catch((error: DOMException) => {
      if (audio.isConnected && error.name !== 'AbortError') setError('无法读取或播放本地音频。')
    })
  }
  const audio = <audio ref={player} controls={!compact || full} preload="none" controlsList="nodownload" aria-label={label}
      src={`chatsupi-audio://local/${kind}/${id}.wav`} className="speech-player"
      onDurationChange={compact ? e => setDuration(Math.ceil(e.currentTarget.duration)) : undefined}
      onTimeUpdate={compact ? e => setElapsed(Math.floor(e.currentTarget.currentTime)) : undefined}
      onEnded={() => { if (autoPlay) consumed?.(id) }}
      onPause={event => {
        if (compact) setActive(false)
        if (autoPlay && !event.currentTarget.ended) consumed?.()
      }}
      onPlay={(event) => {
        const audio = event.currentTarget
        if (!autoPlay) consumed?.()
        if (playing !== audio) playing?.pause()
        playing = audio
        if (compact) setActive(true)
        setError('')
      }} onError={() => { if (autoPlay) consumed?.(id); setActive(false); setError('无法读取或播放本地音频。') }} />
  const action = active ? '暂停语音' : '播放语音'
  const controls = full ? '收起播放控件' : '更多播放控件'
  return <>
    {compact ? <div className="compact-audio" role="group" aria-label={label}>
      {!full && <button type="button" className="compact-audio-play" aria-label={action} title={label} onClick={toggle}>
        {active ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
        {duration > 0 && Number.isFinite(duration) ? playbackTime(active ? elapsed : duration) : '语音'}
      </button>}
      {audio}
      <IconButton aria-label={controls} title={controls} aria-expanded={full} onClick={() => setFull(!full)}><SlidersHorizontal size={13} aria-hidden="true" /></IconButton>
    </div> : audio}
    {error && <p className="hint" role="status">{error}</p>}
  </>
}
