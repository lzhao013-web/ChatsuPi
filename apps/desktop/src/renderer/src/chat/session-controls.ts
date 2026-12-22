import type { ActiveRun, ChatEvent, RunProgress } from '@chatsupi/core/chat-contracts'

// 只有时间线订阅逐段正文和思考。导航和输入区只需要知道阶段是否改变。
export function createRunStream() {
  const latest = new Map<string, Extract<ChatEvent, { type: 'progress' }>>()
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void) {
      let frame: number | undefined
      const schedule = () => {
        frame ??= requestAnimationFrame(() => { frame = undefined; listener() })
      }
      listeners.add(schedule)
      return () => {
        listeners.delete(schedule)
        if (frame !== undefined) cancelAnimationFrame(frame)
      }
    },
    current(run: ActiveRun): RunProgress {
      const progress = latest.get(run.runId)
      return progress?.sessionId === run.sessionId && progress.sequence >= run.sequence ? progress : run
    },
    publish(event: Extract<ChatEvent, { type: 'progress' }>) {
      const phaseChanged = latest.get(event.runId)?.phase !== event.phase
      latest.set(event.runId, event)
      for (const listener of listeners) listener()
      return phaseChanged
    },
    finish(runId: string) { latest.delete(runId) },
  }
}

export interface GenerationControls {
  active?: ActiveRun
  phase?: RunProgress['phase']
  generationBlocked: boolean
  statusPending: boolean
  statusFailed: boolean
  canConnect: boolean
  canSend: boolean
  modelChoosesSpeaker: boolean
}
