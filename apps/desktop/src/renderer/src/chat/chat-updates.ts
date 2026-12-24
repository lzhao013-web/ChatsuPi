import type { WorkspaceEvent, ChatState, ToolGrant } from '@chatsupi/core/chat-contracts'

export type ToolEvent = Extract<WorkspaceEvent, { type: 'tools' }>
export type WorkspaceUpdate = ToolEvent | Extract<WorkspaceEvent, { type: 'context.usage' }>

export function applyWorkspaceUpdate(state: ChatState, event: WorkspaceUpdate): ChatState {
  if (event.type === 'tools') return applyToolEvent(state, event)
  if (!state.session || state.session.id !== event.sessionId || state.contextUsage.pendingId !== event.pendingId) return state
  return { ...state, contextUsage: { ...state.contextUsage, pendingId: undefined,
    estimatedInputTokens: event.estimate?.total ?? null, tokensBySource: event.estimate?.tokensBySource ?? {} } }
}

function upsert<T>(items: T[], item: T, matches: (existing: T) => boolean): T[] {
  const index = items.findLastIndex(matches)
  return index < 0 ? [...items, item] : items.with(index, item)
}

function addGrant(grants: ToolGrant[], grant: ToolGrant): ToolGrant[] {
  if (grants.some(item => item.id === grant.id)) return grants
  if (grant.duration !== 'run') return [...grants, grant]
  const firstStored = grants.findIndex(item => item.duration !== 'run')
  return grants.toSpliced(firstStored < 0 ? grants.length : firstStored, 0, grant)
}

export function applyToolEvent(state: ChatState, event: ToolEvent): ChatState {
  const { sessionId, runId, update, awaitingApproval, hasRunGrant } = event
  const index = state.active.findIndex(run => run.sessionId === sessionId && run.runId === runId)
  if (index < 0) return state
  const run = state.active[index]
  if (run.awaitingApproval !== awaitingApproval || run.hasRunGrant !== hasRunGrant) {
    state = { ...state, active: state.active.with(index, { ...run, awaitingApproval, hasRunGrant }) }
  }
  const session = state.session
  if (update.kind === 'call' && update.grant && session) {
    const grant = update.grant
    if (session.id === sessionId || (grant.duration === 'entity' && !session.scene && session.entityId === grant.actorId)) {
      state = { ...state, toolGrants: addGrant(state.toolGrants, grant) }
    }
  }
  if (session?.id !== sessionId) return state
  switch (update.kind) {
    case 'call':
      return { ...state, toolCalls: upsert(state.toolCalls, update.call, item => item.runId === runId && item.callId === update.call.callId) }
    case 'step':
      return { ...state, runSteps: upsert(state.runSteps, update.step, item => item.runId === runId && item.sequence === update.step.sequence) }
    case 'group':
      // 场景中的执行记录对所有成员可见，工具上下文只属于发言成员。
      if (session.scene && session.entityId !== run.speakerId) return state
      return { ...state, toolGroups: upsert(state.toolGroups, update.group, item => item.id === update.group.id) }
  }
}
