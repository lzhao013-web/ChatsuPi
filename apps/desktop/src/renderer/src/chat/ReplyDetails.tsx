import { Fragment, useId, useState, type ReactNode } from 'react'
import type { ChatCommand, RunProgress, RunStep, SessionChatState } from '@chatsupi/core/chat-contracts'
import type { DrawingJob } from '@chatsupi/core/illustration'
import { Button } from '../components/ui/button'
import { ActivityFold, ActivityToggle } from './ActivityToggle'
import { DrawingStatus } from './DrawingJobs'
import { CarrierContent, carrierTitle, ToolCallBatch, ToolCard, toolOutcome } from './ExecutionTrace'
import { GenerationStatus, phaseLabels, ThinkingPanel } from './GenerationStatus'
import { PictureDetails, pictureTitle } from './IllustrationDialog'
import { ProcessingDraft, processingImpact, processingStage, ProcessingTrace } from './ProcessingTrace'
import { SpeechClipActions, SpeechClipNotices, SpeechTask } from './ReplySpeech'
import { MessageResources, ResourceValue } from './ResourceValue'
import { StatusReply } from './StatusReply'
import type { TimelineItem } from './timeline-data'
import { bodyFirstActivity, callSummary, mediaProgress, toolCallSummary, type ActivitySegment } from './transcript'
import type { PanelSnapshot } from './useSessionPanels'

type Detail = {
  key: string; title?: string; calls?: ActivitySegment['calls']
  render: (direct: boolean) => ReactNode
}

type JobProps = {
  row: TimelineItem; drawingJobs: DrawingJob[]; state: SessionChatState; busy: boolean
  send: (command: ChatCommand) => void; report: (error: string) => void
}

function OtherVersionJobs({ row, drawingJobs, state, busy, send, report }: JobProps) {
  const { session } = state
  const versions = new Set([...drawingJobs, ...row.otherJobs].map(job => job.versionKey))
  return [...versions].map(key => {
    const number = row.versionRunIds.indexOf(key) + 1
    const canSelect = number > 0 && row.versionRunIds.length > 1 && row.focus.kind === 'saved'
    return <section key={key} className="reply-job-notice" aria-label="其他回复版本的任务">
      <div className="activity-header flex-wrap">
        <strong>其他回复版本{number > 0 && ` · 第 ${number} 版`}</strong>
        {canSelect && <Button size="sm" variant="secondary" disabled={busy || state.active.some(run => run.sessionId === session.id)}
          onClick={() => send({ type: 'message.version', sessionId: session.id, version: session.version, messageId: row.id, runId: key })}>查看第 {number} 版</Button>}
      </div>
      {drawingJobs.filter(job => job.versionKey === key).map(job => <DrawingStatus key={job.id} compact sessionId={session.id} {...{ job, report }} />)}
      {row.otherJobs.filter(job => job.versionKey === key).map(job => <SpeechTask key={job.id} showSource sessionId={session.id} {...{ job, report }} />)}
    </section>
  })
}

