import type { SessionChatState } from '@chatsupi/core/chat-contracts'
import { currentIllustration } from '@chatsupi/core/illustration'
import type { SpeechClip, SpeechJob } from '@chatsupi/core/speech'
import { formatDateDivider, localDateKey } from './appearance-styles'
import { replyOutput } from './transcript'

function group<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item), bucket = groups.get(id)
    if (bucket) bucket.push(item)
    else groups.set(id, [item])
  }
  return groups
}

export function activityIndex({ runSteps, toolCalls }: Pick<SessionChatState, 'runSteps' | 'toolCalls'>) {
  return { steps: group(runSteps, step => step.runId), calls: group(toolCalls, call => call.runId) }
}

/** 只在快照或独立语音任务更新时组装行，流式正文不参与历史索引。 */
export function timelineRows(state: SessionChatState, clips: SpeechClip[], jobs: SpeechJob[], activity: ReturnType<typeof activityIndex>) {
  const { session, executions, replySelections } = state
  const messages = new Map(session.messages.map(m => [m.id, m]))
  const runs = new Map(executions.map(run => [run.id, run]))
  const ids = new Set(state.inlineResourceIds)
  const resources = group(state.replyResources?.filter(r => ids.has(r.id)) ?? [], r => r.messageId)
  const pictures = group(state.illustrations ?? [], item => item.messageId)
  const speech = group(clips, clip => clip.messageId)
  const tasks = group(jobs, job => job.messageId)
  let index = -1, previousDate = ''
  return replySelections.map(({ replyId: id, focus, activeRunId, attemptIds, versionRunIds, detached }, rowIndex) => {
    const message = messages.get(id) ?? null
    const attempts = attemptIds.map(id => runs.get(id)!)
    const source = focus.kind !== 'execution' && focus.runId ? runs.get(focus.runId) : undefined
    const shownAttempts = focus.kind === 'execution' ? attempts : source ? [source] : []
    const date = message ? localDateKey(message.createdAt) : ''
    const dateLabel = message && date && previousDate !== date ? formatDateDivider(message.createdAt) : ''
    if (message) previousDate = date
    const versionKey = focus.kind === 'saved' ? focus.versionKey : null
    const sourceKey = `${session.id}:${id}:${focus.kind}:${focus.kind === 'execution' ? focus.runIds.at(-1) : versionKey ?? focus.runId}`
    const clip = speech.get(id)?.find(c => c.versionKey === versionKey)
    const speechJobs = tasks.get(id) ?? []
    const inline = resources.get(id) ?? []
    // 工具可能先于正文发布媒体。保存后只认正式分配，不能再补回已被面板接收的资源。
    const pendingMedia = (focus.kind === 'attempt' || focus.kind === 'extension')
      ? state.replyResources?.filter(r => r.messageId === id && r.versionKey === focus.runId && !ids.has(r.id)
        && (r.content.kind === 'image' || r.content.kind === 'audio')) ?? [] : []
    const audio = clip && inline.find(r => r.content.kind === 'audio' && r.content.value === clip.id)
    const illustrations = pictures.get(id) ?? []
    return { id, message, attempts, shownAttempts, source, sourceKey, detached, focus, activeRunId, versionKey, versionRunIds,
      index: message ? ++index : -1, dateLabel, rowIndex,
      output: message && source && focus.kind === 'saved' ? replyOutput(message, activity.steps.get(source.id) ?? []) : null,
      copyText: message && focus.kind === 'saved' ? message.text : '',
      clip, audio, speechJob: speechJobs.find(j => j.versionKey === versionKey), otherJobs: speechJobs.filter(j => j.versionKey !== versionKey),
      inline: audio ? inline.filter(item => item !== audio) : inline, pendingMedia,
      hasIllustrations: illustrations.length > 0,
      pictures: illustrations.filter(p => focus.kind === 'saved' && message ? currentIllustration(p, message)
        : focus.kind === 'execution' && p.runId && focus.runIds.includes(p.runId)),
    }
  })
}

export type TimelineItem = ReturnType<typeof timelineRows>[number]
