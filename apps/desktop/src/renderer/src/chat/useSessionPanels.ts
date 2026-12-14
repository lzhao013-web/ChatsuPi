import { useMemo, useState, type RefObject } from 'react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { actionStartsReply, statusActionEffect } from '@chatsupi/core/status-panel'
import type { useChat } from './useChat'
import type { StatusReplyView } from './StatusReply'
import { panelKey, currentStatusId, initialStatusId, type StatusPanelOperations } from './StatusActions'
import type { useComposerDraft } from './useComposerDraft'

export function useSessionPanels(state: ChatState | null, draftState: ReturnType<typeof useComposerDraft>,
  execute: ReturnType<typeof useChat>['execute'], follow: RefObject<boolean>) {
  const session = state?.session, sessionId = session?.id
  const { text: draft, images, references, composing, composerRef } = draftState
  const [statusViews, setStatusViews] = useState<Partial<Record<string, StatusReplyView>>>({})
  const [startingStatusIds, setStartingStatusIds] = useState<Partial<Record<string, string>>>({})
  const statusViewKey = (instanceId: string) => `${sessionId}:${instanceId}`
  const changeStatusView = (instanceId: string, view: StatusReplyView) => setStatusViews((current) => ({ ...current, [statusViewKey(instanceId)]: view }))
  const statusPanel = state?.statusPanel
  const actionPanels = session?.scene ? session.scene.memberIds.flatMap((id) => {
    const panel = state?.memberViews?.[id]?.panel
    return panel ? [{ panel, owner: session.scene!.names[id] }] : []
  }) : statusPanel ? [{ panel: statusPanel, owner: null }] : []
  const startingPanels = actionPanels.filter(({ panel }) => !panel.current)
  const startingSelection = sessionId ? startingStatusIds[sessionId] : undefined
  const showStartingStatus = !!startingPanels.length && (!!startingSelection || startingPanels.some(({ panel }) => panel.memberId || panel.design.actions?.length || panel.content || panel.resources))
  const statusTurns = useMemo(() => new Map(statusPanel?.turns.map((turn) => [turn.messageId, turn])), [statusPanel?.turns])
  const statusOperations: StatusPanelOperations | undefined = session && state ? {
    edit: async (panel, changes) => { await execute({ type: 'status.edit', sessionId: session.id, version: session.version,
      memberId: panel.memberId, instanceId: panel.instanceId, groupId: panel.groupId, changes }) },
    action: async (panel, action, runId) => {
      const effect = statusActionEffect(action)
      if (effect.kind === 'chat.draft' && (draft.length || images.length || references.length || composing.current)) throw new Error('输入框已有草稿。请先处理它，再预填文字。')
      if (actionStartsReply(effect)) follow.current = true
      const result = await execute({ type: 'status.action', sessionId: session.id, version: session.version, runId,
        memberId: panel.memberId, instanceId: panel.instanceId, groupId: panel.groupId, entityRevision: panel.entityRevision, globalRevision: state.global.revision, actionId: action.id })
      if (result.kind === 'status-action') throw new Error(result.replyIssue)
      if (result.kind === 'draft') {
        draftState.prefill(session.id, result.text)
        composerRef.current?.focus({ preventScroll: true })
      }
    },
  } : undefined
  const selectStartingStatus = (id: string) => {
    if (sessionId) setStartingStatusIds((current) => ({ ...current, [sessionId]: id }))
  }
  const jumpToStatus = () => {
    const preferred = actionPanels.find(({ panel }) => panel === statusPanel) ?? actionPanels[0]
    if (!preferred) return
    const { panel } = preferred
    if (panel.current) changeStatusView(panelKey(panel), { section: 'panel', expanded: true })
    else selectStartingStatus(panelKey(panel))
    requestAnimationFrame(() => {
      const section = document.getElementById(panel.current ? currentStatusId(panelKey(panel)) : initialStatusId)
      if (!section) return
      const focus = section.querySelector<HTMLElement>('[data-status-tab="panel"]') ?? section
      focus.focus({ preventScroll: true })
      const scroll = () => section.scrollIntoView({ block: 'start' })
      const frame = section.querySelector('iframe.status-style-frame:not([data-frame-sized])')
      if (!frame) return scroll()
      const ready = new MutationObserver(() => {
        ready.disconnect()
        if (document.activeElement === focus) scroll()
      })
      ready.observe(frame, { attributeFilter: ['data-frame-sized'] })
    })
  }
  return { statusPanel, statusTurns, statusOperations, actionPanels, jumpToStatus, statusViews, statusViewKey,
    changeStatusView, startingPanels, startingSelection, showStartingStatus, selectStartingStatus }
}
