import { Fragment, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Activity, UsersRound, TriangleAlert, ArrowDown, ArrowUp, AudioLines, BookOpen, Check, ChevronRight, Copy, CornerDownRight, Ellipsis, Eye, EyeOff, GitFork, History, Layers3, Menu, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, MessageSquarePlus, Pencil, Pin, Play, Plus, RotateCcw, Search, Send, Settings, Settings2, Sparkles, Square, Trash2, UserRound, X } from 'lucide-react'
import { conversationRows, initialGreetings, replyVersions, type ActiveRun, type ChatCommand, type Scene, type ChatInputPreviewQuery, type RunIntent, type RunProgress, type ContextItem, type CustomEntry, type Entity, type ModuleEntry, type ModuleInstance, type ModuleMode, type Session, type SessionSummary, type UnavailableEntity, type VariableBinding, type RunSummary } from '@chatsupi/core/chat-contracts'
import { actionStartsReply, statusActionEffect } from '@chatsupi/core/status-panel'
import { resolveReadingTypography } from '@chatsupi/core/appearance'
import { speechConnection, activeSpeech, speechMessage, speechVersion, type SpeechTarget } from '@chatsupi/core/speech'
import { SpeechAttachment, SpeechDialog, useReplySpeech } from './ReplySpeech'
import { defaultAutoReplyLimit, resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { useActionPopover } from '../components/ui/use-action-popover'
import { DialogTheme } from '../components/ui/dialog-theme'
import { useMediaQuery } from '../lib/use-media-query'
import { useChat } from './useChat'
import { configurationDestinations, referenceLabel, sessionReference, type GuideReference } from './ConfigurationGuide'
import { WorkspaceWelcome } from './WorkspaceWelcome'
import { EntityEditor } from './EntityEditor'
import { NavigationActions } from './EntityActions'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'
import { CreateEditor, type CreateSource } from './CreateEditor'
import { openPracticeGuide, PRACTICE_ENTITY_NAME } from './practice-guide'
import { PresetManager } from './PresetManager'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { SessionSettings } from './SessionSettings'
import { SessionTitleEditor } from './SessionTitleEditor'
import { SessionTitleLabel, SessionTitleStatus } from './SessionTitleMotion'
import { EntryEditor, InlineMessageEditor, MessageEditor, type EditableMessage } from './ContentEditors'
import { ContextPanel } from './ContextPanel'
import { CustomMacroPanel, sessionMacroNames } from './CustomMacros'
import { CustomEditor, IncludeEditor } from './CustomEditors'
import { VariableEditor } from './VariableEditor'
import { ToolsEditor } from './Tools'
import { ReplyActivity, runStatusTones } from './ExecutionTrace'
import { RequestHistory } from './RequestHistory'
import { ActivityFold } from './ActivityToggle'
import { ProcessingLive, ProcessingTrace, Recovery } from './ProcessingTrace'
import { GenerationStatus, phaseLabels, SessionRunIndicator } from './GenerationStatus'
import { ContextUsage } from './ContextUsage'
import { ContextPreviewDialog } from './ContextPreviewDialog'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ComposerNotices } from './ComposerNotices'
import { enabledWorldBookBinding, WorldBookQuickSwitch } from './SessionWorldBooks'
import { useDraftWorldBookPreview } from './WorldBookActivity'
import { MarkdownContent } from './MarkdownContent'
import { RegexReply } from './RegexReply'
import { statusPanelModuleId } from '@chatsupi/core/status-panel'
import { StatusReply, type StatusReplyView } from './StatusReply'
import { StartingStatusPanel, currentStatusId, initialStatusId, type StatusPanelOperations } from './StatusActions'
import { activeDrawing, IllustrationDialog, PictureDetails } from './IllustrationDialog'
import { AttachImageButton, AttachToChat } from './ChatImages'
import { DrawingPresets } from './IllustrationFields'
import { VoiceLibraryOptions } from './VoicePicker'
import type { ReplyResource } from '@chatsupi/core/entity-content'
import { MessageResources, ResourcePlayback, ResourceValue } from './ResourceValue'
import { MessageFooter } from './MessageFooter'
import { AssetImage, EntityAvatar, imageUrl, useBackgroundTone } from './Appearance'
import { EntitySidecard } from './EntitySidecard'
import { backgroundEffectStyle, formatDateDivider, localDateKey, resolveBackgroundEffects, resolveEffectiveTheme, resolveWorkspaceBackgroundTone, typographyStyleVariables } from './appearance-styles'
import { paletteImageWash, paletteVariables } from '../../../shared/appearance-palette'
import { runStatusNames as statusNames } from './transcript'

import { SceneSpeakerPicker } from './SceneSpeakerPicker'
import { SceneAvatar, SceneEditor, type SceneEdit } from './SceneEditor'

type Editor = SceneEdit | { kind: 'attach-image'; imageId: string } | { kind: 'custom-macros'; session: Session; names: ReturnType<typeof sessionMacroNames> } | { kind: 'speech'; target: SpeechTarget } | { kind: 'illustration'; messageId: string; sessionId: string } | { kind: 'input-preview'; intent: RunIntent; fromUsage?: true } | { kind: 'create'; initialSource?: CreateSource } | { kind: 'presets'; presetId?: string } | { kind: 'entity'; entity: Entity } | { kind: 'global'; initialPage?: SettingsPage; showModelConnection?: boolean } | { kind: 'session-settings'; openMembers?: true } | { kind: 'world-books'; sessionId: string } |
  { kind: 'message'; session: Session; target: EditableMessage | null } | { kind: 'entry'; session: Session; entry: ModuleEntry; item: ContextItem } | { kind: 'snapshots' } | { kind: 'tools' } | { kind: 'session-title'; session: SessionSummary } |
  { kind: 'custom'; session: Session; entry: CustomEntry | null; initialMode: ModuleMode } | { kind: 'include'; session: Session; instance: ModuleInstance } | { kind: 'variable'; session: Session; binding: VariableBinding } | { kind: 'delete'; target: DeleteTarget }

function currentProgress(run: ActiveRun, update?: RunProgress & { runId: string }): RunProgress {
  return update?.runId === run.runId ? update : run
}

type Drawer = 'navigation' | 'context' | 'portrait'

function drawerTabStops(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>('button, input, select, summary, [tabindex]')].filter((item) =>
    item.tabIndex >= 0 && !item.matches(':disabled') && item.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }),
  )
}

