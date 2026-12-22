import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { AudioLines, Download, Trash2 } from 'lucide-react'
import { isDrama3Model, speechConnection, type SpeechPreset, speechInputLimit, type SpeechCastMember, type SpeechClip, type SpeechDirectionDiagnostic, type SpeechJob, type SpeechSpeakerIds, type SpeechState, type SpeechTarget } from '@chatsupi/core/speech'
import type { GlobalConfiguration, SessionSettings } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { ModelOptions } from './ModelOptions'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

import './speech.css'

export function useReplySpeech(sessionId: string | undefined, report: (message: string) => void) {
  const [state, setState] = useState<(SpeechState & { sessionId: string }) | null>(null)
  const [play, setPlay] = useState<{ sessionId: string; id: string } | null>(null)
  const consumed = useCallback((id: string) => { setPlay((current) => current?.id === id ? null : current) }, [])
  useEffect(() => {
    setPlay(null)
    if (!sessionId) return
    let version = 0, active = true
    const refresh = async () => {
      const picked = ++version
      try {
        const state = await window.chatsupiSpeech.state(sessionId)
        if (active && version === picked) setState({ ...state, sessionId })
      } catch (error) { if (active && version === picked) report(error instanceof Error ? error.message : '读取语音状态失败。') }
    }
    const unsubscribe = window.chatsupiSpeech.subscribe((event) => {
      if (event.sessionId !== sessionId) return
      if (event.playId) setPlay({ sessionId, id: event.playId })
      void refresh()
    })
    void refresh()
    return () => { active = false; unsubscribe() }
  }, [sessionId, report])
  return useMemo(() => ({ clips: state?.sessionId === sessionId ? state?.clips ?? [] : [], jobs: state?.sessionId === sessionId ? state?.jobs ?? [] : [],
    playId: play?.sessionId === sessionId ? play?.id : undefined, consumed }), [state, sessionId, play, consumed])
}

