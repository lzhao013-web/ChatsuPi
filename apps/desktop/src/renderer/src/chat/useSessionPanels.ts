import { useMemo, useState, type RefObject } from 'react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { actionStartsReply, statusActionEffect, type StatusPanelView, type StatusTurnView } from '@chatsupi/core/status-panel'
import type { useChat } from './useChat'
import { panelKey, type StatusPanelOperations } from './StatusActions'
import type { useComposerDraft } from './useComposerDraft'

export interface PanelChoice {
  panel: StatusPanelView
  ownerId: string
  owner: string
  member: string
}
export type PanelSnapshot = { panel: StatusPanelView; turn: StatusTurnView }

export function useSessionPanels(state: ChatState | null, draftState: ReturnType<typeof useComposerDraft>,
  execute: ReturnType<typeof useChat>['execute'], follow: RefObject<boolean>) {
  const session = state?.session, sessionId = session?.id
  const { text: draft, images, references, composing, composerRef } = draftState
  const [views, setViews] = useState<Record<string, { selected?: string; expanded?: boolean }>>({})
  const view = sessionId ? views[sessionId] : undefined
  const scene = session?.scene
  const actionPanels = useMemo<PanelChoice[]>(() => {
    if (!scene) return (state?.statusPanels ?? []).map(panel => ({ panel, ownerId: '', owner: '', member: '' }))
    return scene.memberIds.flatMap(id => (state?.memberViews?.[id]?.panels ?? []).map(panel => ({ panel,
      ownerId: panel.memberId ? 'scene' : id, owner: panel.memberId ? '场景' : scene.names[id], member: scene.names[id],
    })))
  }, [scene, state?.memberViews, state?.statusPanels])
  const statusTurns = useMemo(() => {
    const result = new Map<string, PanelSnapshot[]>()
    const panels = state?.memberViews ? Object.values(state.memberViews).flatMap(m => m.panels) : state?.statusPanels ?? []
    for (const panel of panels) for (const turn of panel.turns) {
      const items = result.get(turn.messageId) ?? []
      items.push({ panel, turn })
      result.set(turn.messageId, items)
    }
    return result
  }, [state?.memberViews, state?.statusPanels])
  const selected = actionPanels.find(item => panelKey(item.panel) === view?.selected)
    ?? actionPanels.find(item => item.panel.replyActions?.length)
    ?? actionPanels.find(item => item.panel.current?.messageId === session?.messages.at(-1)?.id)
    ?? actionPanels[0]
  const statusPanel = selected?.panel
  const expanded = view?.expanded ?? actionPanels.some(({ panel }) => panel.current || panel.previousTurn || panel.memberId || panel.design.actions?.length || panel.content || panel.resources)
  const show = (open: boolean, panel = statusPanel) => {
    if (sessionId && panel) setViews(current => ({ ...current, [sessionId]: { selected: panelKey(panel), expanded: open } }))
  }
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
  const jumpToStatus = () => {
    show(true)
    requestAnimationFrame(() => {
      const section = document.getElementById('session-status')
      if (!section) return
      const focus = section.querySelector<HTMLElement>('[aria-pressed="true"]') ?? section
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
  return { statusPanel, selected, statusTurns, statusOperations, actionPanels, jumpToStatus, expanded, show }
}
