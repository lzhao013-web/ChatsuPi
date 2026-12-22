import { useEffect, useRef, useState } from 'react'
import { cloneVoiceId, type SpeechReference, type VoicePreset } from '@chatsupi/core/speech'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { SettingSelect } from '../../components/ui/settings'
import { SpeechReferenceField } from '../SpeechReferenceField'

export function MiniMaxClone({ voices, created, close }: { voices: VoicePreset[]; created: (id: string) => void; close: () => void }) {
  const { ask, discard, confirmDialog } = useConfirm()
  const [reference, setReference] = useState<SpeechReference | null>(null), [voiceId, setVoiceId] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const request = useRef<string | null>(null)
  const sources = voices.filter(v => v.reference)
  const parsed = cloneVoiceId.safeParse(voiceId)
  const issue = !parsed.success ? parsed.error.issues[0].message : voices.some(v => v.remote?.provider === 'minimax' && v.remote.voiceId === parsed.data) ? '音色库已有这个 ID，请换一个。' : ''
  useEffect(() => () => {
    if (request.current) void window.chatsupiSpeech.cancelVoiceRequest(request.current)
    request.current = null
  }, [])
  async function leave() {
    if (busy) {
      if (await ask({ title: '停止等待复刻结果？', description: '停止不能撤回已上传的录音。MiniMax 可能已经创建音色，请先核对结果再重试。', confirmLabel: '停止等待' }) && request.current) {
        const id = request.current
        request.current = null; setBusy(false); setError('已停止等待，复刻结果未知。')
        void window.chatsupiSpeech.cancelVoiceRequest(id)
      }
    } else if ((!reference && !voiceId) || await discard('关闭后将丢弃本次填写的音色 ID 和录音选择，不会删除云端音色。')) close()
  }
  async function submit() {
    if (!reference || !parsed.success || issue || busy) return
    const voiceId = parsed.data
    const approved = await ask({ title: '上传录音到 MiniMax？', tone: 'primary', confirmLabel: '确认上传并复刻',
      description: `将「${reference.name}」的音频上传至 api.minimax.cn，在当前账号创建「${voiceId}」。不发送逐字稿。请确认你有权复刻这个声音。`,
      impact: '不会自动试听。7 天内未正式合成，MiniMax 会删除该音色。放弃全局设置不会撤回上传或删除云端音色。',
      warning: '首次正式合成会收取复刻费，包括生成试听、手动配音、自动配音和工具合成。' })
    if (!approved) return
    const id = crypto.randomUUID(); request.current = id
    setBusy(true); setError('')
    try {
      await window.chatsupiSpeech.cloneMiniMax(id, { referenceId: reference.id, voiceId })
      if (request.current === id) { request.current = null; created(voiceId) }
    } catch (e) {
      if (request.current === id) { request.current = null; setBusy(false); setError((e as Error).message) }
    }
  }
  return <Dialog title="MiniMax · 复刻音色" className="context-compact-dialog" onClose={() => void leave()} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" onClick={() => void leave()}>{busy ? '停止等待' : '取消'}</Button>
    <Button type="button" disabled={busy || !reference || !!issue} onClick={() => void submit()}>上传并复刻</Button>
  </div>}>
    {busy && <p className="hint" role="status">正在上传录音并复刻音色…</p>}
    {error && <p className="error-box" role="alert">{error} 若已发出请求，请先核对云端结果再重试。</p>}
    <fieldset className="grid min-w-0 gap-3" disabled={busy}>
      <p className="hint">需要已认证的 MiniMax 账号和 10 至 30 秒的录音。只在确认后上传，首次合成会收取复刻费。</p>
      <label>新音色 ID<input maxLength={256} spellCheck={false} value={voiceId} placeholder="例如 Station_123" onChange={e => setVoiceId(e.target.value)} /></label>
      {issue && <p className="hint">{issue}</p>}
      {!!sources.length && <label>使用音色库录音<SettingSelect value={sources.some(v => v.reference?.id === reference?.id) ? reference?.id : ''} onChange={e => setReference(sources.find(v => v.reference?.id === e.target.value)?.reference ?? null)}>
        <option value="">选择已有录音</option>{sources.map(v => <option key={v.id} value={v.reference!.id}>{v.name} · {v.reference!.name}</option>)}
      </SettingSelect></label>}
      <SpeechReferenceField label="参考音频" value={reference} change={setReference} />
    </fieldset>
    {confirmDialog}
  </Dialog>
}
