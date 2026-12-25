import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { AudioLines, Download, Trash2 } from 'lucide-react'
import { moduleOwner, type EntityTarget, type SceneTarget, type SettingsTarget } from './settings-targets'
import { isDrama3Model, speechModuleId, speechConnection, speechProviders, speechCapabilities, speechEmotions, speechInputLimit, type SpeechPreset, type SpeechPreview, type SpeechClip, type SpeechDirectionDiagnostic, type SpeechJob, type SpeechSpeakerIds, type SpeechState, type SpeechTarget } from '@chatsupi/core/speech'
import { SettingSelect } from '../components/ui/settings'
import { keepSpeakers } from './speech-lines'
import type { GlobalConfiguration, SessionSettings } from '@chatsupi/core/configuration'
import { Button, IconButton } from '../components/ui/button'
import { ModelOptions } from './ModelOptions'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

import './speech.css'

const noClips: SpeechClip[] = [], noJobs: SpeechJob[] = []

export function useReplySpeech(sessionId: string | undefined, report: (message: string) => void) {
  const [state, setState] = useState<(SpeechState & { sessionId: string }) | null>(null)
  const [queue, setQueue] = useState<{ id: string; ready: boolean }[]>([])
  const consumed = useCallback((id?: string) => {
    setQueue(current => id ? current.filter(item => item.id !== id) : [])
  }, [])
  useEffect(() => {
    setQueue([])
    if (!sessionId) return
    let version = 0, active = true
    const refresh = async () => {
      const picked = ++version
      try {
        const state = await window.chatsupiSpeech.state(sessionId)
        if (!active || version !== picked) return
        setState({ ...state, sessionId })
        setQueue(current => current.filter(({ id, ready }) => ready
          ? state.clips.some(clip => clip.id === id)
          : state.jobs.some(job => job.id === id && job.phase !== 'failed')))
      } catch (error) { if (active && version === picked) report(error instanceof Error ? error.message : '读取语音状态失败。') }
    }
    const unsubscribe = window.chatsupiSpeech.subscribe((event) => {
      if (event.sessionId !== sessionId) return
      // 按任务进入队列的顺序播放。切换会话或手动播放后，迟到的结果只保存。
      const { pendingPlayId, playId } = event
      if (pendingPlayId) setQueue(current => [...current, { id: pendingPlayId, ready: false }])
      if (playId) setQueue(current => current.map(item => item.id === playId ? { ...item, ready: true } : item))
      void refresh()
    })
    void refresh()
    return () => { active = false; unsubscribe() }
  }, [sessionId, report])
  return useMemo(() => ({ clips: state?.sessionId === sessionId && state?.clips.length ? state.clips : noClips,
    jobs: state?.sessionId === sessionId && state?.jobs.length ? state.jobs : noJobs,
    queue: state?.sessionId === sessionId ? queue : [], consumed }), [state, sessionId, queue, consumed])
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

type SpeechActions = { sessionId: string; remove: (clipId: string) => void; report: (error: string) => void }

export function SpeechClipNotices({ clip, stale }: { clip: SpeechClip; stale: boolean }) {
  return <>
    {clip.directionFallback && <p className="hint">未能拟写表演指导，已用原台词合成。</p>}
    {clip.directionFailure && <DirectionDetails diagnostic={clip.directionFailure} />}
    {stale && <p className="hint">此音频与当前正文不一致，可以重新生成。</p>}
  </>
}

export function SpeechClipActions({ clip, sessionId, remove, report }: SpeechActions & { clip: SpeechClip }) {
  const [downloading, setDownloading] = useState(false)
  async function download(id: string) {
    setDownloading(true)
    try { await window.chatsupiSpeech.download(sessionId, id) }
    catch (error) { report(`无法下载语音：${error instanceof Error ? error.message : String(error)}`) }
    finally { setDownloading(false) }
  }
  return <div className="flex items-center gap-1">
    <IconButton aria-label="下载语音" title="下载语音" disabled={downloading} onClick={() => void download(clip.id)}><Download size={14} aria-hidden="true" /></IconButton>
    <IconButton tone="danger" aria-label="删除语音" title="删除语音" onClick={() => remove(clip.id)}><Trash2 size={14} aria-hidden="true" /></IconButton>
  </div>
}

export function SpeechTask({ job, sessionId, report, showSource = false, openSpeech }: Pick<SpeechActions, 'sessionId' | 'report'> & { job: SpeechJob; showSource?: boolean; openSpeech?: () => void }) {
  const source = job.source === 'automatic' ? '自动配音' : '手动配音'
  if (job.phase === 'failed') return <>
    <p className={job.uncertain ? 'warning-box' : 'error-box'} role="alert">{showSource && `${source}${job.uncertain ? '' : '失败'}：`}{job.error}</p>
    {job.directionFailure && <DirectionDetails diagnostic={job.directionFailure} />}
    {openSpeech && <div><Button size="sm" variant="secondary" onClick={openSpeech}>修改后重试</Button></div>}
  </>
  return <div className="speech-job">
    <span className="hint" role="status">{showSource && `${source} · `}{job.phase === 'queued' ? '语音已排队…' : job.phase === 'directing' ? '正在拟写表演指导…' : '正在合成语音…'}</span>
    <Button type="button" variant="secondary" size="sm" onClick={() => void window.chatsupiSpeech.cancel(sessionId, job.id).catch((error: Error) => report(error.message))}>取消生成语音</Button>
    {job.phase !== 'queued' && <p className="hint">取消不会撤回已提交的请求，仍可能计费。</p>}
  </div>
}

export function SpeechAttachment({ clip, job, stale, sessionId, audio, remove, report, otherVersion, openSpeech }: SpeechActions & {
  openSpeech?: () => void; otherVersion?: boolean; clip?: SpeechClip; job?: SpeechJob; stale: boolean; audio?: ReactNode
}) {
  return <div className="speech-attachment" data-testid="speech-attachment">
    <div className="speech-attachment-heading"><strong><AudioLines size={14} aria-hidden="true" />角色语音{otherVersion && ' · 其他回复版本'}</strong>
      {clip && <SpeechClipActions {...{ clip, sessionId, remove, report }} />}
    </div>
    {job && <SpeechTask {...{ job, sessionId, report, openSpeech }} />}
    {audio}
    {clip && <>
      <SpeechClipNotices {...{ clip, stale }} />
      <details className="chat-sub-disclosure speech-spoken"><summary>本次朗读的台词</summary><p>{clip.spokenText}</p></details>
    </>}
  </div>
}

type SpeechDialogProps = {
  target: SpeechTarget; config: GlobalConfiguration
  settings: SessionSettings; replacing: boolean; close: () => void
  source?: EntityTarget | SceneTarget; openSettings: (target: SettingsTarget) => void
}

export function SpeechDialog(props: SpeechDialogProps) {
  const [preview, setPreview] = useState<SpeechPreview>(), [error, setError] = useState('')
  useEffect(() => {
    let active = true
    window.chatsupiSpeech.preview(props.target).then(data => { if (active) setPreview(data) }, (e: Error) => { if (active) setError(e.message) })
    return () => { active = false }
  }, [props.target])
  if (!preview) return <Dialog title="生成语音" onClose={props.close}>
    {error ? <><p className="error-box" role="alert">{error}</p>
      {props.source && <Button variant="secondary" onClick={() => props.openSettings(props.source!)}>配置{moduleOwner(props.source)}模块</Button>}
    </> : <p className="hint" role="status">正在提取台词…</p>}
  </Dialog>
  return <SpeechEditor {...props} preview={preview} />
}

type Passage = { text: string; directed: string | null; speakerIds: SpeechSpeakerIds; diagnostic?: SpeechDirectionDiagnostic }
function initialPassage(text: string, retry?: SpeechPreview['retry']): Passage {
  return { text: retry?.options.original ?? retry?.text ?? text, directed: retry?.options.original ? retry.text : null, speakerIds: retry?.options.speakerIds ?? [] }
}

function SpeechServiceDetails({ preset, destination }: { preset: SpeechPreset; destination: string }) {
  const caps = speechCapabilities(preset)
  const numbers = (['speed', 'volume', 'pitch'] as const).flatMap(key => preset[key] === undefined ? [] : [`${caps[key]?.label} ${preset[key]}`])
  const params = [...numbers, preset.emotion && speechEmotions[preset.emotion], preset.language && caps.languages?.[preset.language]].filter(Boolean)
  return <details className="chat-sub-disclosure wrap-anywhere"><summary>{preset.name} · 服务详情</summary>
    <p>{speechProviders[preset.provider]} · {preset.model}</p><code>{destination}</code>
    {params.length > 0 && <p>{params.join(' · ')}</p>}
    {preset.instructions && <p className="whitespace-pre-wrap">朗读指令：{preset.instructions}</p>}
    {preset.provider === 'compatible' && preset.extra && <p>额外参数：{preset.extra}</p>}
  </details>
}

function SpeechEditor({ target, config, settings, replacing, close, preview, source: moduleSource, openSettings }: SpeechDialogProps & { preview: SpeechPreview }) {
  const { preset, voices, speakers, retry, issue } = preview
  const destination = speechConnection(preset)?.baseUrl, local = preset?.provider === 'local'
  const supportsContinuation = !!destination && local && isDrama3Model(preset.model)
  const multi = speakers.length > 1
  const { discard, confirmDialog } = useConfirm()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [directing, setDirecting] = useState(false)
  const directionRequest = useRef<string | null>(null)
  const [modelChoice, setModelChoice] = useState(retry?.options.modelProfileId ?? '')
  const [continuePerformance, setContinuePerformance] = useState(retry?.options.continuePerformance ?? false)
  const [voiceIds, setVoiceIds] = useState<Record<string, string>>(retry?.options.voiceIds ?? {})
  const [source, setSource] = useState<'dialogue' | 'full'>(retry?.options.full ? 'full' : 'dialogue')
  const [initial] = useState(() => ({ dialogue: initialPassage(preview.text, !retry?.options.full ? retry : undefined), full: initialPassage(preview.fullText, retry?.options.full ? retry : undefined) }))
  const [passages, setPassages] = useState(initial)
  const { text, directed, speakerIds, diagnostic: directionDiagnostic } = passages[source]
  const update = (change: Partial<Passage>) => {
    setPassages(prev => ({ ...prev, [source]: { ...prev[source], ...change } })); setError('')
  }
  const defaultModelId = settings.speechDirectionModelProfileId ?? settings.modelProfileId
  const defaultModel = config.models.find(({ id }) => id === defaultModelId)
  const selectedModel = modelChoice ? config.models.find(({ id }) => id === modelChoice) : defaultModel
  const script = directed ?? text.trim(), lines = script.split('\n')
  const unconfirmed = multi ? lines.findIndex((line, index) => !!line.trim() && !speakerIds[index]) : -1
  const canDirect = !busy && !directing && !!selectedModel && !!text.trim() && text.trim().length <= speechInputLimit
  const chosen = speakers.map(s => {
    const id = voiceIds[s.id] ?? s.voiceId
    const selected = voices.find(v => v.id === id)
    const problem = !id ? `请为「${s.name}」选择音色。` : !selected ? `「${s.name}」的音色已移除或与预设不匹配。` : selected.issue
    return { ...s, voiceId: id, selected, problem }
  })
  const used = new Set(speakerIds.filter((_, i) => lines[i]?.trim()))
  const invalidVoice = chosen.find(s => s.problem && (!multi || used.has(s.id)))
  const voiceError = invalidVoice?.problem
  const missing = multi && [...used].some(id => id && !speakers.some(s => s.id === id))
  useEffect(() => {
    return () => {
      const id = directionRequest.current
      directionRequest.current = null
      if (id) void window.chatsupiSpeech.cancel(target.sessionId, id).catch(() => { /* 窗口退出时，主进程也会停止请求。 */ })
    }
  }, [target])
  const continuationHint = useId()
  async function draft() {
    const id = crypto.randomUUID()
    directionRequest.current = id
    setDirecting(true); update({ diagnostic: undefined })
    try {
      const result = await window.chatsupiSpeech.direct(target, text, id, modelChoice || undefined)
      if (directionRequest.current !== id) return
      if (result.ok) {
        update({ speakerIds: result.speakerIds ?? [], directed: local ? result.text : null, diagnostic: result.warning })
      } else update({ diagnostic: result.failure })
    } catch (error) {
      if (directionRequest.current === id) update({ diagnostic: { phase: 'generation', message: error instanceof Error ? error.message : '无法拟写表演指导。', rawReply: '' } })
    } finally {
      if (directionRequest.current === id) { directionRequest.current = null; setDirecting(false) }
    }
  }
  async function submit() {
    setBusy(true); setError('')
    try {
      const firstLine = lines.findIndex((line) => !!line.trim())
      const assignments = multi ? script.trim().split('\n').map((_, index) => speakerIds[firstLine + index] ?? null) : undefined
      await window.chatsupiSpeech.generate(target, script, {
        speakerIds: assignments, continuePerformance: supportsContinuation && continuePerformance, voiceIds,
        full: source === 'full', original: directed === null ? undefined : text, modelProfileId: modelChoice || undefined,
      })
      close()
    }
    catch (error) { setError(error instanceof Error ? error.message : '无法生成语音。'); setBusy(false) }
  }
  const dirty = (['dialogue', 'full'] as const).some(key => {
    const p = passages[key], before = initial[key]
    return p.text !== before.text || p.directed !== before.directed || p.speakerIds.join() !== before.speakerIds.join()
  }) || modelChoice !== (retry?.options.modelProfileId ?? '') || continuePerformance !== !!retry?.options.continuePerformance
    || speakers.some(s => (voiceIds[s.id] ?? s.voiceId) !== (retry?.options.voiceIds?.[s.id] ?? s.voiceId))
  const cancel = async (next?: SettingsTarget) => {
    if (busy || (dirty && !await discard('关闭后不会保留这次修改的台词、音色、表演指导或说话人分配。'))) return
    if (next) openSettings(next)
    else close()
  }
  const repair = (preset && !destination) || invalidVoice?.selected?.issue
    ? { kind: 'global' as const, initialPage: `module:${speechModuleId}` as const } : moduleSource
  const voicePicker = ({ id, name, voiceId, selected, problem }: typeof chosen[number]) => <label key={id}>{multi ? `${name} · 本次音色` : '本次音色'}
    <SettingSelect value={voiceId ?? ''} disabled={busy || directing} onChange={e => { setVoiceIds({ ...voiceIds, [id]: e.target.value }); setError('') }}>
      {!selected && <option value={voiceId ?? ''} disabled>{voiceId ? '音色不可用' : '未选择音色'}</option>}
      {voices.map(v => <option key={v.id} value={v.id} disabled={!!v.issue}>{v.name}{v.issue && '（未配齐）'}</option>)}
    </SettingSelect>
    {multi && problem && <span className="hint">{problem}</span>}
  </label>
  return <><Dialog title="生成语音" className="module-editor-compact" onClose={() => void cancel()} footer={<>
    {preview.uncertain && <p className="warning-box" role="alert">上次合成结果未知，请先核对服务记录。再次提交可能重复计费。</p>}
    {error && <p className="error-box" role="alert">{error}</p>}
    {missing ? <p className="warning-box" role="alert">部分说话人已移除，请重新分配。</p> : voiceError && destination ? <p className="warning-box" role="alert">{voiceError}</p>
      : unconfirmed >= 0 && <p className="hint" role="status">第 {unconfirmed + 1} 行说话人未确认。</p>}
    <div className="app-dialog-actions"><Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
      <Button type="button" disabled={busy || directing || missing || !!voiceError || !destination || unconfirmed >= 0 || !script.trim() || script.trim().length > speechInputLimit}
        onClick={() => void submit()}>{replacing ? '重新生成语音' : '生成语音'}</Button></div>
  </>}>
    <div className="speech-dialog-content">
      {retry && <p className="hint">已恢复上次未完成的配音，请核对后再提交。</p>}
      {destination && preset ? <div className="grid min-w-0 gap-2">
        <SpeechServiceDetails preset={preset} destination={destination} />
        {multi ? <details className="chat-sub-disclosure wrap-anywhere"><summary>本次音色 · {chosen[0].selected?.name ?? '待选择'} 等 {speakers.length} 人</summary>
          <div className="settings-field-grid mt-2">{chosen.map(voicePicker)}</div></details> : voicePicker(chosen[0])}
        <p className="hint wrap-anywhere">向 <code>{new URL(destination).host}</code> 发送{local ? '台词、参考音频和逐字稿' : preset.provider === 'sovits' ? '台词、服务端录音路径和参考文本' : '台词和音色 ID，可能计费'}。{preset.provider === 'minimax' && '首次使用复刻音色会收取复刻费。'}</p>
      </div> : <p className="warning-box" role="alert">请在「角色语音」中选择已配置地址和模型的语音预设。</p>}
      {repair && (!destination || voiceError) && <div className="settings-inline-actions">
        <Button variant="secondary" size="sm" disabled={busy || directing} onClick={() => void cancel(repair)}>
          {repair.kind === 'global' ? '前往语音合成设置' : `配置${moduleOwner(repair)}模块`}
        </Button>
      </div>}
      {issue && <p className="warning-box" role="alert">{issue}</p>}
      <div className="grid gap-2">
        <div role="group" aria-label="朗读范围" className="ui-segments justify-self-start">
          {(['dialogue', 'full'] as const).map(key => <button key={key} type="button" aria-pressed={source === key} disabled={busy || directing || !!issue}
            onClick={() => { setSource(key); setError('') }}>{key === 'full' ? '全文' : '仅台词'}</button>)}
        </div>
        <label>待朗读的台词<textarea rows={5} value={text} disabled={busy || directing} onChange={event => {
          const next = event.target.value
          update({ text: next, directed: null, speakerIds: keepSpeakers(text, next, speakerIds), diagnostic: undefined })
        }} placeholder="没有识别到台词，可以切换到全文或手动填写。" /></label>
        <p className="hint">{source === 'full' && '全文不含代码和链接。'}只影响本次配音，不修改消息或角色设置。{directed !== null && '修改原台词会清除表演指导。'}</p>
      </div>
      {(local || multi) && <details className="chat-sub-disclosure" open={!local || directed !== null || undefined}>
        <summary>{local ? '表演指导' : '匹配说话人'}</summary>
        <div className="grid gap-2 mt-2">
          <label>{local ? '本次表演指导模型' : '本次匹配模型'}<SettingSelect value={modelChoice} disabled={busy || directing} onChange={(event) => { setModelChoice(event.target.value); setError('') }}>
            <option value="">跟随会话设置 · {defaultModel?.name ?? '指导模型已删除'}</option>
            {modelChoice && !selectedModel && <option value={modelChoice} disabled>模型已删除</option>}
            <ModelOptions config={config} />
          </SettingSelect></label>
          {!selectedModel && <p className="warning-box" role="status">指导模型已不存在，请选择其他模型。</p>}
          <p className="hint">向所选模型发送本次回复正文、台词、已启用的角色设定{multi && '、说话人名称和别名'}，不发送录音或聊天历史。</p>
          <div><Button type="button" variant="secondary" disabled={!canDirect} onClick={() => void draft()}>
            {directing ? local ? '正在拟写表演指导…' : '正在匹配说话人…' : !local ? '匹配台词说话人' : directed === null ? '拟写表演指导' : '重新拟写表演指导'}
          </Button></div>
          {supportsContinuation && <div className="grid gap-1">
            <label className="check-label"><input type="checkbox" disabled={busy || directing} checked={continuePerformance}
              aria-describedby={continuationHint} onChange={(event) => setContinuePerformance(event.target.checked)} />延续上一段表演</label>
            <p id={continuationHint} className="hint">仅本次有效。同一说话人的长对白由 Drama 3 连续合成，换人不继承。</p>
          </div>}
        </div>
      </details>}
      {directionDiagnostic && <DirectionDetails diagnostic={directionDiagnostic} />}
      {directed !== null && <div className="grid gap-2">
        {!multi && <label>带表演指导的台词<textarea rows={5} value={directed} disabled={busy || directing} onChange={e => update({ directed: e.target.value })} /></label>}
        <div><button type="button" className="text-button" disabled={busy || directing} onClick={() => update({ directed: null, diagnostic: undefined })}>不用表演指导</button></div>
      </div>}
      {multi && !!script.trim() && script.trim().length <= speechInputLimit && <fieldset disabled={busy || directing} className="speech-dialog-cast">
          <legend>说话人分配</legend>
          {unconfirmed >= 0 && <p className="hint">可以让指导模型先匹配，也可以手动选说话人。</p>}
          {lines.map((line, index) => (line.trim() || directed !== null && !!speakerIds[index]) && <div key={index} className="speech-cast-entry grid gap-2">
            <label>第 {index + 1} 行说话人<SettingSelect value={speakerIds[index] ?? ''} onChange={(event) => {
              const id = event.target.value || null
              update({ speakerIds: lines.map((_, i) => i === index ? id : speakerIds[i] ?? null) })
            }}><option value="">未确认</option>{chosen.map(({ id, name, selected, problem }) => <option key={id} value={id}>{name} · {problem ? '音色不可用' : selected?.name}</option>)}</SettingSelect></label>
            {directed === null ? <p className="speech-turn-text">{line}</p> : <label>第 {index + 1} 行带表演指导的台词<input value={line}
              onChange={(event) => update({ directed: lines.map((old, i) => i === index ? event.target.value : old).join('\n') })} /></label>}
          </div>)}
      </fieldset>}
      {script.trim().length > speechInputLimit && <p className="warning-box">本次台词最多 {speechInputLimit} 字符，请删减后再生成。</p>}
      {replacing && <p className="hint">新音频生成成功后替换这一版本的旧音频。</p>}
    </div>
  </Dialog>{confirmDialog}</>
}
