import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { speechProviders, type SpeechPreset, type VoicePage, type VoiceQuery } from '@chatsupi/core/speech'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { ResourceItem } from '../../components/ui/settings'

const groups = { voice_cloning: '复刻音色', voice_generation: '设计音色', system: '系统音色' }
type Group = keyof typeof groups
export function VoiceDirectory({ preset, current, choose }: { preset: SpeechPreset; current: string; choose: (id: string, name: string) => void }) {
  const active = useRef<string | null>(null)
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [group, setGroup] = useState<Group>('voice_cloning'), [filter, setFilter] = useState('')
  const [page, setPage] = useState<VoicePage>({ voices: [] })
  const mini = preset.provider === 'minimax'
  function cancel() {
    const id = active.current
    active.current = null
    if (id) void window.chatsupiSpeech.cancelVoiceRequest(id)
  }
  useEffect(() => cancel, [])
  function close() { cancel(); setOpen(false) }
  async function load({ group = 'voice_cloning', cursor }: VoiceQuery = {}) {
    cancel()
    const id = crypto.randomUUID(); active.current = id
    setBusy(true); setError(''); setOpen(true)
    if (!cursor) { setGroup(group); setFilter(''); setPage({ voices: [] }) }
    try {
      const result = await window.chatsupiSpeech.listVoices(id, preset, { group: mini ? group : undefined, cursor })
      if (active.current !== id) return
      const all = cursor ? [...page.voices, ...result.voices] : result.voices
      setPage({ voices: [...new Map(all.map(v => [v.id, v])).values()], next: result.next })
    } catch (e) { if (active.current === id) setError((e as Error).message) }
    finally { if (active.current === id) { active.current = null; setBusy(false) } }
  }
  const matches = page.voices.filter(v => `${v.name} ${v.id}`.toLowerCase().includes(filter.trim().toLowerCase()))
  return <>
    <Button type="button" variant="secondary" onClick={() => void load()}>获取音色列表</Button>
    {open && <Dialog title={`${speechProviders[preset.provider]} · 音色列表`} className="context-compact-dialog" closeLabel="关闭音色列表" closeOnBackdrop onClose={close}>
      <div className="grid gap-2 min-w-0">
        {mini && <><div className="settings-inline-actions">{(Object.keys(groups) as Group[]).map(g => <Button key={g} type="button" variant={group === g ? 'secondary' : 'quiet'} aria-pressed={group === g} onClick={() => void load({ group: g })}>{groups[g]}</Button>)}</div>
          {group !== 'system' && <p className="hint">首次正式合成后才会出现在列表中。未显示时，可返回手填音色 ID。</p>}</>}
        {!!page.voices.length && <label className="ui-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="搜索音色" placeholder="搜索已加载的名称或 ID" value={filter} onChange={e => setFilter(e.target.value)} /></label>}
        {!busy && !error && !matches.length && <p role="status" className="hint">{filter ? '已加载的音色中没有匹配项。' : '此列表暂时没有音色。'}</p>}
        {matches.map(v => <ResourceItem key={v.id} aria-current={current === v.id} onClick={() => { choose(v.id, v.name); close() }}>
          <strong className="wrap-anywhere">{v.name}</strong>{v.id !== v.name && <small className="wrap-anywhere">{v.id}</small>}
        </ResourceItem>)}
        {busy && <p className="hint" role="status">正在获取音色列表…</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
        {!busy && (error || page.next) && <Button type="button" variant="secondary" onClick={() => void load({ group, cursor: page.next })}>{error ? '重新获取' : '加载更多'}</Button>}
      </div>
    </Dialog>}
  </>
}