export function ReplyDetails({ row, steps, segments, live, stepName, label, state, send, busy, snapshots, attach, remove, report, original, drawingJobs, openSpeech }: JobProps & {
  steps: RunStep[]; segments: ActivitySegment[]; live?: RunProgress; stepName?: string; label?: string; snapshots?: PanelSnapshot[]
  attach: (id: string) => void; remove: (id: string) => void; original?: ReactNode; openSpeech?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const { inline, clip, audio, pictures, message, source, focus, speechJob, pendingMedia } = row
  const sessionId = state.session.id
  const media = inline.filter(item => item.content.kind === 'image' || item.content.kind === 'audio').concat(pendingMedia)
  if (audio) media.unshift(audio)
  const notes = inline.filter(item => item.content.kind === 'text')
  const values = inline.filter(item => !['text', 'image', 'audio'].includes(item.content.kind))
  const current = drawingJobs.filter(job => job.versionKey === row.versionKey)
  const otherDrawings = drawingJobs.filter(job => job.versionKey !== row.versionKey)
  const drawings = current.filter(job => !job.error)
  const speech = speechJob?.phase === 'failed' ? undefined : speechJob
  const { attention, history, awaiting, toolProgress, waitingAfterTools } = bodyFirstActivity(segments, live)
  const processing = live || (focus.kind === 'saved' && source?.status === 'succeeded') ? source?.processing : undefined
  const draft = processing?.hold && focus.kind !== 'saved' && live?.text
  const stage = processing && live && stepName && processingStage(live.phase)
  const phase = waitingAfterTools ? 'waiting' : live?.phase ?? 'tools'
  const phaseLabel = stage ? stepName : phase === 'thinking' ? '思考中' : label ?? phaseLabels[phase]
  const runLabel = toolProgress || (awaiting || !live ? '' : waitingAfterTools ? '等待模型继续回答' : phaseLabel)
  const progress = [runLabel, mediaProgress(drawings, speech)].filter(Boolean).join(' · ')
  // 只统计能展开的项目。播放器、缩略图和需要用户处理的提示不增加折叠层级。
  const items: Detail[] = []
  function fold(key: string, title: string, content: ReactNode) {
    items.push({ key, title, render: direct => <ActivityFold variant="step" direct={direct} summary={title}>{content}</ActivityFold> })
  }
  for (const job of drawings) items.push({ key: `drawing:${job.id}`, render: direct =>
    <DrawingStatus compact {...{ job, sessionId, report, direct }} /> })
  if (speech) items.push({ key: `speech:${speech.id}`, render: () =>
    <div className="reply-job"><SpeechTask job={speech} showSource {...{ sessionId, report }} /></div> })
  for (const { key, active, thinking, sequence, calls } of history) {
    if (active || thinking) items.push({ key: `thinking:${key}`, title: active ? undefined : '思考内容', render: direct =>
      <ThinkingPanel {...{ thinking, active, direct }} showStatus={false} /> })
    if (!calls.length) continue
    const call = calls[0]
    const single = calls.length === 1
    items.push({
      key: `calls:${call.callId}`, calls,
      render: direct => <div className="activity-segment">
        {sequence === null && <p className="hint">旧调用 · 未记录思考位置</p>}
        {direct && single && call.status === 'executing' && call.progress && <p className="hint">{call.progress}</p>}
        {single ? <ToolCard {...{ call, state, send, busy, direct }} /> :
          <ToolCallBatch {...{ calls, state, send, busy }} direct={direct || calls.some(c => c.status !== 'succeeded')} />}
      </div>,
    })
  }
  if (draft) items.push({ key: 'draft', render: () => <ProcessingDraft nested draft={draft} /> })
  if (processing && source) fold('processing', '处理记录', <ProcessingTrace run={source} phase={live?.phase} />)
  for (const step of steps) if (step.outputCarrier) fold(`carrier:${step.sequence}`, carrierTitle(step), <CarrierContent step={step} />)
  if (original) fold('original', '正则处理 · 查看原文', original)
  for (const note of notes) items.push({ key: `note:${note.id}`, title: `查看${note.label}`, render: direct =>
    <MessageResources items={[note]} nested direct={direct} /> })
  for (const picture of pictures) items.push({ key: `picture:${picture.id}`, title: pictureTitle(picture, true), render: direct =>
    <PictureDetails picture={picture} nested direct={direct} onAttach={() => attach(picture.id)} /> })
  if (clip) fold(`clip:${clip.id}`, '本次朗读的台词', <>
    <div className="speech-spoken"><p>{clip.spokenText}</p></div>
    <SpeechClipActions {...{ clip, sessionId, remove, report }} />
  </>)
  if (snapshots?.length) items.push({ key: 'status', title: '状态变化', render: direct => <StatusReply snapshots={snapshots} nested direct={direct} /> })
  const only = items.length === 1 ? items[0] : undefined
  const hasDetails = items.length > 0
  const status = progress && <GenerationStatus phase={phase} label={progress} />
  const calls = !toolProgress && only?.calls
  const call = calls && calls.length === 1 ? calls[0] : undefined
  const title = call ? call.tool?.label ?? call.name : calls ? toolCallSummary(calls) : only?.title
  const target = call && callSummary(call)
  const outcome = call?.status === 'succeeded' && (toolOutcome(call) || '成功')
  const progressName = [only ? title : '本轮详情', target, outcome, progress, stage].filter(Boolean).join('，')
  return <>
    {attention.map(call => <ToolCard key={call.callId} standalone {...{ call, state, send, busy }} />)}
    {current.filter(job => job.error).map(job => <div key={job.id} className="reply-job-notice">
      <DrawingStatus compact {...{ job, sessionId, report }} />
    </div>)}
    {speechJob?.phase === 'failed' && <div className="reply-job-notice">
      <SpeechTask job={speechJob} showSource {...{ sessionId, report, openSpeech }} />
    </div>}
    <MessageResources items={values} />
    {clip && <div className="reply-speech-notices"><SpeechClipNotices clip={clip} stale={clip.sourceText !== message?.text} /></div>}
    {!hasDetails && status}
    {(hasDetails || media.length > 0) && <section className="reply-activity reply-details" data-expanded={expanded} data-single={only ? '' : undefined}>
      <div className="activity-header">
        {media.map(({ id, content, label }) => <ResourceValue key={id} result={content} label={label} playback compact />)}
        {hasDetails && <ActivityToggle expanded={expanded} controls={id} toggle={() => setExpanded(!expanded)}
          aria-label={progress ? progressName : undefined}>
          {!only && !status && <span>本轮详情</span>}
          {title && <span>{title}</span>}
          {target && <span className="tool-target" title={target}>{target}</span>}
          {outcome && <span className="activity-status">{outcome}</span>}
          {status}
          {stage && <span className="activity-status">{stage}</span>}
          {!progress && processing && <span className="activity-status">{processingImpact(processing)}</span>}
        </ActivityToggle>}
      </div>
      <div id={id} className="activity-content" hidden={!expanded}>
        {expanded && <>
          {toolProgress && <p className="hint">点「停止生成」可中断本轮工具调用。已提交的请求仍可能执行或计费。</p>}
          {items.map(item => <Fragment key={item.key}>{item.render(!!only)}</Fragment>)}
        </>}
      </div>
    </section>}
    {(otherDrawings.length > 0 || row.otherJobs.length > 0) && <OtherVersionJobs {...{ row, state, busy, send, report }} drawingJobs={otherDrawings} />}
  </>
}
