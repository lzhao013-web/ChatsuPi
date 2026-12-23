import { useEffect, useId, useState } from 'react'
import { drawingPhaseLabels as phases, type DrawingJob } from '@chatsupi/core/illustration'
import { Button } from '../components/ui/button'
import { tooltipProps } from '../components/ui/tooltip'
import { ActivityToggle, useActivityExpansion } from './ActivityToggle'

export function useDrawingJobs(sessionId: string, report: (message: string) => void) {
  const [state, setState] = useState<{ sessionId: string; byMessage: Map<string, DrawingJob[]> }>()
  useEffect(() => {
    let version = 0
    const refresh = async (id: string) => {
      if (id !== sessionId) return
      const current = ++version
      try {
        const jobs = await window.drawing.jobs(sessionId)
        if (current !== version) return
        const byMessage = new Map<string, DrawingJob[]>()
        for (const job of jobs) {
          const items = byMessage.get(job.messageId)
          if (items) items.push(job)
          else byMessage.set(job.messageId, [job])
        }
        setState({ sessionId, byMessage })
      } catch (error) { if (current === version) report(error instanceof Error ? error.message : '无法读取绘图任务。') }
    }
    const unsubscribe = window.drawing.subscribe(refresh)
    void refresh(sessionId)
    return () => { version++; unsubscribe() }
  }, [sessionId, report])
  return state?.sessionId === sessionId ? state.byMessage : undefined
}

const recoveryLabels = { comfy: '继续取图', collect: '继续取图', download: '重新下载', publish: '重新保存' }

function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="activity-status tabular-nums">{Math.max(0, Math.floor((now - start) / 1000))} 秒</span>
}

export function DrawingStatus({ sessionId, job, otherVersion, report, compact = false, direct = false }: {
  sessionId: string; job: DrawingJob; otherVersion?: boolean; report: (message: string) => void; compact?: boolean; direct?: boolean
}) {
  const detailsId = useId()
  const [expanded, setExpanded] = useActivityExpansion(direct)
  const [busy, setBusy] = useState(false)
  const queued = job.phase === 'queued'
  const drafting = job.phase === 'drafting'
  const status = job.error ? '绘图任务' : queued ? '绘图排队中' : drafting || job.phase === 'saving' ? phases[job.phase] : '绘图中'
  const canStop = !job.error && job.phase !== 'saving'
  const stopLabel = queued ? '取消排队' : drafting ? '停止拟写' : '停止等待'
  const stopHint = !canStop || queued ? undefined
    : drafting ? '停止后不会提交绘图。已发送的拟写请求仍可能计费。'
    : job.phase === 'uploading' ? '已上传的参考图不会撤回。' : '只停止本机等待，已提交的任务仍可能计费。'
  const resumeHint = '只取回已有结果，不会重新生成。'
  async function act(action: 'resume' | 'stop' | 'dismiss') {
    setBusy(true)
    try { await window.drawing.action(sessionId, job.id, action) }
    catch (error) { report(error instanceof Error ? error.message : '绘图任务操作失败。') }
    finally { setBusy(false) }
  }
  return <section className={compact ? 'reply-job' : 'reply-activity max-w-full'} aria-label="绘图任务" data-expanded={expanded}>
    {job.error && <p role="alert" className="warning-box mb-1 w-fit">
      {job.error}{job.recovery && ' 移除后无法取回。'}
    </p>}
    <div className="activity-header flex-wrap">
      {direct ? <><span>手动绘图</span><Elapsed start={job.startedAt} /></> : <ActivityToggle variant={compact ? 'step' : 'activity'} expanded={expanded} controls={detailsId} toggle={() => setExpanded(!expanded)}>
        {compact ? <><span>手动绘图</span><span className="activity-status" aria-live="polite">{job.error ? '未完成' : phases[job.phase]}</span></>
          : <span aria-live="polite">{status}{otherVersion && ' · 其他回复版本'}</span>}
        {!job.error && <Elapsed start={job.startedAt} />}
      </ActivityToggle>}
      {canStop && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act('stop')}
        aria-description={stopHint} {...tooltipProps(stopHint ? { label: stopLabel, detail: stopHint, side: 'top' } : null)}>
        {stopLabel}
      </Button>}
      {job.recovery && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act('resume')}
        aria-description={resumeHint} {...tooltipProps({ label: recoveryLabels[job.recovery], detail: resumeHint, side: 'top' })}>
        {recoveryLabels[job.recovery]}
      </Button>}
      {job.error && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act('dismiss')}>移除任务</Button>}
    </div>
    {compact && stopHint && <p className="picture-details-meta">{stopHint}</p>}
    <div id={detailsId} className={direct ? undefined : compact ? 'step-content' : 'activity-content w-fit me-9'} hidden={!expanded}>
      <div className="picture-details">
        <p className="picture-details-meta">{drafting && '绘图：'}{job.service} · {job.model}</p>
        <p className="picture-details-text">{drafting && job.progress ? `拟写模型：${job.progress}`
          : `${phases[job.phase]}${job.progress ? ` · ${job.progress}` : ''}`}</p>
        {!compact && stopHint && <p className="picture-details-meta">{stopHint}</p>}
        {job.recovery && <p className="picture-details-meta">{resumeHint}</p>}
      </div>
    </div>
  </section>
}
