import type { ActiveRun, RunProgress } from '@chatsupi/core/chat-contracts'

export function currentProgress(run: ActiveRun, update?: RunProgress & { runId: string }): RunProgress {
  return update?.runId === run.runId ? update : run
}

export interface GenerationControls {
  active?: ActiveRun
  live?: RunProgress
  generationBlocked: boolean
  statusPending: boolean
  statusFailed: boolean
  canConnect: boolean
  canSend: boolean
  modelChoosesSpeaker: boolean
}