const wrapPairs: Record<string, [string, string]> = {
  '"': ['"', '"'],
  '“': ['“', '”'],
  '「': ['「', '」'],
  '『': ['『', '』'],
  '*': ['*', '*'],
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

export function Workspace() {
  const { state, error, setError, busy, tokenRevision, progress, memoryNotices, dismissMemoryNotice, forkNotices, dismissForkNotice, sceneNotices, select, execute, send, patchSessionSettings, refresh } = useChat()
  const destinations = useMemo(() => state && configurationDestinations(state.toolCalls, state), [state])
  const [editor, setEditor] = useState<Editor | null>(null)
  const [notificationSessionId, setNotificationSessionId] = useState<string | null>(null)
  const [entityId, setEntityId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [draftImages, setDraftImages] = useState<Record<string, string[]>>({})
  const [importingImages, setImportingImages] = useState(false)
  const attachImages = (id: string, images: string[]) => setDraftImages(current => ({ ...current, [id]: [...new Set([...(current[id] ?? []), ...images])] }))
  const [draftRefs, setDraftRefs] = useState<Record<string, GuideReference[]>>({})
  const [contextOpen, setContextOpen] = useState(false)
  const [portraitOpen, setPortraitOpen] = useState(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [navigationCollapsed, setNavigationCollapsed] = useState(false)
  const [inlineEditId, setInlineEditId] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const zenSnapshot = useRef<{ nav: boolean; context: boolean; portrait: boolean } | null>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const narrowNavigation = useMediaQuery('(max-width: 759px)')
  const narrowContext = useMediaQuery('(max-width: 1199px)')
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')
  const allowImageEffects = useMediaQuery('(prefers-reduced-transparency: no-preference)')
  const palette = state?.global.appearance?.palette
  const effectiveTheme = resolveEffectiveTheme(state?.global.appearance?.theme, prefersDark)
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = effectiveTheme
    const variables = Object.entries(paletteVariables(palette, effectiveTheme))
    for (const [name, value] of variables) root.style.setProperty(name, value)
    return () => { for (const [name] of variables) root.style.removeProperty(name) }
  }, [effectiveTheme, palette])
  const selectedEntityId = state?.session?.entityId ?? state?.unavailableSessionEntityId ?? entityId
  const entity = state?.currentEntity ?? state?.entities.find((item) => item.id === selectedEntityId) ?? null
  const unavailable = state?.unavailableEntities.find((item) => item.id === selectedEntityId)
  const activeBackground = (!state?.session?.scene && entity?.appearance?.background || state?.global.appearance?.background) ?? null
  const detectedBackgroundTone = useBackgroundTone(activeBackground)
  const backgroundTone = resolveWorkspaceBackgroundTone(effectiveTheme, detectedBackgroundTone)
  const workspaceTheme = activeBackground && allowImageEffects ? backgroundTone : effectiveTheme
  const dialogTheme = useMemo(() => ({ mode: workspaceTheme, style: paletteVariables(palette, workspaceTheme) }), [palette, workspaceTheme])
  const imagePaletteStyle = useMemo(() => activeBackground && backgroundTone === 'dark' && allowImageEffects && palette
    ? paletteVariables(palette, 'dark', true) as CSSProperties : undefined, [activeBackground, backgroundTone, allowImageEffects, palette])
  const entityPortrait = entity?.appearance?.portrait ?? null
  const showingPortrait = portraitOpen && !!entityPortrait && !!state?.session
  const activeDrawer: Drawer | null = narrowNavigation && navigationOpen
    ? 'navigation'
    : narrowContext && contextOpen && state?.session
      ? 'context'
      : narrowContext && showingPortrait
        ? 'portrait'
        : null
  const blockedByEditor = editor !== null
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null)
  const [entityQuery, setEntityQuery] = useState('')
  const [requestedTitles, setRequestedTitles] = useState<string[]>([])
  const { ask, confirmDialog } = useConfirm()
  const more = useActionPopover()
  const modelBlockerId = useId()
  const contextTrigger = useRef<HTMLButtonElement>(null)
  const portraitTrigger = useRef<HTMLButtonElement>(null)
  const mobileNavTrigger = useRef<HTMLButtonElement>(null)
  const navigationDrawer = useRef<HTMLDivElement>(null)
  const contextDrawer = useRef<HTMLDivElement>(null)
  const portraitDrawer = useRef<HTMLDivElement>(null)
  const drawerReturnFocus = useRef<Drawer | null>(null)
  const contextJump = useRef<{ entryId?: string } | null>(null)
  const desktopNavClose = useRef<HTMLButtonElement>(null)
  const desktopNavOpen = useRef<HTMLButtonElement>(null)
  const pendingNavFocus = useRef<'open' | 'close' | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])
  useEffect(() => {
    const target = pendingNavFocus.current
    if (!target) return
    pendingNavFocus.current = null
    if (target === 'open') desktopNavOpen.current?.focus()
    else desktopNavClose.current?.focus()
  }, [navigationCollapsed])
  const closeDrawer = useCallback((drawer: Drawer) => {
    drawerReturnFocus.current = drawer
    if (drawer === 'navigation') setNavigationOpen(false)
    else if (drawer === 'context') setContextOpen(false)
    else setPortraitOpen(false)
  }, [])
  useLayoutEffect(() => {
    const pending = drawerReturnFocus.current
    drawerReturnFocus.current = null
    if (blockedByEditor || document.querySelector('dialog[open]')) return
    const jump = contextJump.current
    if (jump && contextDrawer.current) {
      contextJump.current = null
      const entry = jump.entryId && contextDrawer.current.querySelector<HTMLDetailsElement>(`[data-entry-id="${CSS.escape(jump.entryId)}"] > details`)
      if (entry) {
        entry.open = true
        const heading = entry.querySelector('summary')!
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ block: 'nearest' })
      } else drawerTabStops(contextDrawer.current)[0]?.focus()
      return
    }
    if (activeDrawer) {
      const panel = activeDrawer === 'navigation' ? navigationDrawer.current! : activeDrawer === 'context' ? contextDrawer.current! : portraitDrawer.current!
      if (!panel.contains(document.activeElement)) drawerTabStops(panel)[0]?.focus()
    } else if (pending) {
      (pending === 'navigation' ? mobileNavTrigger : pending === 'context' ? contextTrigger : portraitTrigger).current?.focus()
    }
  }, [activeDrawer, blockedByEditor, navigationOpen, contextOpen, portraitOpen])
  const collapseNavigation = () => {
    pendingNavFocus.current = 'open'
    setNavigationCollapsed(true)
  }
  const expandNavigation = () => {
    pendingNavFocus.current = 'close'
    setNavigationCollapsed(false)
  }
  const copyMessage = async (messageId: string, text: string) => {
    if (!text) return
    try {
      await window.chatsupiChat.copyText(text)
      setCopiedMessageId(messageId)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedMessageId((current) => current === messageId ? null : current), 1600)
    } catch { setError('无法写入系统剪贴板，请重试。') }
  }
  useEffect(() => {
    if (!activeDrawer) return
    const panel = activeDrawer === 'navigation' ? navigationDrawer.current! : activeDrawer === 'context' ? contextDrawer.current! : portraitDrawer.current!
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.key !== 'Escape' && event.key !== 'Tab')) return
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'Escape') {
        if (document.querySelector(':popover-open')) return
        event.preventDefault(); closeDrawer(activeDrawer); return
      }
      const stops = drawerTabStops(panel)
      const edge = event.shiftKey ? stops[0] : stops.at(-1)
      if (document.activeElement === edge || !panel.contains(document.activeElement)) {
        event.preventDefault()
        const next = event.shiftKey ? stops.at(-1) : stops[0]
        next?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeDrawer, closeDrawer])
  const openFromMore = (next: Editor) => more.activate(() => setEditor(next))
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const composing = useRef(false)
  const session = state?.session ?? null
  const selectedGroupId = session?.scene?.id ?? selectedEntityId
  const macroNames = useMemo(() => sessionMacroNames(state?.preview), [state?.preview])
  const missingMacros = macroNames.active.filter((name) => !Object.hasOwn(session?.context.customMacros ?? {}, name)).length
  const replySpeech = useReplySpeech(session?.id, setError)
  const inlineByMessage = useMemo(() => {
    const ids = new Set(state?.inlineResourceIds)
    const grouped = new Map<string, ReplyResource[]>()
    for (const resource of state?.replyResources ?? []) if (ids.has(resource.id)) {
      const items = grouped.get(resource.messageId)
      if (items) items.push(resource)
      else grouped.set(resource.messageId, [resource])
    }
    return grouped
  }, [state?.replyResources, state?.inlineResourceIds])
  const requestedClip = replySpeech.clips.find(c => c.id === replySpeech.playId)
  const playingId = requestedClip && session?.messages.some(m => m.id === requestedClip.messageId && speechVersion(m) === requestedClip.versionKey && m.text === requestedClip.sourceText) ? requestedClip.id : undefined
  const memoryNotice = session ? memoryNotices[session.id] : undefined
  const forkNotice = session ? forkNotices[session.id] : undefined
  const draft = session ? drafts[session.id] ?? '' : ''
  const references = session ? draftRefs[session.id] ?? [] : []
  const images = session ? draftImages[session.id] ?? [] : []
  const hasDraft = !!draft.trim() || images.length > 0
  const draftText = references.length ? `${references.map(r => `${referenceLabel(r)}（ID：${r.id}）`).join('\n')}\n\n${draft}` : draft
  const sessionId = session?.id, sessionVersion = session?.version
  const previewQuery = useMemo<ChatInputPreviewQuery | null>(() => editor?.kind === 'input-preview' && sessionId && sessionVersion
    ? { ...editor.intent, sessionId, version: sessionVersion } : null, [editor, sessionId, sessionVersion])
  const composerIntent = (): RunIntent => hasDraft ? { type: 'send', text: draftText, ...(images.length > 0 && { imageIds: images }) } : { type: 'generate' }
  const openPreview = (intent: RunIntent = composerIntent()) => setEditor({ kind: 'input-preview', intent })
  const worldBooks = session && state ? enabledWorldBookBinding(entity, state.modules, state.moduleIssues) : undefined
  const activeBySession = useMemo(() => new Map(state?.active.map((run) => [run.sessionId, run])), [state?.active])
  const active = session ? activeBySession.get(session.id) : undefined
  const sceneTurn = state?.sceneTurn ?? null
  const resume = !active && !sceneTurn ? state?.generation.resume : null
  const sceneNotice = session ? sceneNotices[session.id] : undefined
  const modelChoosesSpeaker = !!session?.scene && session.scene.memberIds.length > 1 && session.settings.sceneSpeakerMode === 'model'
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
  const showStartingStatus = !!startingPanels.length && (!!startingSelection || startingPanels.some(({ panel }) => panel.design.actions?.length || panel.content || panel.resources))
  const statusPending = statusPanel?.current?.state === 'pending'
  const statusFailed = statusPanel?.current?.state === 'failed'
  const statusTurns = useMemo(() => new Map(statusPanel?.turns.map((turn) => [turn.messageId, turn])), [statusPanel?.turns])
  const draftBooks = useDraftWorldBookPreview({ sessionId: worldBooks ? sessionId : undefined, version: sessionVersion,
    text: draft, globalRevision: state?.global.revision, entityRevision: entity?.revision })
  const nextBooks = hasDraft ? draftBooks : state?.worldBookPreview ?? null
  const visibleBookCount = active ? active.worldBooks.length : nextBooks?.ok ? nextBooks.books.length : null
  const bookStatus = visibleBookCount === null ? nextBooks?.ok === false ? '世界书预览不可用' : '正在检查世界书'
    : `${active ? '本次生成' : '下一次预计'}有 ${visibleBookCount} 本世界书参与`
  const lockedMessage = (id: string | undefined) => !!id && ((statusPending && statusPanel?.current?.messageId === id) || active?.userMessageId === id || ((active?.result.kind === 'replace' || active?.result.kind === 'extend') && active.result.messageId === id))
  const live = active && currentProgress(active, progress[active.sessionId])
  const activeInlineEdit = inlineEditId && session?.messages.some((item) => item.id === inlineEditId) && !lockedMessage(inlineEditId) ? inlineEditId : null
  const generationBlocked = !!editor || !!activeInlineEdit || sceneTurn !== null
  const statusLocked = busy || !!active || generationBlocked
  useEffect(() => { setInlineEditId(null); setAtBottom(true) }, [sessionId])
  useEffect(() => {
    if (follow.current && scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
      setAtBottom(true)
    }
  }, [session?.messages.length, live?.text, live?.thinking, live?.phase, session?.id, state?.toolCalls, state?.runSteps, state?.executions])
  const scrollToBottom = useCallback((smooth = true) => {
    const el = scroll.current
    if (!el) return
    follow.current = true
    setAtBottom(true)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced ? 'smooth' : 'auto' })
  }, [])
  const closeInlineEdit = useCallback((messageId: string) => {
    setInlineEditId(null)
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-message-id="${messageId}"] button[aria-label="编辑"]`)?.focus({ preventScroll: true })
    })
  }, [])
  const toggleZenMode = useCallback(() => {
    const anyOpen = !navigationCollapsed || contextOpen || portraitOpen
    if (anyOpen) {
      zenSnapshot.current = { nav: navigationCollapsed, context: contextOpen, portrait: portraitOpen }
      setNavigationCollapsed(true)
      setContextOpen(false)
      setPortraitOpen(false)
    } else if (zenSnapshot.current) {
      const snap = zenSnapshot.current
      zenSnapshot.current = null
      setNavigationCollapsed(snap.nav)
      setContextOpen(snap.context)
      setPortraitOpen(snap.portrait)
    } else {
      setNavigationCollapsed(false)
    }
  }, [navigationCollapsed, contextOpen, portraitOpen])
  const perform = async (command: ChatCommand): Promise<void> => { await execute(command) }
  const statusOperations: StatusPanelOperations | undefined = session && state ? {
    edit: (panel, changes) => perform({ type: 'status.edit', sessionId: session.id, version: session.version,
      instanceId: panel.instanceId, groupId: panel.groupId, changes }),
    action: async (panel, action, runId) => {
      const effect = statusActionEffect(action)
      if (effect.kind === 'chat.draft' && (draft.length || images.length || references.length || composing.current)) throw new Error('输入框已有草稿。请先处理它，再预填文字。')
      if (actionStartsReply(effect)) follow.current = true
      const result = await execute({ type: 'status.action', sessionId: session.id, version: session.version, runId,
        instanceId: panel.instanceId, groupId: panel.groupId, entityRevision: panel.entityRevision, globalRevision: state.global.revision, actionId: action.id })
      if (result.kind === 'status-action') throw new Error(result.replyIssue)
      if (result.kind === 'draft') {
        setDrafts(current => current[session.id] ? current : { ...current, [session.id]: result.text })
        composerRef.current?.focus({ preventScroll: true })
      }
    },
  } : undefined
  const selectStartingStatus = (id: string) => {
    if (sessionId) setStartingStatusIds((current) => ({ ...current, [sessionId]: id }))
  }
  const jumpToStatus = () => {
    const preferred = actionPanels.find(({ panel }) => panel.instanceId === statusPanel?.instanceId) ?? actionPanels[0]
    if (!preferred) return
    const { panel } = preferred
    if (panel.current) changeStatusView(panel.instanceId, { section: 'panel', expanded: true })
    else selectStartingStatus(panel.instanceId)
    requestAnimationFrame(() => {
      const section = document.getElementById(panel.current ? currentStatusId(panel.instanceId) : initialStatusId)
      if (!section) return
      const focus = section.querySelector<HTMLElement>('[data-status-tab="panel"]') ?? section
      focus.focus({ preventScroll: true })
      section.scrollIntoView({ block: 'start' })
    })
  }
  const generateTitle = async (id: string) => {
    if (requestedTitles.includes(id)) return
    setRequestedTitles((current) => [...current, id])
    try { await execute({ type: 'session.generate-title', sessionId: id }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '会话标题未更改。') }
    finally { setRequestedTitles((current) => current.filter((sessionId) => sessionId !== id)) }
  }
  const remove = async (command: ChatCommand): Promise<void> => {
    try {
      await execute(command)
      if (command.type === 'scene.delete' && selectedGroupId === command.id) setEntityId(null)
    }
    catch (cause) { await refresh(); throw cause }
  }
  const openGuide = async ({ target, resumeSessionId, imageId, prompt }: { target?: GuideReference; resumeSessionId?: string; imageId?: string; prompt?: string } = {}) => {
    setEditor(null)
    if (navigationOpen) closeDrawer('navigation')
    follow.current = true
    try {
      const result = await execute({ type: 'guide.open', ...(prompt ? { fresh: true } : { resumeSessionId }) })
      if (result.kind !== 'session') throw new Error('未打开向导会话')
      if (imageId) attachImages(result.id, [imageId])
      if (prompt) {
        setDrafts(current => ({ ...current, [result.id]: prompt }))
        setDraftRefs(current => {
          if (!current[result.id]?.length) return current
          const next = { ...current }
          delete next[result.id]
          return next
        })
      }
      if (target) setDraftRefs(current => {
        const refs = current[result.id] ?? []
        return { ...current, [result.id]: [...refs.filter(r => r.id !== target.id || r.kind !== target.kind), target] }
      })
      requestAnimationFrame(() => composerRef.current?.focus())
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法打开向导') }
  }
  const openPractice = async () => {
    if (!state) return
    setEditor(null)
    if (navigationOpen) closeDrawer('navigation')
    follow.current = true
    try {
      await openPracticeGuide(state, { select: async (id) => { await select(id) }, execute })
      requestAnimationFrame(() => composerRef.current?.focus())
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法开启操作向导') }
  }
  const choose = (id: string | null) => {
    if (id && state?.guideEntityId && state.sessions.some(s => s.id === id && s.sceneId === state.guideEntityId)) { void openGuide({ resumeSessionId: id }); return }
    follow.current = true
    if (navigationOpen) closeDrawer('navigation')
    void select(id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败'))
  }
  const openNotificationSession = useEffectEvent((id: string) => {
    const target = state?.sessions.find((item) => item.id === id)
    if (!target) return
    setEntityId(target.sceneId)
    if (target.id === sessionId) scrollToBottom(false)
    else choose(target.id)
  })
  useEffect(() => window.chatsupiChat.subscribe((event) => {
    if (event.type === 'session.open') setNotificationSessionId(event.sessionId)
  }), [])
  useEffect(() => {
    if (!notificationSessionId || !state || blockedByEditor || busy || activeInlineEdit) return
    setNotificationSessionId(null)
    openNotificationSession(notificationSessionId)
  }, [notificationSessionId, state, blockedByEditor, busy, activeInlineEdit])
  const submit = async () => {
    if (!session || statusPending || statusFailed || sceneTurn) return
    try {
      const result = await execute({ ...composerIntent(), sessionId: session.id, version: session.version })
      if (hasDraft && result.kind === 'run') setDrafts((current) => current[session.id] === draft ? { ...current, [session.id]: '' } : current)
      if (result.kind === 'run' && images.length) setDraftImages(current => ({ ...current, [session.id]: current[session.id].filter(id => !images.includes(id)) }))
      if (hasDraft && result.kind === 'run' && references.length) setDraftRefs(current => ({ ...current, [session.id]: current[session.id].filter(r => !references.includes(r)) }))
      follow.current = true
    } catch (cause) { setError(cause instanceof Error ? cause.message : hasDraft ? '发送失败' : '生成失败') }
  }
  const sessionsByEntity = useMemo(() => {
    const grouped = new Map<string, SessionSummary[]>()
    for (const item of state?.sessions ?? []) {
      const list = grouped.get(item.sceneId)
      if (list) list.push(item)
      else grouped.set(item.sceneId, [item])
    }
    return grouped
  }, [state?.sessions])
  const pinnedEntityIds = useMemo(() => new Set(state?.pinnedEntityIds ?? []), [state?.pinnedEntityIds])
  const canConnect = !!session && !!(state?.hasCredential || (state?.sessionModel?.provider.kind === 'openai-compatible' && state?.sessionModel.provider.authMode === 'none'))
  const canSend = canConnect && !(state?.sessionThinking?.issue)
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '\\') {
        event.preventDefault()
        toggleZenMode()
        return
      }
      if (!session || !state || busy || active || statusPending || generationBlocked || isEditableTarget(event.target)) return
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === '[' || event.key === ']')) {
        const last = session.messages.at(-1)
        if (!last) return
        if (last.author === 'initial' && !session.forkBaseMessageId && session.messages.length === 1 && state.executions.length === 0) {
          const greetings = initialGreetings(last)
          if (greetings.length > 1) {
            const currentGreeting = last.greetingIndex ?? 0
            const nextGreeting = event.key === '[' ? currentGreeting - 1 : currentGreeting + 1
            if (nextGreeting >= 0 && nextGreeting < greetings.length) {
              event.preventDefault()
              send({ type: 'message.greeting', sessionId: session.id, version: session.version, messageId: last.id, index: nextGreeting })
            }
          }
          return
        }
        const variants = replyVersions(last, state.executions)
        const currentIndex = variants.findIndex((run) => run.id === last.runId)
        if (variants.length <= 1 || currentIndex < 0) return
        const targetIndex = event.key === '[' ? currentIndex - 1 : currentIndex + 1
        if (targetIndex < 0 || targetIndex >= variants.length) return
        event.preventDefault()
        send({ type: 'message.version', sessionId: session.id, version: session.version, messageId: last.id, runId: variants[targetIndex].id })
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'r' && canSend && state.generation.regenerate) {
        event.preventDefault()
        send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: state.generation.regenerate.messageId })
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [active, busy, canSend, generationBlocked, send, session, state, toggleZenMode])
  if (!state) return <main className="p-8" role="status">{error || '正在打开本地会话…'}</main>
  const modifierToSubmit = state.global.chatPreferences.sendShortcut === 'modifier-enter'
  const submitHint = modifierToSubmit ? 'Ctrl/Cmd+Enter 提交，Enter 换行' : 'Enter 提交，Shift+Enter 换行'
  const editContext = (item: ContextItem) => {
    if (!session || state.selection !== 'session') return
    const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
    if (entry.source.kind === 'message') {
      const { messageId } = entry.source, message = session.messages.find((item) => item.id === messageId)
      if (!message) { setError('上下文引用的消息不存在'); return }
      setEditor({ kind: 'message', session, target: { message, entry: state.messageEntries[messageId] } })
    } else if (entry.source.kind === 'module') setEditor({ kind: 'entry', session, entry: entry as ModuleEntry, item })
    else setEditor({ kind: 'custom', session, entry: entry as CustomEntry, initialMode: (entry as CustomEntry).mode })
  }
  const latestRun = state.executions.at(-1)
  const rows = state.selection === 'session' ? conversationRows(state.session.messages, state.executions, state.dismissedRunIds) : []
  const liveContent = (replyId: string, renderText: (text: string, streaming?: boolean) => ReactNode) => {
    if (active?.replyId !== replyId || !live) return null
    const run = state.executions.find(r => r.id === active.runId)
    const hold = run?.processing?.hold
    const saved = state.runSteps.find((step) => step.runId === active.runId && step.sequence === live.sequence)
    const extensionId = active.result.kind === 'extend' ? active.result.messageId : null
    const extension = extensionId ? session?.messages.find((message) => message.id === extensionId) : undefined
    const combined = extension?.author === 'model' ? extension.text + live.text : live.text
    const statusInActivity = live.phase === 'thinking' || (live.phase === 'tools' && state.toolCalls.some(call => call.runId === active.runId))
    const label = live.phase === 'output' && hold ? '正在生成回复'
      : live.phase === 'tools' ? '等待模型继续回答'
      : live.phase === 'waiting' && active.result.kind === 'replace' ? '正在重新生成'
      : live.phase === 'waiting' && active.result.kind === 'extend' ? '正在续写' : undefined
    return <div className="live-output" data-testid="streaming-message" aria-busy="true">
      {run?.processing
        ? <ProcessingLive run={run} phase={live.phase} step={active.phase === live.phase ? active.processingStep : undefined}
          showStatus={!statusInActivity} label={label} draft={hold ? live.text : undefined} />
        : !statusInActivity && <GenerationStatus phase={live.phase} label={label} />}
      {!hold && !saved?.toolCallIds.length && live.text && <Fragment key={live.sequence}>{renderText(combined, live.phase === 'output')}</Fragment>}
    </div>
  }
  const outcome = (attempts: RunSummary[], dismiss?: () => void) => {
    const latest = attempts.at(-1)
    const unfinished = latest && ['failed', 'cancelled', 'interrupted'].includes(latest.status)
    const unknown = state.toolCalls.some((call) => call.status === 'unknown' && attempts.some((run) => run.id === call.runId))
    const recovery = latest?.processing && state.selection === 'session' && <><Recovery run={latest} state={state} send={send} />{unfinished && <ActivityFold key={latest.id} summary="查看这次处理记录"><ProcessingTrace run={latest} /></ActivityFold>}</>
    const warning = unknown && <p className="warning-box my-2">有工具结果未知，外部操作可能已经发生，请先核实。</p>
    if (dismiss && latest && latest.status !== 'running') {
      const heading = { succeeded: '未产生最终回答', failed: '生成失败', cancelled: '生成已取消', interrupted: '生成已中断' }[latest.status]
      return <header className="execution-summary">
        <div className="execution-summary-row">
          <h3>{heading}</h3>
          <button type="button" className="chat-inline-button is-danger" disabled={busy} title="只移除聊天中的卡片，历史请求仍保留" onClick={dismiss}><Trash2 size={13} aria-hidden="true" />从聊天中移除</button>
        </div>
        {latest.error && <p className={`run-notice ${runStatusTones[latest.status]}`}>{latest.error}</p>}
        {recovery}{warning}
      </header>
    }
    return unfinished || unknown || latest?.processing?.recovery ? <div className="reply-outcome">
      {unfinished && <p className={`run-notice my-2 ${runStatusTones[latest.status]}`}>本次尝试：{statusNames[latest.status]}。{latest.error || '未完成输出默认不参与上下文。'}</p>}
      {recovery}{warning}
    </div> : null
  }
  const destinationLinks = (runs: RunSummary[]) => runs.flatMap(run => Array.from(destinations?.get(run.id) ?? [], ([key, ref]) => <button key={`${run.id}:${key}`} type="button" className="text-button" onClick={() => {
    if (ref.kind === 'session') choose(ref.id)
    else if (ref.kind === 'global') setEditor({ kind: 'global', initialPage: ref.page })
    else if (ref.kind === 'scene') setEditor({ kind: 'scene-settings', scene: state.scenes.find(s => s.id === ref.id)! })
    else if (ref.kind === 'preset') setEditor({ kind: 'presets', presetId: ref.id })
    else setEditor({ kind: 'entity', entity: state.entities.find(e => e.id === ref.id)! })
  }}>打开「{ref.label}」</button>))
  const bindings = state.preview?.ok ? state.preview.value.bindings : state.preview?.bindings ?? []
  const thinkingIssue = state.sessionThinking?.issue ?? null
  const updateSessionModel = (modelProfileId: string): Promise<void> => {
    if (!session) return Promise.resolve()
    return patchSessionSettings({ type: 'session.model', sessionId: session.id, version: session.version, modelProfileId })
  }
  const updateSessionThinking = (thinkingLevel: SessionThinkingLevel | undefined, modelProfileId: string): Promise<void> => {
    if (!session) return Promise.resolve()
    return patchSessionSettings({ type: 'session.thinking', sessionId: session.id, version: session.version, modelProfileId, level: thinkingLevel ?? null })
  }
  const background = activeBackground
  const backgroundEffects = resolveBackgroundEffects(state.global.appearance, session?.scene ? undefined : entity?.appearance)
  const resolvedTypography = resolveReadingTypography(state.global.appearance?.typography)
  const typographyStyle = typographyStyleVariables(state.global.appearance?.typography)
  const entityFilterWords = entityQuery.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const allEntities: (Entity | UnavailableEntity | {scene:typeof state.scenes[number];id:string;name:string})[] = [...state.entities,...state.scenes.map(scene=>({scene,id:scene.id,name:scene.name || scene.memberIds.map(id=>state.entities.find(e=>e.id===id)?.name ?? '配置异常').join('、')}))]
  for (const item of state.unavailableEntities) allEntities.splice(item.index, 0, item)
  const visibleEntities = entityFilterWords.length
    ? allEntities.filter((item) => entityFilterWords.every((word) => item.name.toLowerCase().includes(word)))
    : allEntities
  const navFilterLabel = state.scenes.length ? '筛选实体或场景' : '筛选实体'
  const deleteScene = async (scene: Scene) => {
    const sessions = sessionsByEntity.get(scene.id) ?? []
    const running = sessions.find(item => activeBySession.has(item.id))
    if (running) throw new Error(`请先停止「${running.title}」的生成，再删除场景。`)
    const name = scene.name || scene.memberIds.map(id => allEntities.find(item => item.id === id)?.name).join('、')
    if (!await ask({ title: '删除场景？', description: `将删除「${name}」。成员实体和其他会话保留。`,
      impact: sessions.length ? `以下 ${sessions.length} 个会话也将删除：` : '这个场景没有会话。',
      impactListLabel: '将删除的会话', impactItems: sessions.map(item => item.title),
      impactFooter: sessions.length ? '会话中的消息、运行记录和请求快照将一并删除。' : undefined,
      warning: '此操作无法撤销。', confirmLabel: sessions.length ? '删除场景和会话' : '删除场景', destructiveIcon: true,
    })) return false
    await remove({ type: 'scene.delete', id: scene.id, revision: scene.revision, confirmedSessionIds: sessions.map(item => item.id) })
    return true
  }
  const isHome = state.selection === 'none' && !selectedGroupId
  const goHome = () => {
    setEntityId(null)
    if (navigationOpen) closeDrawer('navigation')
    if (state.selection !== 'none') void select(null).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败'))
    else setError('')
  }
  const renderBrand = (inNavDrawer = false) => <div className="workspace-brand">
    <img className="logo-mark" src="./app-icon.png" alt="ChatsuPi 图标" />
    <h1><button type="button" className="workspace-brand-link" tabIndex={inNavDrawer && activeDrawer === 'navigation' ? -1 : undefined} aria-current={isHome ? 'page' : undefined} title={isHome ? '当前在主页' : '回到主页'} onClick={goHome}>ChatsuPi</button></h1>
  </div>
  const setHomeGuideHidden = (hidden: boolean) => {
    send({
      type: 'global.save',
      config: {
        ...state.global,
        chatPreferences: {
          ...state.global.chatPreferences,
          hideHomeGuide: hidden ? true : undefined,
        },
      },
    })
  }
  const showEntitySearch = allEntities.length >= 6 || entityQuery.length > 0
  const workspaceStyle = background
    ? ({
        '--workspace-image': `url("${imageUrl(background)}")`,
        ...backgroundEffectStyle(backgroundEffects, paletteImageWash(palette, backgroundTone)),
      } as CSSProperties)
    : undefined
  const drawingAuthorId = editor?.kind === 'illustration' ? session?.messages.find(m=>m.id===editor.messageId)?.speaker?.id : undefined
  const drawingAuthor = drawingAuthorId ? state.entities.find(e=>e.id===drawingAuthorId) : entity
  const drawing = drawingAuthor && session ? activeDrawing(drawingAuthor,{...session,context:state.memberViews?.[drawingAuthor.id]?.context ?? session.context}) : undefined
  const speechDestination = speechConnection(state.global.speechService)?.baseUrl
  async function removeSpeech(clipId: string, sessionId: string) {
    if (!await ask({ title: '删除语音？', description: '只删除这段音频，消息和参考音频保留。', confirmLabel: '删除语音', cancelLabel: '取消', tone: 'danger' })) return
    try { await window.chatsupiSpeech.remove(sessionId, clipId) }
    catch (error) { setError(error instanceof Error ? error.message : '删除语音失败。') }
  }
  const previewFromUsage = editor?.kind === 'input-preview' && editor.fromUsage
  const inputPreview = previewQuery && <ContextPreviewDialog scene={session?.scene} modelChooses={modelChoosesSpeaker} query={previewQuery} revision={state.global.revision} tokenRevision={tokenRevision} onClose={() => setEditor(null)} editSource={(id) => {
    const preview = state.preview
    const item = (preview?.ok ? preview.value.items : preview?.items)?.find((item) => item.entryId === id)
    if (id==='scene-public' && session?.scene) setEditor({kind:'scene-settings',scene:state.scenes.find(s=>s.id===session.scene!.id)!})
    else if (id === 'scene-situation' && session?.scene) setEditor({ kind: 'session-settings', openMembers: true })
    else if (item) editContext(item)
  }} />
  return <DialogTheme.Provider value={dialogTheme}><DrawingPresets.Provider value={state.global.imagePresets ?? []}><VoiceLibraryOptions.Provider value={{ voices: state.global.voiceLibrary ?? [], connection: speechConnection(state.global.speechService) }}><div className={`workspace ${background ? 'has-background' : ''}`} data-bg-tone={background ? backgroundTone : undefined} style={workspaceStyle}>
    <div className="workspace-body" data-theme={workspaceTheme} style={imagePaletteStyle}>
      {activeDrawer === 'navigation' && <div className="drawer-backdrop navigation-backdrop" aria-hidden="true" onClick={() => closeDrawer('navigation')} />}
      {(activeDrawer === 'context' || activeDrawer === 'portrait') && <div className="drawer-backdrop context-backdrop" aria-hidden="true" onClick={() => closeDrawer(activeDrawer)} />}
      <div ref={navigationDrawer} className="contents" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}
        role={activeDrawer === 'navigation' ? 'dialog' : undefined} aria-modal={activeDrawer === 'navigation' || undefined} aria-label={activeDrawer === 'navigation' ? '导航' : undefined}>
      <nav id="workspace-navigation" className={`navigation-panel ${navigationOpen ? 'is-open' : ''} ${navigationCollapsed ? 'is-collapsed' : ''}`} aria-label="实体和会话">
        <header className="navigation-header">
          {renderBrand(true)}
          <button ref={desktopNavClose} type="button" className="icon-button desktop-navigation-toggle" aria-label="收起导航" title="收起导航（Ctrl+\ 切换专注模式）" aria-expanded={!navigationCollapsed} aria-controls="workspace-navigation" onClick={collapseNavigation}><PanelLeftClose size={16} aria-hidden="true" /></button>
          <button type="button" className="icon-button mobile-navigation" aria-label="关闭导航" onClick={() => closeDrawer('navigation')}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="navigation-content">
        <div className="navigation-create">
          <button className="navigation-create-button" onClick={() => setEditor({ kind: 'create' })}><Plus size={13} aria-hidden="true" />新建实体</button>
          <button className="navigation-action preset-library-link" onClick={() => setEditor({ kind: 'presets' })}><PanelsTopLeft size={15} aria-hidden="true" /><span>预设库</span><ChevronRight size={13} aria-hidden="true" /></button>
        </div>
        <div className="flex items-center justify-between pr-2"><p className="hint navigation-label">你的对话</p>{state.entities.length>1 && <button className="icon-button" title="新建多人会话" aria-label="新建多人会话" onClick={()=>setEditor({kind:'new-scene'})}><UsersRound size={15}/></button>}</div>
        {showEntitySearch && <label className="ui-search navigation-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label={navFilterLabel} placeholder={`${navFilterLabel}…`} value={entityQuery} onChange={(event) => setEntityQuery(event.target.value)} />
        </label>}
        <div className="navigation-list" role="region" aria-label="实体与会话列表" tabIndex={0}>
        {visibleEntities.map((item, index) => {
          const entitySessions = sessionsByEntity.get(item.id) ?? []
          const entityBusy = entitySessions.some((summary) => activeBySession.has(summary.id))
          const pinned = pinnedEntityIds.has(item.id)
          const nextEntity = visibleEntities[index + 1]
          const showPinDivider = pinned && !!nextEntity && !pinnedEntityIds.has(nextEntity.id)
          const divider = showPinDivider && <div className="entity-pin-divider" role="separator" aria-label="置顶实体分隔线" />
          if ('issue' in item) return <Fragment key={item.id}><div className={`entity-group entity-row ${unavailable?.id === item.id ? 'selected' : ''}`}>
            <button type="button" className="entity-button" aria-pressed={unavailable?.id === item.id} title={item.name} onClick={() => {
              setEntityId(item.id); choose(entitySessions[0]?.id ?? null)
            }}><TriangleAlert className="shrink-0 text-warning" size={16} aria-hidden="true" /><span className="truncate">{item.name}</span><span className="ui-pill is-warning ml-auto shrink-0">配置异常</span></button>
          </div>{divider}</Fragment>
          return <Fragment key={item.id}><section className="entity-group" data-pinned={pinned ? 'true' : undefined}>
          <div className={`entity-row ${selectedGroupId === item.id ? 'selected' : ''}`}>
            <button className="entity-button" aria-label={item.name} aria-description={pinned ? '已置顶' : undefined} onClick={() => {
              setEntityId(item.id)
              if (item.id === state.guideEntityId) void openGuide()
              else choose(entitySessions[0]?.id ?? null)
            }} aria-pressed={selectedGroupId === item.id} aria-expanded={selectedGroupId === item.id} aria-controls={`entity-sessions-${item.id}`} title={pinned ? `${item.name}（已置顶）` : item.name}><ChevronRight className="entity-disclosure" size={12} aria-hidden="true" /><span className="entity-avatar-slot">{'scene' in item ? <SceneAvatar ids={item.scene.memberIds} entities={state.entities} /> : <EntityAvatar entity={item} />}{pinned && <span className="entity-pin-badge" aria-hidden="true"><Pin size={8} className="entity-pin-mark" /></span>}</span><span className="truncate">{item.name}</span>{selectedGroupId !== item.id && entityBusy && <span className="activity-dot" role="status" aria-label="有会话正在生成" title="有会话正在生成" />}</button>
            {selectedGroupId === item.id && <button className="icon-button" aria-label="新建会话" title={`为「${item.name}」新建会话`} disabled={busy} onClick={() => send('scene' in item ? {type:'scene.session',sceneId:item.id} : { type: 'session.create', entityId: item.id })}><Plus size={14} aria-hidden="true" /></button>}
            {'scene' in item ? <NavigationActions kind="scene" name={item.name} busy={busy} deleteDisabled={busy || entityBusy}
              guide={() => void openGuide({ target: { kind: 'scene', id: item.id, label: item.name } })}
              edit={() => setEditor({ kind: 'scene-settings', scene: item.scene })}
              remove={() => void deleteScene(item.scene).catch(cause => setError(cause instanceof Error ? cause.message : '场景未删除'))} /> : <NavigationActions kind="entity" name={item.name} pinned={pinned} busy={busy} deleteDisabled={busy || entityBusy}
              edit={() => setEditor({ kind: 'entity', entity: item })}
              download={() => { void window.chatsupiChat.exportNative({ format: 'chatsupi.entity', entityId: item.id }).catch(cause => setError(cause instanceof Error ? cause.message : '导出实体失败')) }}
              guide={() => void openGuide({ target: { kind: 'entity', id: item.id, label: item.name } })}
              togglePin={() => send({ type: 'entity.pin', id: item.id, pinned: !pinned })}
              remove={() => {
                setEditor({ kind: 'delete', target: { kind: 'entity', entity: item, sessions: entitySessions } })
              }} />}
          </div>
          <div id={`entity-sessions-${item.id}`} className="session-list" hidden={selectedGroupId !== item.id}>{entitySessions.map((summary) => {
            const run = activeBySession.get(summary.id)
            const phase = run && (run.awaitingApproval ? 'approval' : currentProgress(run, progress[summary.id]).phase)
            return <div className={`session-row ${session?.id === summary.id ? 'selected' : ''}`} key={summary.id}>
              <button className="session-link" title={summary.title} aria-description={phase && phaseLabels[phase]} aria-current={session?.id === summary.id ? 'page' : undefined} onClick={() => { setEntityId(item.id); choose(summary.id) }}>
                <SessionTitleLabel title={summary.title} generating={state.generatingTitles.includes(summary.id)} />
                {phase && <SessionRunIndicator phase={phase} />}
              </button>
              {state.generatingTitles.includes(summary.id) && <SessionTitleStatus />}
              <button type="button" className="icon-button navigation-rename" aria-label={`重命名会话${summary.title}`}
                title="重命名会话 · Ctrl＋点击重新生成标题"
                onClick={(event) => {
                  if (event.ctrlKey) void generateTitle(summary.id)
                  else setEditor({ kind: 'session-title', session: summary })
                }}><Pencil size={13} aria-hidden="true" /></button>
              <button className="icon-button navigation-delete" aria-label={`删除会话${summary.title}`} disabled={busy || !!run} onClick={() => {
                setEditor({ kind: 'delete', target: { kind: 'session', session: summary } })
              }}><Trash2 size={13} /></button>
            </div>
          })}</div>
        </section>{divider}</Fragment>
        })}
        {!allEntities.length && <p className="hint mt-4">从预设创建后，指令与资料都可以继续增删和独立配置。</p>}
        {allEntities.length > 0 && visibleEntities.length === 0 && <p className="hint mt-3 px-2">{state.scenes.length ? '没有匹配的实体或场景。' : '没有匹配的实体。'}<button type="button" className="text-button ml-1" onClick={() => setEntityQuery('')}>清空筛选</button></p>}
        </div>
        </div>
        <footer className="navigation-footer">
          <button type="button" aria-label="打开 ChatsuPi 向导" aria-current={session && !session.scene && session.entityId === state.guideEntityId ? 'page' : undefined} disabled={busy} className="navigation-action" onClick={() => void openGuide()}><Sparkles size={13} aria-hidden="true" />ChatsuPi 向导</button>
          <button className="navigation-action" aria-label="全局设置" title="全局设置" onClick={() => setEditor({ kind: 'global' })}><Settings2 size={12} aria-hidden="true" /><span>全局设置</span></button>
        </footer>
      </nav>
      </div>
      <main className="session-workspace" inert={activeDrawer === 'navigation'} style={typographyStyle} data-emphasis={resolvedTypography.emphasisStyle} data-reading-width={resolvedTypography.readingWidth}>
        {!session && <header className={`welcome-toolbar ${navigationCollapsed ? 'is-desktop-visible' : ''}`}>
          <button ref={mobileNavTrigger} type="button" className="icon-button mobile-navigation" aria-label="打开导航" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
          {navigationCollapsed && <button ref={desktopNavOpen} type="button" className="icon-button desktop-navigation-open" aria-label="展开导航" title="展开导航" aria-expanded={false} aria-controls="workspace-navigation" onClick={expandNavigation}><PanelLeftOpen size={16} aria-hidden="true" /></button>}
          {renderBrand()}
        </header>}
        {state.selection === 'session' && session ? <>
          <header className="chat-header" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}>
            <div className="chat-title-group" data-navigation-collapsed={navigationCollapsed || undefined}>
              <button ref={mobileNavTrigger} type="button" className="icon-button mobile-navigation" aria-label="打开导航" title="打开导航" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
              {navigationCollapsed && <button ref={desktopNavOpen} type="button" className="icon-button desktop-navigation-open" aria-label="展开导航" title="展开导航" aria-expanded={false} aria-controls="workspace-navigation" onClick={expandNavigation}><PanelLeftOpen size={16} aria-hidden="true" /></button>}
              <div className="chat-identity">{session.scene ? <button className="scene-member-trigger" aria-label="本场成员与情况" aria-haspopup="dialog" title={`本场成员与情况 · ${session.scene.memberIds.map(id => session.scene!.names[id]).join('、')}`} onClick={() => setEditor({ kind: 'session-settings', openMembers: true })}><SceneAvatar ids={session.scene.memberIds} entities={state.entities} /></button> : <EntityAvatar entity={state.currentEntity} className="header-avatar" />}<span className="chat-entity-name truncate">{session.scene ? allEntities.find(e=>e.id===session.scene!.id)?.name : state.currentEntity.name}</span><span className="chat-title-separator" aria-hidden="true">/</span><h2 className="truncate font-semibold" title={session.title}><SessionTitleLabel title={session.title} generating={state.generatingTitles.includes(session.id)} key={session.id} /></h2></div>
              {!navigationOpen && state.generatingTitles.includes(session.id) && <SessionTitleStatus />}
            </div>
            <div className="chat-header-actions" role="group" aria-label="会话操作">
              {entityPortrait && <button ref={portraitTrigger} type="button" className="icon-button" aria-label="实体侧卡" title="实体侧卡" aria-expanded={showingPortrait} aria-controls={showingPortrait ? 'workspace-portrait' : undefined} onClick={() => {
                const next = !portraitOpen
                setPortraitOpen(next)
                if (next) setContextOpen(false)
              }}><UserRound size={16} aria-hidden="true" /></button>}
              {worldBooks && <button type="button" className="icon-button world-book-activity-trigger" aria-label="切换世界书" aria-description={bookStatus} title={`切换世界书 · ${bookStatus}`} aria-haspopup="dialog" disabled={busy}
                onClick={() => setEditor({ kind: 'world-books', sessionId: session.id })}>
                <BookOpen size={16} aria-hidden="true" />
                {visibleBookCount !== null && visibleBookCount > 0 && <span className="world-book-activity-badge" aria-hidden="true">{visibleBookCount > 99 ? '99+' : visibleBookCount}</span>}
              </button>}
              {!!actionPanels.length && <button type="button" className="icon-button" aria-label="定位当前状态面板" title="定位当前状态面板"
                onClick={jumpToStatus}><Activity size={16} aria-hidden="true" /></button>}
              <button type="button" className="icon-button" aria-label="会话设置" title="会话设置" aria-haspopup="dialog" onClick={() => setEditor({ kind: 'session-settings' })}><Settings size={16} aria-hidden="true" /></button>
              <button ref={contextTrigger} type="button" className="icon-button" aria-label="上下文" title="上下文" aria-expanded={contextOpen} aria-controls={contextOpen ? 'workspace-context' : undefined} onClick={() => {
                const next = !contextOpen
                setContextOpen(next)
                if (next) setPortraitOpen(false)
              }}><Layers3 size={16} aria-hidden="true" /></button>
              <button type="button" {...more.triggerProps} className="icon-button session-more-trigger" aria-label="更多会话操作" aria-description={missingMacros ? `${missingMacros} 个自定义宏待填写` : undefined} title={missingMacros ? `更多会话操作 · ${missingMacros} 个宏待填写` : '更多会话操作'}><Ellipsis size={16} aria-hidden="true" />{missingMacros > 0 && <span className="macro-alert-badge" aria-hidden="true">!</span>}</button>
              <div {...more.panelProps} className="session-more-popover" role="group" aria-label="更多会话操作">
                {!session.scene && state.entities.length>1 && <button type="button" disabled={busy || !!active} onClick={()=>openFromMore({ kind: 'invite', session })}><UsersRound size={14}/>邀请成员</button>}
                <button type="button" aria-haspopup="dialog" disabled={busy || active?.result.kind === 'replace' || active?.result.kind === 'extend'} onClick={() => openFromMore({ kind: 'message', session, target: null })}><MessageSquarePlus size={14} aria-hidden="true" />手动插入消息</button>
                <button type="button" aria-haspopup="dialog" onClick={() => openFromMore({ kind: 'custom-macros', session, names: macroNames })}><Settings2 size={14} aria-hidden="true" />自定义宏{missingMacros > 0 && <small className="macro-missing">{missingMacros} 项待填写</small>}</button>
                <button type="button" aria-haspopup="dialog" onClick={() => openFromMore({ kind: 'snapshots' })}><History size={14} aria-hidden="true" />历史请求</button>
                {(session.scene || session.entityId !== state.guideEntityId) && <button type="button" disabled={busy} onClick={() => more.activate(() => void openGuide({ target: sessionReference(state, state.sessions.find(s => s.id === session.id)!) }))}><Sparkles size={14} />让助手调整此会话</button>}
              </div>
            </div>
          </header>
          <div className="session-body">
          <section className="chat-panel" aria-label="当前会话" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}>
          {(error || forkNotice || memoryNotice) && <div className="chat-notices">
            {error && <p role="alert" className="error-box">{error}</p>}
            {forkNotice && <div role="status" className="warning-box flex items-center justify-between gap-3">
              <span>{forkNotice}</span>
              <button type="button" className="icon-button" aria-label="关闭分叉提醒" onClick={() => dismissForkNotice(session.id)}><X size={14} aria-hidden="true" /></button>
            </div>}
            {memoryNotice && <div role="status" aria-live="polite" data-testid="memory-rollback-notice" className="warning-box flex items-center justify-between gap-3">
              <span>{memoryNotice}</span>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" className="text-button" onClick={() => { setContextOpen(true); setPortraitOpen(false) }}>查看记忆本</button>
                <button type="button" className="icon-button" aria-label="关闭记忆提醒" title="关闭记忆提醒" onClick={() => dismissMemoryNotice(session.id)}><X size={14} aria-hidden="true" /></button>
              </div>
            </div>}
          </div>}
          <div ref={scroll} className="message-list" onScroll={() => {
            const el = scroll.current!
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 72
            follow.current = nearBottom
            setAtBottom(nearBottom)
          }}>
          <ResourcePlayback.Provider value={{ playId: playingId, consumed: replySpeech.consumed }}><div className="message-column">
            {!rows.length && <div className="empty-conversation"><Sparkles size={28} /><h3>开始这一段对话</h3><p>模块提供默认内容，你决定实际发送什么。</p><button className="text-button" onClick={() => setEditor({ kind: 'entity', entity: state.currentEntity })}>编辑指令与资料</button></div>}
            {rows.map(({ id, message, attempts, detached }, rowIndex) => {
              const previousMessage = rows.slice(0, rowIndex).reverse().find((row) => row.message)?.message
              const dateKey = message ? localDateKey(message.createdAt) : ''
              const showDateDivider = !!message && !!dateKey && dateKey !== (previousMessage ? localDateKey(previousMessage.createdAt) : '')
              const dateLabel = showDateDivider ? formatDateDivider(message.createdAt) : ''
              const index = message ? session.messages.indexOf(message) : -1
              const generating = active?.replyId === id && !((live?.phase === 'settling' || live?.phase === 'attaching') && message?.runId === active.runId)
              const authorId=message?.speaker?.id ?? attempts.at(-1)?.speakerId ?? session.entityId
              const author=state.entities.find(e=>e.id===authorId)
              const displayMode = resolveReplyDisplayMode(author?.replyDisplayMode, session.settings.replyDisplayMode)
              const memberView=state.memberViews?.[authorId]
              const rowSession=memberView ? {...session,entityId:authorId,context:memberView.context} : session
              const rowVoice=author && activeSpeech(author,rowSession)
              const rowDrawing=author && activeDrawing(author,rowSession)
              const rowPanel=memberView ? memberView.panel : statusPanel
              const statusTurn = memberView ? rowPanel?.turns.find(t=>t.messageId===id) : statusTurns.get(id)
              const currentPanel = rowPanel?.current?.messageId === id && actionPanels.some(({ panel }) => panel.instanceId === rowPanel.instanceId) ? rowPanel : undefined
              const extending = generating && active.result.kind === 'extend'
              const renderText = (text: string, streaming = false) => <RegexReply text={text} streaming={streaming} className={streaming ? 'message-text chat-prose streaming-text' : 'message-text chat-prose'}
                depth={index < 0 ? 0 : session.messages.length - index - 1} rules={generating ? (extending && message?.author !== 'model' ? [] : active.regexRules) : session.scene ? session.scene.rulesBySpeaker?.[authorId] ?? [] : state.replyRegex.rules}
                issue={generating ? undefined : session.scene ? session.scene.ruleIssues?.[authorId] ?? null : state.replyRegex.issue} copy={message && !generating ? (shown) => void copyMessage(id, shown) : undefined} />
              if (!message) return <article key={id} className="message-card from-assistant execution-message" aria-label="助手执行记录" data-testid="execution-message" data-reply-id={id}>
                {session.scene && <div className="message-meta"><strong>{author?.name}</strong></div>}
                {detached && <div className="message-meta">原定位消息已删除</div>}
                {outcome(attempts, generating ? undefined : () => send({ type: 'execution.dismiss', sessionId: session.id, runId: attempts.at(-1)!.id }))}
                <ReplyActivity {...{ attempts, message, state, send, busy, renderText, displayMode }} live={generating ? live : undefined}>{liveContent(id, renderText)}</ReplyActivity>
                {!!destinations?.get(attempts.at(-1)?.id ?? '')?.size && <div className="reply-footer">{destinationLinks(attempts)}</div>}
                <MessageResources items={inlineByMessage.get(id)?.filter(r => attempts.some(a => a.id === r.versionKey)) ?? []} />
                {state.illustrations?.filter(p => p.messageId === id && attempts.some(a => a.id === p.runId)).map(p => <PictureDetails key={p.id} picture={p} onAttach={() => setEditor({ kind: 'attach-image', imageId: p.id })} />)}
              </article>
              const entry = state.messageEntries[message.id]
              const role = entry.mode.kind === 'system' ? 'system' : entry.mode.role
              const roleLabel = role === 'system' ? '已移入系统区'
                : message.author === 'manual' || role !== (message.author === 'user' ? 'user' : 'assistant')
                  ? role === 'user' ? '作为用户消息' : '作为助手消息' : null
              const showMeta = !!roleLabel || message.edited || !entry.enabled || message.status !== 'complete'
              const authorLabel = message.author === 'user' ? '你的消息' : message.author === 'manual' ? '手动消息' : `${message.speaker?.name ?? entity?.name}的回复`
              const locked = lockedMessage(message.id)
              const isInlineEditing = activeInlineEdit === message.id
              const isLatestReply = rowIndex === rows.length - 1 && message.author !== 'user' && !generating
              const copied = copiedMessageId === message.id
              const voiceVersion = speechVersion(message)
              const clip = replySpeech.clips.find((clip) => clip.messageId === id && clip.versionKey === voiceVersion)
              const speechJob = replySpeech.jobs.find((job) => job.messageId === id && job.versionKey === voiceVersion)
              const messageInlineResources = inlineByMessage.get(id)?.filter(r => r.versionKey === voiceVersion) ?? []
              const speechAudioResource = clip ? messageInlineResources.find(r => r.content.kind === 'audio' && r.content.value === clip.id) : undefined
              const remainingInlineResources = speechAudioResource ? messageInlineResources.filter(r => r !== speechAudioResource) : messageInlineResources
              const shownAttempts = attempts.filter((run) => run.id === (generating ? active.runId : message.runId))
              const content = isInlineEditing
                ? <InlineMessageEditor key={message.id} session={session} message={message} entry={entry} save={perform} close={() => closeInlineEdit(message.id)} />
                : <>
                  {message.images?.length && <div className="message-image-strip">{message.images.map(({ assetId, resourceId }, i) => <AssetImage zoomable key={resourceId} id={assetId} alt={`消息附图 ${i + 1}`} className="message-image" />)}</div>}
                  {showMeta && <div className="message-meta">{message.author === 'manual' && <strong>手动消息</strong>}{roleLabel && <span>{roleLabel}</span>}{message.edited && <span>已编辑</span>}{!entry.enabled && <span>已排除</span>}{message.status !== 'complete' && <span>未完成 · {message.status === 'cancelled' ? '取消' : '失败'}</span>}</div>}
                  <ReplyActivity {...{ message, state, send, busy, renderText, displayMode }} attempts={shownAttempts} live={generating ? live : undefined}>
                    {generating ? <>{((extending && message.author !== 'model') || shownAttempts.some(r => r.processing?.hold)) && message.text && (message.author === 'model' ? renderText(message.text) : <MarkdownContent text={message.text} className="message-text chat-prose" />)}{liveContent(id, renderText)}</>
                      : message.text && (message.author === 'model' ? renderText(message.text) : <MarkdownContent text={message.text} className="message-text chat-prose" />)}
                  </ReplyActivity>
                  {outcome(attempts)}
                </>
              return <Fragment key={id}>
                {showDateDivider && <div className="message-date-divider" role="separator" aria-label={dateLabel}><span>{dateLabel}</span></div>}
                <article aria-label={authorLabel} data-testid="chat-message" data-message-id={message.id} data-reply-id={message.author === 'model' ? message.id : undefined} className={`message-card ${message.author === 'user' ? 'from-user' : 'from-assistant'} ${!entry.enabled ? 'is-excluded' : ''} ${isLatestReply ? 'is-latest-reply' : ''} ${isInlineEditing ? 'is-inline-editing' : ''}`}>
                {session.scene && message.speaker && <div className="scene-author"><EntityAvatar entity={author ?? message.speaker} />{message.speaker.name}</div>}
                {message.author === 'user' && !isInlineEditing ? <div className="user-message-bubble" data-testid="user-message-bubble">{content}</div> : content}
                <MessageResources items={remainingInlineResources} />
                {state.illustrations?.filter(p => p.messageId === id && p.runId === message.runId && p.greetingIndex === (message.author === 'initial' ? message.greetingIndex ?? 0 : 0)).map(p => <PictureDetails key={p.id} picture={p} onAttach={() => setEditor({ kind: 'attach-image', imageId: p.id })} />)}
                {active?.runId === message.runId && live?.phase === 'attaching' && attempts.find(r => r.id === message.runId) && <ProcessingLive run={attempts.find(r => r.id === message.runId)!} phase="attaching" step={active.processingStep} />}

                {(clip || speechJob) && <SpeechAttachment key={`${id}:${voiceVersion}`} {...{ clip }} job={speechJob}
                  audio={speechAudioResource ? <ResourceValue result={speechAudioResource.content} label={speechAudioResource.label} playback /> : undefined}
                  stale={clip?.sourceText !== message.text} sessionId={session.id} remove={(clipId) => void removeSpeech(clipId, session.id)} report={setError} />}
                {rowPanel && statusTurn && <StatusReply key={statusTurn.runId} panel={rowPanel} turn={statusTurn} session={session} send={send}
                  locked={statusLocked || isInlineEditing} currentView={currentPanel && statusOperations ? {
                    view: statusViews[statusViewKey(currentPanel.instanceId)] ?? { section: 'panel', expanded: true },
                    change: (view) => changeStatusView(currentPanel.instanceId, view), operations: statusOperations,
                  } : undefined} />}
                {!isInlineEditing && <MessageFooter {...{ message, attempts, state, send }} busy={busy || statusPending} links={destinationLinks(shownAttempts)}
                  primary={<>
                    <button type="button" disabled={!message.text} className="icon-button" data-copied={copied || undefined} aria-label="复制" title={copied ? '已复制正文' : message.author === 'model' && state.replyRegex.rules.some((rule) => rule.enabled && rule.target !== 'context') ? '复制消息原文' : '复制消息'} onClick={() => void copyMessage(message.id, message.text)}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
                    <button type="button" disabled={busy || locked} className="icon-button" aria-label="编辑" title="编辑消息" onClick={() => setInlineEditId(message.id)}><Pencil size={14} aria-hidden="true" /></button>
                    <button type="button" disabled={busy || locked} className="icon-button" aria-label="参与上下文" aria-pressed={entry.enabled} title={entry.enabled ? '模型可见，点击排除上下文' : '模型不可见，点击参与上下文'} onClick={() => send({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text: message.text, role, enabled: !entry.enabled })}>{entry.enabled ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}</button>
                    {state.generation.regenerate?.messageId === message.id && <button type="button" className="icon-button" aria-label="重新生成" title="重新生成回复" disabled={busy || !!active || statusPending || generationBlocked || !canSend} onClick={() => send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: message.id })}><RotateCcw size={14} aria-hidden="true" /></button>}
                    {state.generation.continue?.messageId === message.id && <button type="button" className="icon-button" aria-label="续写" title="续写末尾回复" disabled={busy || !!active || statusPending || statusFailed || generationBlocked || !canSend} onClick={() => send({ type: 'continue', sessionId: session.id, version: session.version, messageId: message.id })}><CornerDownRight size={14} aria-hidden="true" /></button>}
                  </>}
                  menu={(activate, records) => <>
                    {rowVoice && author && speechMessage(message) && <button type="button" disabled={generating || (speechJob !== undefined && speechJob.phase !== 'failed')}
                      onClick={() => activate(() => setEditor({ kind: 'speech', target: { sessionId: session.id, messageId: id, instanceId: rowVoice.instanceId,
                        version: session.version, entityRevision: author.revision, globalRevision: state.global.revision } }))}>
                      <AudioLines size={14} aria-hidden="true" />{clip ? '重新生成语音' : '生成语音'}</button>}
                    {rowDrawing && !state.moduleIssues[rowDrawing.instanceId] && <button type="button" disabled={busy || !!active} onClick={() => activate(() => setEditor({ kind: 'illustration', messageId: id, sessionId: session.id }))}><Sparkles size={14} />画一张</button>}
                    <button type="button" disabled={busy || locked || index === 0 || lockedMessage(session.messages[index - 1]?.id)} onClick={() => activate(() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'up' }))}><ArrowUp size={14} aria-hidden="true" />上移消息</button>
                    <button type="button" disabled={busy || locked || index === session.messages.length - 1 || lockedMessage(session.messages[index + 1]?.id)} onClick={() => activate(() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'down' }))}><ArrowDown size={14} aria-hidden="true" />下移消息</button>
                    {records}
                    <button type="button" disabled={busy || !!active || statusPending || generationBlocked} onClick={() => activate(() => {
                      follow.current = true
                      send({ type: 'session.fork', sessionId: session.id, version: session.version, messageId: message.id })
                    })}><GitFork size={14} aria-hidden="true" />从这里分叉</button>
                    {state.generation.continue?.messageId === message.id && <button type="button" aria-haspopup="dialog" onClick={() => activate(() => openPreview({ type: 'continue', messageId: message.id }))}><Layers3 size={14} aria-hidden="true" />预览续写的上下文</button>}
                    {state.generation.regenerate?.messageId === message.id && <button type="button" aria-haspopup="dialog" onClick={() => activate(() => openPreview({ type: 'regenerate', messageId: message.id }))}><Layers3 size={14} aria-hidden="true" />预览重新生成的上下文</button>}
                    {message.author === 'initial' && <details className="message-initialization">
                      <summary><ChevronRight size={14} aria-hidden="true" />开场白初始化来源 · 只读</summary>
                      <pre>{JSON.stringify(message.initialization, null, 2)}</pre>
                    </details>}
                    <div className="message-more-divider" role="separator" />
                    <button type="button" className="danger-button" disabled={busy || locked} onClick={() => activate(() => void (async () => {
                      const hasMemoryWrites = message.runId !== null && state.toolCalls.some((call) =>
                        call.runId === message.runId && call.status === 'succeeded' && call.tool?.moduleId === 'memory'
                        && (call.tool.toolId === 'upsert' || call.tool.toolId === 'delete'))
                      if (await ask({
                        title: '删除消息？',
                        description: '确定删除这条消息吗？',
                        impact: hasMemoryWrites
                          ? '对应工具历史将自动排除上下文，此回复写入且未被后续修改的记忆条目也将一并回滚；原始执行记录和过去的请求快照仍保留。'
                          : '对应工具历史将自动排除上下文，原始执行记录和过去的请求快照仍保留。',
                        warning: '此操作无法撤销。',
                        confirmLabel: '删除消息',
                        destructiveIcon: true,
                      })) send({ type: 'message.delete', sessionId: session.id, version: session.version, messageId: message.id })
                    })())}><Trash2 size={14} aria-hidden="true" />删除消息</button>
                  </>}
                />}
              </article>
              </Fragment>
            })}
            {latestRun?.replyId === null && outcome([latestRun])}
            {state.resourceSurfaces?.map(surface => <section key={surface.instanceId} aria-label={surface.label} className="status-start-panel"><div className="status-start-header"><h3>{surface.label}</h3></div><MessageResources items={surface.resources} /></section>)}
            {entity?.instances.filter(instance => instance.moduleId === statusPanelModuleId &&
              session.context.includedInstances.includes(instance.instanceId) && (session.context.instanceStates[instance.instanceId] ?? instance.enabled) &&
              state.moduleIssues[instance.instanceId]).map(instance => <p key={instance.instanceId} className="warning-box status-start-panel" role="alert">
              状态面板不可用：{state.moduleIssues[instance.instanceId]}
            </p>)}
            {showStartingStatus && statusOperations && <StartingStatusPanel panels={startingPanels} operations={statusOperations}
              selectedId={startingSelection ?? statusPanel?.instanceId} select={selectStartingStatus} locked={statusLocked} />}
          </div></ResourcePlayback.Provider>
          </div>
          <footer className="composer">
            {!atBottom && <div className="scroll-to-bottom-anchor">
              <button type="button" className={`scroll-to-bottom ${active ? 'is-streaming' : ''}`} aria-label="回到底部" title="回到底部" onClick={() => scrollToBottom(true)}>
                <ArrowDown size={15} aria-hidden="true" />
                {active && <span className="activity-dot" aria-hidden="true" />}
              </button>
            </div>}
            {sceneNotice && <p className="hint composer-scene-notice" role="status">{sceneNotice}</p>}
            <div className="composer-shell">
            {(images.length > 0 || references.length > 0) && <div className="composer-attachments">
              {images.map((id, i) => <div key={id} className="composer-image"><AssetImage id={id} alt={`待发送图片 ${i + 1}`} className="composer-image-thumb" /><button type="button" aria-label={`移除图片 ${i + 1}`} onClick={() => setDraftImages(current => ({ ...current, [session.id]: current[session.id].filter(image => image !== id) }))}><X size={13} /></button></div>)}
              {references.map(ref => <div key={`${ref.kind}:${ref.id}`} className="composer-attachment-chip"><span>{referenceLabel(ref)}</span><button type="button" className="text-button" aria-label={`移除草稿引用：${referenceLabel(ref)}`} onClick={() => setDraftRefs(current => ({ ...current, [session.id]: current[session.id].filter(r => r !== ref) }))}>移除</button></div>)}
            </div>}
            <textarea ref={composerRef} aria-label="输入消息" aria-description={submitHint} title={submitHint} rows={1} placeholder={session.messages.length === 1 && session.messages[0].author === 'initial' && state.executions.length === 0 ? '输入回应，或留空点击右侧「生成回复」继续…' : '输入消息…'} value={draft}
              onChange={(event) => setDrafts({ ...drafts, [session.id]: event.target.value })}
              onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || composing.current) return
                if (!event.ctrlKey && !event.metaKey && !event.altKey) {
                  const pair = wrapPairs[event.key]
                  const area = event.currentTarget
                  if (pair && area.selectionStart !== area.selectionEnd) {
                    event.preventDefault()
                    const start = area.selectionStart
                    const end = area.selectionEnd
                    const next = `${draft.slice(0, start)}${pair[0]}${draft.slice(start, end)}${pair[1]}${draft.slice(end)}`
                    setDrafts({ ...drafts, [session.id]: next })
                    requestAnimationFrame(() => {
                      composerRef.current?.setSelectionRange(start + pair[0].length, end + pair[0].length)
                    })
                    return
                  }
                }
                if (event.key === 'Enter' && !event.shiftKey && (!modifierToSubmit || (!event.altKey && (event.ctrlKey || event.metaKey)))) {
                  event.preventDefault(); if (!busy && !active && !importingImages && !generationBlocked && canSend) void submit()
                }
              }} />
            <div className="composer-toolbar">
              <div className="composer-status">
                <AttachImageButton add={ids => attachImages(session.id, ids)} report={setError} pending={setImportingImages} />
                <ContextUsage key={`usage-${session.id}`} state={state} hasDraft={hasDraft}
                  openPreview={() => setEditor({ kind: 'input-preview', intent: composerIntent(), fromUsage: true })}
                  preview={previewFromUsage ? inputPreview : undefined} />
                <ComposerNotices key={`notices-${session.id}`} modelBlocked={!canConnect} chatGptSubscription={state.sessionModel?.provider.kind === 'chatgpt-subscription'} thinkingIssue={thinkingIssue}
                  canResetThinking={state.sessionThinking?.sessionOverride !== null && state.sessionThinking?.sessionOverride !== undefined}
                  blockerId={modelBlockerId} tools={state.tools}
                  resetThinking={() => updateSessionThinking(undefined, session.settings.modelProfileId)}
                  openModelSettings={() => setEditor({ kind: 'global', showModelConnection: true })} />
                {resume?.issue && <span className="hint" role="status">{resume.issue}</span>}
              </div>
              {session.scene && <SceneSpeakerPicker key={session.id} scene={session.scene} entities={state.entities} activeId={active?.speakerId} activity={sceneTurn} modelChooses={modelChoosesSpeaker} disabled={busy || generationBlocked} choose={speakerId => {
                const current = modelChoosesSpeaker && !session.scene!.speakerPinned ? null : session.scene!.nextSpeakerId
                if (speakerId !== current) send({ type: 'session.speaker', sessionId: session.id, version: session.version, speakerId })
                composerRef.current?.focus()
              }} />}
              <div className="composer-actions">
                {resume && !resume.issue && <>
                  <button type="button" className="icon-button composer-preview-entry" aria-label="预览断点续跑的上下文" title="预览断点续跑的上下文" aria-haspopup="dialog" onClick={() => openPreview({ type: 'resume', runId: resume.runId })}><Layers3 size={14} aria-hidden="true" /></button>
                  <Button variant="secondary" className="secondary-button" disabled={busy || statusPending || (statusFailed && resume.result.kind !== 'replace') || generationBlocked || !canSend} onClick={() => send({ type: 'resume', sessionId: session.id, version: session.version, runId: resume.runId })}><Play size={12} />从断点继续</Button>
                </>}
                {!active && !sceneTurn && state.generation.retry && <><button type="button" className="icon-button composer-preview-entry" aria-label="预览重试的上下文" title="预览重试的上下文" aria-haspopup="dialog" onClick={() => openPreview({ type: 'retry', runId: state.generation.retry!.runId })}><Layers3 size={14} aria-hidden="true" /></button><Button variant="secondary" className="secondary-button" disabled={busy || statusPending || (statusFailed && state.generation.retry.result.kind !== 'replace') || generationBlocked || !canSend} onClick={() => send({ type: 'retry', sessionId: session.id, version: session.version, runId: state.generation.retry!.runId })}><RotateCcw size={12} />重试</Button></>}
                <ComposerModelPicker key={session.id} config={state.global} modelProfileId={session.settings.modelProfileId}
                  sessionThinkingLevels={session.settings.thinkingLevels}
                  modelThinking={state.modelThinking} thinking={state.sessionThinking} busy={busy} locked={generationBlocked || !!active || statusPending}
                  onChange={updateSessionModel}
                  onChangeThinking={updateSessionThinking} />
                {!active && !sceneTurn && !!session.scene && session.scene.memberIds.length > 1 && <Button variant="secondary" className="secondary-button" disabled={busy || statusPending || statusFailed || generationBlocked || !canSend}
                  title={`最多接话 ${session.settings.autoReplyLimit ?? defaultAutoReplyLimit} 条，不发送草稿`}
                  onClick={() => send({ type: 'scene.auto-reply', sessionId: session.id, version: session.version })}><Play size={12} />自动接话</Button>}
                {sceneTurn
                  ? <Button disabled={sceneTurn.phase === 'stopping'} onClick={() => send({ type: 'scene.stop-turn', sessionId: session.id, activityId: sceneTurn.id })}><Square size={12} />{sceneTurn.kind === 'auto' ? '停止接话' : '停止生成'}</Button>
                  : active ? <Button disabled={busy} onClick={() => send({ type: 'stop', sessionId: session.id, runId: active.runId })}><Square size={12} />{active.hasRunGrant ? '收回授权并停止' : live?.phase === 'settling' ? '停止处理' : '停止生成'}</Button>
                  : <Button disabled={busy || importingImages || statusPending || statusFailed || generationBlocked || !canSend} title={statusFailed ? '请先重试或跳过状态结算' : activeInlineEdit ? '请先保存或取消正在编辑的消息' : submitHint} aria-describedby={!canSend ? modelBlockerId : undefined} onClick={() => void submit()}>{hasDraft ? <><Send size={12} />发送</> : <><Sparkles size={12} />生成回复</>}</Button>}
              </div>
            </div>
            </div>
          </footer>
          </section>
          {contextOpen && <div id="workspace-context" ref={contextDrawer} className="contents"
            role={activeDrawer === 'context' ? 'dialog' : undefined} aria-modal={activeDrawer === 'context' || undefined} aria-label={activeDrawer === 'context' ? '会话上下文' : undefined}>
            <ContextPanel state={state} send={send} save={perform} edit={editContext} close={() => closeDrawer('context')} disabled={busy}
              openPreview={() => openPreview()} openTools={() => setEditor({ kind: 'tools' })} openEntitySettings={(current) => setEditor({ kind: 'entity', entity: current })}
              create={(mode) => setEditor({ kind: 'custom', session, entry: null, initialMode: mode })}
              include={(instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.hasContextEntries ? setEditor({ kind: 'include', session, instance }) : send({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId })}
              editVariable={(binding) => setEditor({ kind: 'variable', session, binding })} />
          </div>}
          {showingPortrait && entity && <div id="workspace-portrait" ref={portraitDrawer} className="contents"
            role={activeDrawer === 'portrait' ? 'dialog' : undefined} aria-modal={activeDrawer === 'portrait' || undefined} aria-label={activeDrawer === 'portrait' ? '实体侧卡' : undefined}>
            <EntitySidecard key={`${session.id}:${entity.id}`} portraitId={entityPortrait} state={state} disabled={busy}
              openEntitySettings={() => setEditor({ kind: 'entity', entity })}
              openContext={(entryId) => {
                contextJump.current = { entryId }
                setContextOpen(true)
                setPortraitOpen(false)
              }}
              close={() => closeDrawer('portrait')} />
          </div>}
          </div>
        </> : state.scenes.some(scene=>scene.id===selectedGroupId) ? <div className="welcome"><h2>{allEntities.find(item=>item.id===selectedGroupId)?.name}</h2><p>这个场景还没有会话。</p><Button disabled={busy} onClick={()=>send({type:'scene.session',sceneId:selectedGroupId!})}><Plus size={15}/>开始新会话</Button>{error && <p role="alert" className="error-box">{error}</p>}</div> : (() => {
          const defaultModel = state.global.models.find((item) => item.id === state.global.defaultModelProfileId)
          const defaultConnection = defaultModel && state.global.connections.find((item) => item.id === defaultModel.connectionId)
          const modelReady = !!defaultConnection && (
            state.connectionCredentials[defaultConnection.id] === true
            || (defaultConnection.kind === 'openai-compatible' && defaultConnection.authMode === 'none')
          )
          const activePersona = state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId && item.name.trim())
            ?? state.global.personas.find((item) => item.name.trim())
          const hasPracticeEntity = state.entities.some((item) => item.id !== state.guideEntityId && item.name === PRACTICE_ENTITY_NAME)
          return <WorkspaceWelcome
            selected={unavailable ?? entity}
            presets={state.presets}
            modelReady={modelReady}
            defaultModelName={defaultModel?.name ?? '已配置模型'}
            personaName={activePersona?.name.trim() ?? null}
            hasPracticeEntity={hasPracticeEntity}
            guideHidden={state.global.chatPreferences.hideHomeGuide === true}
            error={error}
            busy={busy}
            report={setError}
            start={(item) => send({ type: 'session.create', entityId: item.id })}
            edit={(item) => setEditor({ kind: 'entity', entity: item })}
            create={(initialSource) => setEditor({ kind: 'create', initialSource })}
            openModelSettings={() => setEditor({ kind: 'global', initialPage: 'models', showModelConnection: true })}
            openPersonaSettings={() => setEditor({ kind: 'global', initialPage: 'module:user-persona' })}
            openPractice={() => void openPractice()}
            setGuideHidden={setHomeGuideHidden}
            guide={(prompt) => void openGuide({ prompt })}
          />
        })()}
      </main>
    </div>
    <span className="sr-only" role="status" aria-live="polite">{copiedMessageId ? '已复制消息正文' : ''}</span>
    {editor?.kind === 'attach-image' && state.selection === 'session' && <AttachToChat state={state} image={editor.imageId} close={() => setEditor(null)} attach={target => {
      if (target === 'guide') { void openGuide({ imageId: editor.imageId }); return }
      attachImages(target, [editor.imageId]); setEditor(null)
      if (target !== session?.id) choose(target)
      requestAnimationFrame(() => composerRef.current?.focus())
    }} />}
    {editor?.kind === 'speech' && session?.id === editor.target.sessionId && <SpeechDialog target={editor.target} destination={speechDestination} config={state.global} settings={session.settings}
      replacing={replySpeech.clips.some((clip) => clip.messageId === editor.target.messageId && session.messages.some((message) => message.id === clip.messageId && speechVersion(message) === clip.versionKey))}
      close={() => setEditor(null)} />}
    {editor?.kind === 'illustration' && session?.id === editor.sessionId && drawing && drawingAuthor && <IllustrationDialog messageId={editor.messageId} instance={drawing} entity={drawingAuthor} state={state} close={() => setEditor(null)} refresh={refresh} />}
    {editor && (editor.kind==='invite' || editor.kind==='scene-settings' || editor.kind==='new-scene') && <SceneEditor editor={editor} state={state} save={perform} deleteScene={deleteScene} close={()=>setEditor(null)}/>}
    {confirmDialog}
    {editor?.kind === 'delete' && <DeleteDialog target={editor.target} remove={remove} close={() => setEditor(null)} />}
    {editor?.kind === 'session-title' && <SessionTitleEditor session={editor.session} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'create' && <CreateEditor state={state} initialSource={editor.initialSource} close={() => setEditor(null)} create={perform} save={perform} />}
    {editor?.kind === 'presets' && <PresetManager state={state} initialPresetId={editor.presetId} guide={p => void openGuide({ target: { kind: 'preset', id: p.id, label: p.name } })} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'entity' && <EntityEditor entity={editor.entity} state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'global' && <GlobalSettings state={state} save={perform} close={() => setEditor(null)} initialPage={editor.initialPage} showModelConnection={editor.showModelConnection} />}
    {editor?.kind === 'custom-macros' && editor.session.id === session?.id && <CustomMacroPanel session={editor.session} names={editor.names} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'session-settings' && state.selection === 'session' && <SessionSettings key={state.session.id} state={state} openMembers={editor.openMembers} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'world-books' && session?.id === editor.sessionId && worldBooks &&
      <WorldBookQuickSwitch session={session} binding={worldBooks} books={state.global.worldBooks ?? []} nextActivity={nextBooks}
        activeBooks={active?.worldBooks} includesDraft={hasDraft} save={perform} close={() => setEditor(null)}
        openLibrary={() => setEditor({ kind: 'global', initialPage: `module:${worldBooks.moduleId}` })} />}
    {editor?.kind === 'message' && <MessageEditor session={editor.session} target={editor.target} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'entry' && <EntryEditor session={editor.session} entry={editor.entry} item={editor.item} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'custom' && <CustomEditor session={editor.session} entry={editor.entry} initialMode={editor.initialMode} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'include' && <IncludeEditor session={editor.session} instance={editor.instance} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'variable' && <VariableEditor session={editor.session} binding={editor.binding} save={perform} close={() => setEditor(null)} />}
    {!previewFromUsage && inputPreview}
    {editor?.kind === 'tools' && session && <ToolsEditor state={state} send={send} busy={busy} close={() => setEditor(null)} openSessionSettings={() => setEditor({ kind: 'session-settings' })} openGlobalSettings={(initialPage) => setEditor({ kind: 'global', initialPage })} />}
    {editor?.kind === 'snapshots' && state.selection === 'session' && <RequestHistory key={state.session.id} state={state} close={() => setEditor(null)} />}
  </div></VoiceLibraryOptions.Provider></DrawingPresets.Provider></DialogTheme.Provider>
}