function DirectionDetails({ diagnostic }: { diagnostic: SpeechDirectionDiagnostic }) {
  return <div className="grid gap-2">
    {diagnostic.phase === 'skipped' ? <div className="warning-box" role="alert">
      <strong>已跳过 {diagnostic.reasons.length} 条无法插入的表演指导</strong>
      <ul className="list-disc pl-5">{diagnostic.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    </div> : <p className="warning-box" role="alert"><strong>{diagnostic.phase === 'insertion' ? '表演指导插入失败' : '表演指导生成失败'}：</strong>{diagnostic.message}</p>}
    <details className="chat-sub-disclosure speech-spoken">
      <summary>查看指导模型的回复原文</summary>
      {diagnostic.rawReply ? <textarea aria-label="指导模型的回复原文" className="speech-raw-reply" readOnly rows={6} wrap="soft" value={diagnostic.rawReply} /> : <p className="hint">模型未返回文本。</p>}
    </details>
  </div>
}

export function SpeechAttachment({ clip, job, stale, sessionId, audio, remove, report, otherVersion }: {
  otherVersion?: boolean
  clip?: SpeechClip; job?: SpeechJob; stale: boolean; sessionId: string; audio?: ReactNode
  remove: (clipId: string) => void; report: (error: string) => void
}) {
  const [downloading, setDownloading] = useState(false)
  async function download(id: string) {
    setDownloading(true)
    try { await window.chatsupiSpeech.download(sessionId, id) }
    catch (error) { report(`无法下载语音：${error instanceof Error ? error.message : String(error)}`) }
    finally { setDownloading(false) }
  }
  return <div className="speech-attachment" data-testid="speech-attachment">
    <div className="speech-attachment-heading"><strong><AudioLines size={14} aria-hidden="true" />角色语音{otherVersion && ' · 其他回复版本'}</strong>
      {clip && <div className="flex items-center gap-1">
        <button type="button" className="icon-button" aria-label="下载语音" title="下载语音" disabled={downloading} onClick={() => void download(clip.id)}><Download size={14} aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label="删除语音" title="删除语音" onClick={() => remove(clip.id)}><Trash2 size={14} aria-hidden="true" /></button>
      </div>}
    </div>
    {job?.phase === 'failed' ? <>
      <p className="error-box" role="alert">{job.error}</p>
      {job.directionFailure && <DirectionDetails diagnostic={job.directionFailure} />}
    </> : job && <div className="speech-job">
      <span className="hint" role="status">{job.phase === 'queued' ? '语音已排队…' : job.phase === 'directing' ? '正在拟写表演指导…' : '正在合成语音…'}</span>
      <Button type="button" variant="secondary" size="sm" onClick={() => void window.chatsupiSpeech.cancel(sessionId, job.id).catch((error: Error) => report(error.message))}>取消生成语音</Button>
    </div>}
    {audio}
    {clip && <>
      {clip.directionFallback && <p className="hint">未能拟写表演指导，已用原台词合成。</p>}
      {clip.directionFailure && <DirectionDetails diagnostic={clip.directionFailure} />}
      {stale && <p className="hint">此音频与当前正文不一致，可以重新生成。</p>}

      <details className="chat-sub-disclosure speech-spoken"><summary>本次朗读的台词</summary><p>{clip.spokenText}</p></details>
    </>}
  </div>
}

export function SpeechDialog({ target, config, settings, replacing, close }: {
  target: SpeechTarget; config: GlobalConfiguration
  settings: SessionSettings; replacing: boolean; close: () => void
}) {
  const [text, setText] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState(''), [error, setError] = useState('')
  const initialText = useRef('')
  const { discard, confirmDialog } = useConfirm()
  const [directing, setDirecting] = useState(false), [directed, setDirected] = useState<string | null>(null)
  const directionRequest = useRef<string | null>(null)
  const [modelChoice, setModelChoice] = useState('')
  const [continuePerformance, setContinuePerformance] = useState(false)
  const [preset, setPreset] = useState<SpeechPreset>()
  const destination = speechConnection(preset)?.baseUrl, local = preset?.provider === 'local'
  const supportsContinuation = !!destination && local && isDrama3Model(preset.model)
  const [directionDiagnostic, setDirectionDiagnostic] = useState<SpeechDirectionDiagnostic | null>(null)
  const [cast, setCast] = useState<SpeechCastMember[]>([]), [speakerIds, setSpeakerIds] = useState<SpeechSpeakerIds>([])
  const defaultModelId = settings.speechDirectionModelProfileId ?? settings.modelProfileId
  const defaultModel = config.models.find(({ id }) => id === defaultModelId)
  const selectedModel = modelChoice ? config.models.find(({ id }) => id === modelChoice) : defaultModel
  const script = directed ?? text.trim(), lines = script.split('\n')
  const unconfirmed = cast.length ? lines.findIndex((line, index) => !!line.trim() && !speakerIds[index]) : -1
  const canDirect = !loading && !busy && !directing && !!selectedModel && !!text.trim() && text.trim().length <= speechInputLimit
  useEffect(() => {
    let active = true
    window.chatsupiSpeech.preview(target).then(({ text, cast, issue, preset }) => {
      if (active) { setPreset(preset); initialText.current = text; setText(text); setCast(cast); setIssue(issue ?? '') }
    }, (error: Error) => { if (active) setIssue(error.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      const id = directionRequest.current
      directionRequest.current = null
      if (id) void window.chatsupiSpeech.cancel(target.sessionId, id).catch(() => { /* 窗口退出时，主进程也会停止请求。 */ })
    }
  }, [target])
  const continuationHint = useId()
  async function draft() {
    const id = crypto.randomUUID()
    directionRequest.current = id
    setDirecting(true); setDirectionDiagnostic(null)
    try {
      const result = await window.chatsupiSpeech.direct(target, text, id, modelChoice || undefined)
      if (directionRequest.current !== id) return
      if (result.ok) {
        if (result.speakerIds) setSpeakerIds(result.speakerIds)
        if (local) setDirected(result.text)
        setDirectionDiagnostic(result.warning ?? null)
      } else setDirectionDiagnostic(result.failure)
    } catch (error) {
      if (directionRequest.current === id) setDirectionDiagnostic({ phase: 'generation', message: error instanceof Error ? error.message : '无法拟写表演指导。', rawReply: '' })
    } finally {
      if (directionRequest.current === id) { directionRequest.current = null; setDirecting(false) }
    }
  }
  async function submit() {
    setBusy(true); setError('')
    try {
      const firstLine = lines.findIndex((line) => !!line.trim())
      const assignments = cast.length ? script.trim().split('\n').map((_, index) => speakerIds[firstLine + index] ?? null) : undefined
      await window.chatsupiSpeech.generate(target, script, { speakerIds: assignments, continuePerformance: supportsContinuation && continuePerformance })
      close()
    }
    catch (error) { setError(error instanceof Error ? error.message : '无法生成语音。'); setBusy(false) }
  }
  const dirty = text !== initialText.current || directed !== null || !!modelChoice || continuePerformance || speakerIds.some(Boolean)
  const cancel = async () => {
    if (!busy && (!dirty || await discard('关闭后不会保留本次语音的台词、表演指导或说话人设置。'))) close()
  }
  return <><Dialog title="生成语音" onClose={() => void cancel()} footer={<>
    {error && <p className="error-box" role="alert">{error}</p>}
    {unconfirmed >= 0 && <p className="hint" role="status">第 {unconfirmed + 1} 行说话人未确认。</p>}
    <div className="app-dialog-actions"><Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
      <Button type="button" disabled={busy || directing || loading || !destination || unconfirmed >= 0 || !script.trim() || script.trim().length > speechInputLimit}
        onClick={() => void submit()}>{replacing ? '重新生成语音' : '生成语音'}</Button></div>
  </>}>
    <div className="speech-dialog-content">
      {!loading && <p className="hint wrap-anywhere">{destination ? <>{preset?.name} · {local ? '参考音频、逐字稿和下方台词' : preset?.provider === 'sovits' ? '服务端录音路径、参考文本和下方台词' : '音色 ID 和下方台词'}会发送到 <code>{destination}</code>。{preset?.provider === 'minimax' && '首次使用复刻音色会收取复刻费。'}修改台词不会改写消息。</> : '请在「角色语音」中选择已配置地址和模型的语音预设。'}</p>}
      {issue && <p className="warning-box" role="alert">{issue}</p>}
      {loading ? <p className="hint" role="status">正在提取台词…</p> : <>
        <label>待朗读的台词<textarea rows={7} value={text} disabled={busy || directing} onChange={(event) => { setText(event.target.value); setDirected(null); setSpeakerIds([]); setError('') }} placeholder="未检测到引号台词时，可以手动填写。" /></label>
        {(local || cast.length > 0) && <div className="grid gap-2">
          <label>本次表演指导模型<select value={modelChoice} disabled={busy || directing} onChange={(event) => { setModelChoice(event.target.value); setError('') }}>
            <option value="">跟随会话设置 · {defaultModel?.name ?? '指导模型已删除'}</option>
            <ModelOptions config={config} />
          </select></label>
          {!selectedModel && <p className="warning-box" role="status">表演指导模型已不存在，请选择其他模型。</p>}
          <div><Button type="button" variant="secondary" disabled={!canDirect} onClick={() => void draft()}>
            {!local ? '匹配台词说话人' : directing ? '正在拟写表演指导…' : directed === null ? '拟写表演指导' : '重新拟写表演指导'}
          </Button></div>
          {directionDiagnostic && <DirectionDetails diagnostic={directionDiagnostic} />}
          <p className="hint">拟写时，将本次回复正文、待朗读台词和会话中启用的角色设定发送给所选指导模型。{cast.length ? '同时发送说话人名称和别名。' : ''}不发送参考音频或聊天历史。更换模型不会改写已有预览。</p>
          {directed !== null && <>
            {!cast.length && <label>带表演指导的台词<textarea rows={7} value={directed} disabled={busy || directing} onChange={(event) => setDirected(event.target.value)} /></label>}
            <div><button type="button" className="text-button" disabled={busy || directing} onClick={() => setDirected(null)}>不用表演指导</button></div>
          </>}
        </div>}
        {!!cast.length && !!script.trim() && <fieldset disabled={busy || directing} className="speech-dialog-cast">
          <legend>说话人分配</legend>
          {unconfirmed >= 0 && <p className="hint">可以让指导模型先匹配，也可以手动选说话人。</p>}
          {lines.map((line, index) => (line.trim() || directed !== null && !!speakerIds[index]) && <div key={index} className="speech-cast-entry grid gap-2">
            <label>第 {index + 1} 行说话人<select value={speakerIds[index] ?? ''} onChange={(event) => {
              const id = event.target.value || null
              setSpeakerIds((current) => lines.map((_, i) => i === index ? id : current[i] ?? null))
            }}><option value="">未确认</option>{cast.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
            {directed === null ? <p className="speech-turn-text">{line}</p> : <label>第 {index + 1} 行带表演指导的台词<input value={line}
              onChange={(event) => setDirected(lines.map((old, i) => i === index ? event.target.value : old).join('\n'))} /></label>}
          </div>)}
        </fieldset>}
        {supportsContinuation && <div className="grid gap-1">
          <label className="check-label"><input type="checkbox" disabled={busy || directing} checked={continuePerformance}
            aria-describedby={continuationHint} onChange={(event) => setContinuePerformance(event.target.checked)} />延续上一段表演</label>
          <p id={continuationHint} className="hint">仅本次有效。同一说话人的长对白由 Drama 3 连续合成，换人不继承。</p>
        </div>}
        {script.trim().length > speechInputLimit && <p className="warning-box">本次台词最多 {speechInputLimit} 字符，请删减后再生成。</p>}
        {replacing && <p className="hint">新音频生成成功后替换这一版本的旧音频。</p>}
      </>}
    </div>
  </Dialog>{confirmDialog}</>
}
