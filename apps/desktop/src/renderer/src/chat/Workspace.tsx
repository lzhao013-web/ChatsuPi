import { availableMembers, sceneLabel } from './entity-library'
import { OwnerHome, SceneStage } from './SceneHome'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { PreviousBackground, useSessionVisuals } from './SessionVisuals'
import { VisualEffect } from './VisualLook'
import { Maximize, UsersRound, BookOpen, Ellipsis, History, Layers3, Menu, PanelLeftOpen, MessageSquarePlus, Settings, Settings2, Sparkles, UserRound, X } from 'lucide-react'
import { initialGreetings, type ChatCommand, type Scene, type ChatInputPreviewQuery, type RunIntent, type ContextItem, type CustomEntry, type ModuleEntry, type SessionSummary } from '@chatsupi/core/chat-contracts'
import { defaultPortraitLayout, resolveReadingTypography, type EntityAppearance } from '@chatsupi/core/appearance'
import { useReplySpeech } from './ReplySpeech'

import { SceneDeleteDialog, type SceneDeletion } from './SceneDeleteDialog'
import { useActionPopover } from '../components/ui/use-action-popover'
import { DialogTheme } from '../components/ui/dialog-theme'
import { TooltipLayer, tooltipProps } from '../components/ui/tooltip'
import { useMediaQuery } from '../lib/use-media-query'
import { formatShortcut } from '../lib/shortcuts'
import type { AppMenuAction } from '../../../shared/desktop'
import { useChat } from './useChat'
import { sessionReference } from './ConfigurationGuide'
import { WorkspaceWelcome } from './WorkspaceWelcome'
import { GuideStart } from './GuideStart'
import { isCoursePanel, openPracticeGuide } from './practice-guide'
import { PracticeContext } from './PracticeControls'
import { SessionTitleLabel, SessionTitleStatus } from './SessionTitleMotion'
import { ContextPanel } from './ContextPanel'
import { sessionMacroNames } from './CustomMacros'
import { ContextPreviewDialog } from './ContextPreviewDialog'
import { CompressionDialog } from './CompressionDialog'
import { enabledWorldBookBinding } from './SessionWorldBooks'
import { useDraftPreview } from './WorldBookActivity'
import { DrawingPresets } from './IllustrationFields'
import { VoiceLibraryOptions } from './VoicePicker'
import { EntityAvatar, imageUrl, useBackgroundTone } from './Appearance'
import { EntitySidecard } from './EntitySidecard'
import { PortraitLayer } from './PortraitLayer'
import { applyVisualLook, backgroundEffectStyle, resolveBackgroundEffects, resolveEffectiveTheme, resolveEntityPalette, resolveWorkspaceBackgroundTone, typographyStyleVariables } from './appearance-styles'
import { paletteImageWash, paletteVariables } from '../../../shared/appearance-palette'
import { memberSettings } from './settings-targets'
import { SceneAvatar } from './SceneEditor'
import { useWorkspaceDrawers } from './useWorkspaceDrawers'
import { useComposerDraft } from './useComposerDraft'
import { useSessionPanels } from './useSessionPanels'
import { WorkspaceDialogs, type Editor, type OpenGuide } from './WorkspaceDialogs'
import { WorkspaceNavigation, type NavigationItem } from './WorkspaceNavigation'
import { ConversationTimeline } from './ConversationTimeline'
import { Composer } from './Composer'
import { QuickSwitcher } from './QuickSwitcher'
import { SessionFindBar } from './SessionFindBar'
import { ConfigConflictDialog } from './ConfigConflictDialog'
import type { ConfigPublicationConflict } from '@chatsupi/core/config-files'
import type { GenerationControls } from './session-controls'

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

export function Workspace() {
  const actions = useChat()
  const { state, error, setError, busy, tokenRevision, phases, memoryNotices, dismissMemoryNotice, forkNotices, dismissForkNotice, select, execute, send, refresh } = actions
  const [editor, setEditor] = useState<Editor | null>(null)
  const [configConflicts, setConfigConflicts] = useState<ConfigPublicationConflict[]>([])
  const [quickOpen, setQuickOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findFocusToken, setFindFocusToken] = useState(0)
  const [notificationSessionId, setNotificationSessionId] = useState<string | null>(null)
  const [entityId, setEntityId] = useState<string | null>(null)
  const [homeGuideOpen, setHomeGuideOpen] = useState(false)
  const [focusSessionId, setFocusSessionId] = useState<string>()
  const guideHeading = useRef<HTMLHeadingElement>(null)
  const [immersiveSession, setImmersiveSession] = useState<string | null>(null)
  const immersive = !!immersiveSession && immersiveSession === state?.session?.id
  const [inlineEditId, setInlineEditId] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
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
  const sessionVisuals = useSessionVisuals(state)
  const { look } = sessionVisuals
  const selectedScene = state?.scenes.find(s => s.id === (state?.session?.scene?.id ?? selectedEntityId))
  const defaults: EntityAppearance | undefined = selectedScene ? selectedScene.options?.appearance : entity?.appearance
  const appearance = applyVisualLook(defaults, look)
  const chatPalette = useMemo(() => resolveEntityPalette(palette, appearance?.palette), [palette, appearance?.palette])
  const background = allowImageEffects ? appearance?.background ?? state?.global.appearance?.background ?? null : null
  const workspaceTheme = resolveWorkspaceBackgroundTone(effectiveTheme, useBackgroundTone(background))
  const onDarkImage = !!background && workspaceTheme === 'dark'
  useEffect(() => {
    window.chatsupiDesktop?.setTitlebarTheme(workspaceTheme)
  }, [workspaceTheme])
  const baseTheme = useMemo(() => ({ mode: workspaceTheme, style: paletteVariables(palette, workspaceTheme) }), [palette, workspaceTheme])
  const imagePaletteStyle = useMemo(() => onDarkImage && palette
    ? paletteVariables(palette, 'dark', true) as CSSProperties : undefined, [onDarkImage, palette])
  const chatColors = useMemo(() => appearance?.palette
    ? paletteVariables(chatPalette, workspaceTheme, onDarkImage) : undefined,
  [appearance?.palette, chatPalette, workspaceTheme, onDarkImage])
  const entityPortrait = look.portrait?.$image ?? entity?.appearance?.portrait ?? null
  useEffect(() => {
    if (!error.includes('配置存在外部修改冲突')) return
    let active = true
    void window.chatsupiChat.configConflicts().then((list) => {
      if (active && list.length) setConfigConflicts(list)
    }).catch(() => undefined)
    return () => { active = false }
  }, [error])
  const [sceneDeletion, setSceneDeletion] = useState<SceneDeletion>()
  const blockedByEditor = editor !== null || !!sceneDeletion || quickOpen || configConflicts.length > 0
  const drawers = useWorkspaceDrawers(!!state?.session, !!entityPortrait, blockedByEditor, immersive)
  const { contextOpen, setContextOpen, portraitOpen, setPortraitOpen, showingPortrait, navigationOpen,
    setNavigationOpen, navigationCollapsed, activeDrawer, closeDrawer, mobileNavTrigger, desktopNavOpen,
    navigationDrawer, contextDrawer, portraitDrawer, contextTrigger, portraitTrigger, contextJump,
    expandNavigation, collapseNavigation, desktopNavClose, toggleZenMode } = drawers
  const navigationDrawers = useMemo(() => ({ navigationOpen, navigationCollapsed, closeDrawer, collapseNavigation, desktopNavClose }),
    [navigationOpen, navigationCollapsed, closeDrawer, collapseNavigation, desktopNavClose])
  const navigationActions = useMemo(() => ({ busy, send, execute, setError, phases }), [busy, send, execute, setError, phases])
  const more = useActionPopover()
  const openFromMore = (next: Editor) => more.activate(() => setEditor(next))
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const session = state?.session ?? null
  const selectedGroupId = session?.scene?.id ?? selectedEntityId
  const macroNames = useMemo(() => sessionMacroNames(state?.preview), [state?.preview])
  const missingMacros = macroNames.active.filter((name) => !Object.hasOwn(session?.context.customMacros ?? {}, name)).length
  const replySpeech = useReplySpeech(session?.id, setError)
  const memoryNotice = session ? memoryNotices[session.id] : undefined
  const forkNotice = session ? forkNotices[session.id] : undefined
  const sessionId = session?.id, sessionVersion = session?.version
  const draftState = useComposerDraft(sessionId, state?.sessions)
  const { text: draft, hasDraft, composerRef, attachImages, guideDraft, intent: composerIntent } = draftState
  const hasComposerContent = !!draft || hasDraft || !!draftState.references.length
  useLayoutEffect(() => {
    if (!focusSessionId || !sessionId) return
    if (sessionId === focusSessionId) {
      const target = hasComposerContent ? composerRef.current : guideHeading.current ?? composerRef.current
      target?.focus({ preventScroll: true })
    }
    setFocusSessionId(undefined)
  }, [composerRef, focusSessionId, hasComposerContent, sessionId])
  const toggleImmersive = useCallback(() => {
    setImmersiveSession(immersive ? null : sessionId ?? null)
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
  }, [composerRef, immersive, sessionId])
  const openPortrait = () => {
    setImmersiveSession(null)
    setContextOpen(false)
    setPortraitOpen(true)
  }
  const previewQuery = useMemo<ChatInputPreviewQuery | null>(() => editor?.kind === 'input-preview' && sessionId && sessionVersion
    ? { ...editor.intent, sessionId, version: sessionVersion } : null, [editor, sessionId, sessionVersion])
  const openPreview = (intent: RunIntent = composerIntent()) => setEditor({ kind: 'input-preview', intent })
  const worldBooks = session && state ? enabledWorldBookBinding(entity, state.modules, state.moduleIssues) : undefined
  const activeBySession = useMemo(() => new Map(state?.active.map((run) => [run.sessionId, run])), [state?.active])
  const active = session ? activeBySession.get(session.id) : undefined
  const sceneTurn = state?.sceneTurn ?? null
  const modelChoosesSpeaker = !!session?.scene && session.scene.memberIds.length > 1 && session.settings.sceneSpeakerMode === 'model'
  const panels = useSessionPanels(state, draftState, execute, follow)
  const { actionPanels, statusPanel } = panels
  const practicePanel = useMemo(() => statusPanel && isCoursePanel(statusPanel.design), [statusPanel])
  const pendingMessage = actionPanels.find(({ panel }) => panel.current?.state === 'pending')?.panel.current?.messageId
  const statusPending = !!pendingMessage
  const statusFailed = !!state?.statusPanels?.some(panel => panel.current?.state === 'failed' || panel.previousTurn?.state === 'failed')
  const draftPreview = useDraftPreview({ sessionId: worldBooks || state?.contextUsage?.contextWindow ? sessionId : undefined, version: sessionVersion,
    intent: composerIntent(), globalRevision: state?.global.revision, entityRevision: entity?.revision, tokenRevision })
  const nextBooks = hasDraft ? draftPreview : state?.worldBookPreview ?? null
  const visibleBookCount = active ? active.worldBooks.length : nextBooks?.ok ? nextBooks.books.length : null
  const bookStatus = visibleBookCount === null ? nextBooks?.ok === false ? '世界书预览不可用' : '正在检查世界书'
    : `${active ? '本次生成' : '下一次预计'}有 ${visibleBookCount} 本世界书参与`
  const userMessageId = active?.userMessageId
  const targetId = active && (active.result.kind !== 'append' || active.trigger === 'resume') ? active.replyId : null
  const lockedMessage = useCallback((id: string | undefined) => !!id && (pendingMessage === id || userMessageId === id || targetId === id), [pendingMessage, userMessageId, targetId])
  const phase = active && (phases[active.runId] ?? active.phase)
  const activeInlineEdit = inlineEditId && session?.messages.some((item) => item.id === inlineEditId) && !lockedMessage(inlineEditId) ? inlineEditId : null
  const generationBlocked = !!editor || quickOpen || !!activeInlineEdit || sceneTurn !== null
  useEffect(() => { setInlineEditId(null); setImmersiveSession(null); setAtBottom(true); setFindOpen(false) }, [sessionId])
  const showGuideStart = !!session && !session.scene && session.entityId === state?.guideEntityId && !session.messages.length && !state.executions.length && !active
  const followBottom = useCallback(() => {
    if (follow.current && scroll.current) {
      scroll.current.scrollTop = showGuideStart ? 0 : scroll.current.scrollHeight
      setAtBottom(true)
    }
  }, [showGuideStart])
  // 在浏览器派发上一次滚动事件前跟到新底部，避免把审批卡撑高列表误判为用户上翻。
  useLayoutEffect(followBottom, [followBottom, immersive, session?.settings.readingLayout, appearance?.readingLayout, session?.messages.length, session?.id, state?.toolCalls, state?.runSteps, state?.executions])
  const scrollToBottom = useCallback((smooth = true) => {
    const el = scroll.current
    if (!el) return
    follow.current = true
    setAtBottom(true)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced ? 'smooth' : 'auto' })
  }, [])
  const perform = useCallback(async (command: ChatCommand): Promise<void> => { await execute(command) }, [execute])
  const remove = useCallback(async (command: ChatCommand): Promise<void> => {
    try {
      await execute(command)
      if ((command.type === 'scene.delete' || command.type === 'entity.delete') && selectedGroupId === command.id) setEntityId(null)
      if (command.type === 'session.delete' && command.sessionId === session?.id) setEntityId(selectedGroupId)
    }
    catch (cause) { await refresh(); throw cause }
  }, [execute, selectedGroupId, session, refresh])
  const openGuide: OpenGuide = useCallback<OpenGuide>(async ({ target, resumeSessionId, imageId, prompt } = {}) => {
    setEditor(null)
    if (navigationOpen) closeDrawer('navigation')
    follow.current = true
    try {
      const result = await execute({ type: 'guide.open', ...(prompt ? { fresh: true } : { resumeSessionId }) })
      if (result.kind !== 'session') throw new Error('未打开向导会话')
      if (imageId) attachImages(result.id, [imageId])
      if (prompt || target) guideDraft(result.id, target, prompt)
      setFocusSessionId(result.id)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法打开向导') }
  }, [navigationOpen, closeDrawer, execute, attachImages, guideDraft, setError])
  const openPractice = async (newEdition = false) => {
    if (!state) return
    setEditor(null)
    if (navigationOpen) closeDrawer('navigation')
    follow.current = true
    try {
      await openPracticeGuide(state, { select, execute }, newEdition)
      requestAnimationFrame(() => composerRef.current?.focus())
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法开启操作向导') }
  }
  const guideEntityId = state?.guideEntityId, sessions = state?.sessions
  const [previous, setPrevious] = useState<string>()
  const choose = useCallback((id: string | null) => {
    if (!id && sessionId) setPrevious(sessionId)
    if (id && guideEntityId && sessions?.some(s => s.id === id && s.sceneId === guideEntityId)) { void openGuide({ resumeSessionId: id }); return }
    follow.current = true
    if (navigationOpen) closeDrawer('navigation')
    void select(id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败'))
  }, [guideEntityId, sessions, openGuide, navigationOpen, closeDrawer, select, setError, sessionId])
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
  const sessionsByEntity = useMemo(() => {
    const grouped = new Map<string, SessionSummary[]>()
    for (const item of state?.sessions ?? []) {
      const list = grouped.get(item.sceneId)
      if (list) list.push(item)
      else grouped.set(item.sceneId, [item])
    }
    return grouped
  }, [state?.sessions])
  const canConnect = !!session && !!(state?.hasCredential || (state?.sessionModel?.provider.kind === 'openai-compatible' && state?.sessionModel.provider.authMode === 'none'))
  const canSend = canConnect && !(state?.sessionThinking?.issue)
  const generation = useMemo<GenerationControls>(
    () => ({ active, phase, generationBlocked, canConnect, canSend, statusPending, statusFailed, modelChoosesSpeaker }),
    [active, phase, generationBlocked, canConnect, canSend, statusPending, statusFailed, modelChoosesSpeaker],
  )
  const startSession = useCallback((ownerId: string, memberIds?: string[]) => {
    if (!state || busy) return
    if (state.entityLibrary[ownerId]?.sceneId) { setError('场景专属实体只能在所属场景中新建会话。'); return }
    if (!memberIds && state.initialSessions.some(item => item.ownerId === ownerId)) {
      setEditor({ kind: 'initial', ownerId })
      return
    }
    if (navigationOpen) closeDrawer('navigation')
    if (state.scenes.some(scene => scene.id === ownerId)) send({ type: 'scene.session', sceneId: ownerId, memberIds })
    else send({ type: 'session.create', entityId: ownerId })
  }, [state, busy, setError, navigationOpen, closeDrawer, send])
  const triggerNewSession = useEffectEvent(() => {
    if (!state || busy) return
    if (selectedGroupId && selectedGroupId !== state.guideEntityId && (entity || selectedScene)) startSession(selectedGroupId)
    else setEditor({ kind: 'create' })
  })
  const triggerOpenFind = useEffectEvent(() => {
    if (!session) return
    setFindOpen(true)
    setFindFocusToken((token) => token + 1)
  })
  const handleMenuAction = useEffectEvent((action: AppMenuAction) => {
    if (!state) return
    if (action === 'quick-switcher') {
      if (editor) return
      setQuickOpen((open) => !open)
      return
    }
    if (document.querySelector('dialog[open]')) return
    if (action === 'open-settings') {
      setEditor({ kind: 'global' })
    } else if (action === 'new-session') {
      triggerNewSession()
    } else if (action === 'find-in-session') {
      triggerOpenFind()
    } else if (action === 'toggle-navigation') {
      if (!immersive) toggleZenMode()
    } else if (action === 'toggle-immersive') {
      if (session && !activeDrawer) toggleImmersive()
    }
  })
  useEffect(() => window.chatsupiDesktop?.onMenuAction(handleMenuAction), [])
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        if (editor) return
        event.preventDefault()
        if (!event.repeat) setQuickOpen((open) => !open)
        return
      }
      if (document.querySelector('dialog[open]')) return
      if (mod && !event.altKey && !event.shiftKey && event.key === ',') {
        event.preventDefault()
        if (!event.repeat) setEditor({ kind: 'global' })
        return
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        if (!event.repeat) triggerNewSession()
        return
      }
      if (session && mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        if (!event.repeat) triggerOpenFind()
        return
      }
      if (session && !activeDrawer && !document.querySelector(':popover-open') && (
        (immersive && event.key === 'Escape' && !activeInlineEdit) ||
        (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'l')
      )) {
        event.preventDefault()
        if (!event.repeat) toggleImmersive()
        return
      }
      if (!immersive && mod && !event.altKey && !event.shiftKey && event.key === '\\') {
        event.preventDefault()
        toggleZenMode()
        return
      }
      if (!session || !state?.session || busy || active || statusPending || generationBlocked || isEditableTarget(event.target)) return
      const isBracketPrev = (event.altKey && !mod && !event.shiftKey && event.key === '[') || (mod && event.shiftKey && !event.altKey && (event.key === '[' || event.key === '{'))
      const isBracketNext = (event.altKey && !mod && !event.shiftKey && event.key === ']') || (mod && event.shiftKey && !event.altKey && (event.key === ']' || event.key === '}'))
      if (isBracketPrev || isBracketNext) {
        const direction = isBracketPrev ? -1 : 1
        const last = session.messages.at(-1)
        if (!last) return
        if (last.author === 'initial' && !session.forkBaseMessageId && session.messages.length === 1 && state.executions.length === 0) {
          const greetings = initialGreetings(last)
          if (greetings.length > 1) {
            const currentGreeting = last.greetingIndex ?? 0
            const nextGreeting = currentGreeting + direction
            if (nextGreeting >= 0 && nextGreeting < greetings.length) {
              event.preventDefault()
              send({ type: 'message.greeting', sessionId: session.id, version: session.version, messageId: last.id, index: nextGreeting })
            }
          }
          return
        }
        const variants = state.replySelections.find(row => row.replyId === last.id)!.versionRunIds
        const currentIndex = last.runId ? variants.indexOf(last.runId) : -1
        if (variants.length <= 1 || currentIndex < 0) return
        const targetIndex = currentIndex + direction
        if (targetIndex < 0 || targetIndex >= variants.length) return
        event.preventDefault()
        send({ type: 'message.version', sessionId: session.id, version: session.version, messageId: last.id, runId: variants[targetIndex] })
        return
      }
      const isRegenerate = ((event.altKey && !mod && !event.shiftKey) || (mod && event.shiftKey && !event.altKey)) && event.key.toLowerCase() === 'r'
      if (isRegenerate && canSend && state.generation.regenerate) {
        event.preventDefault()
        send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: state.generation.regenerate.messageId })
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [active, activeDrawer, activeInlineEdit, busy, canSend, editor, generationBlocked, immersive, send, session, state, statusPending, toggleImmersive, toggleZenMode])
  const names = useMemo(() => new Map(state?.entities.map(item => [item.id, item.name])), [state?.entities])
  const allEntities = useMemo(() => {
    if (!state) return []
    const items: NavigationItem[] = [...state.entities, ...state.scenes.map(scene => ({ scene, id: scene.id, name: sceneLabel(scene, names) }))]
    for (const item of state.unavailableEntities) items.splice(item.index, 0, item)
    return items
  }, [state, names])
  const deleteScene = useCallback(async (scene: Scene) => {
    if (!state) return false
    const sessions = sessionsByEntity.get(scene.id) ?? []
    const running = sessions.find(item => activeBySession.has(item.id))
    if (running) throw new Error(`请先停止「${running.title}」的生成，再删除场景。`)
    const command = await new Promise<ChatCommand | null>(resolve => setSceneDeletion({ state, scene, resolve }))
    setSceneDeletion(undefined)
    if (!command) return false
    await remove(command)
    return true
  }, [state, sessionsByEntity, activeBySession, remove])
  const isHome = state?.selection === 'none' && !selectedGroupId
  const goHome = useCallback(() => {
    setHomeGuideOpen(false)
    setEntityId(null)
    if (navigationOpen) closeDrawer('navigation')
    if (state?.selection !== 'none') void select(null).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败'))
    else setError('')
  }, [navigationOpen, closeDrawer, state?.selection, select, setError])
  const renderBrand = useCallback((inNavDrawer = false) => <div className="workspace-brand">
    <img className="logo-mark" src="./app-icon.png" alt="ChatsuPi 图标" />
    <h1><button type="button" className="workspace-brand-link" tabIndex={inNavDrawer && activeDrawer === 'navigation' ? -1 : undefined} aria-current={isHome ? 'page' : undefined} title={isHome ? '当前在主页' : '回到主页'} onClick={goHome}>ChatsuPi</button></h1>
  </div>, [activeDrawer, isHome, goHome])
  const navigationBrand = useMemo(() => renderBrand(true), [renderBrand])
  if (!state) return <main className="p-8" role="status">{error || '正在打开本地会话…'}</main>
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
  const backgroundEffects = resolveBackgroundEffects(state.global.appearance, appearance)
  const resolvedTypography = resolveReadingTypography({ ...state.global.appearance?.typography, ...appearance?.typography })
  const typographyStyle = typographyStyleVariables(resolvedTypography)
  const readingLayout = session?.settings.readingLayout ?? appearance?.readingLayout ?? 'chat'
  const owner = selectedScene ?? entity
  const ownerName = selectedScene ? sceneLabel(selectedScene, names)
    : entity?.id === state.guideEntityId && entity?.name === 'ChatsuPi 向导' ? 'AI 向导' : entity?.name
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
  const workspaceStyle = background
    ? ({
        ...baseTheme.style,
        '--workspace-image': `url("${imageUrl(background)}")`,
        ...backgroundEffectStyle(backgroundEffects, paletteImageWash(chatPalette, workspaceTheme)),
      } as CSSProperties)
    : undefined
  const previewFromUsage = (editor?.kind === 'input-preview' || editor?.kind === 'compression') && editor.fromUsage
  const previewBusy = busy || !!active || !!sceneTurn || statusPending || !!activeInlineEdit
  const inputPreview = state.selection === 'session' && (editor?.kind === 'compression'
    ? <CompressionDialog key={`${state.session.id}:${state.session.entityId}`} state={state} save={perform} busy={previewBusy} throughMessageId={editor.throughMessageId} advanced={editor.advanced} onClose={() => setEditor(null)} />
    : previewQuery && <ContextPreviewDialog state={state} save={perform} busy={previewBusy} modelChooses={modelChoosesSpeaker} query={previewQuery} tokenRevision={tokenRevision} onClose={() => setEditor(null)} editSource={(id) => {
    const preview = state.preview
    const item = (preview?.ok ? preview.value.items : preview?.items)?.find((item) => item.entryId === id)
    if (id === 'scene-public' && selectedScene) setEditor({ kind: 'scene-settings', scene: selectedScene, focus: 'background' })
    else if (id === 'scene-situation' && session?.scene) setEditor({ kind: 'session-settings', page: 'basic', focus: 'situation' })
    else if (item) editContext(item)
  }} />)
  return <DialogTheme.Provider value={baseTheme}><DrawingPresets.Provider value={state.global.imagePresets ?? []}><VoiceLibraryOptions.Provider value={state.global}><div className={`workspace ${background ? 'has-background' : ''}`} data-bg-tone={background ? workspaceTheme : undefined} style={workspaceStyle} data-transition={look.transition ?? 'fade'}>
    {session && allowImageEffects && <PreviousBackground key={session.id} id={background} />}
    <div className="workspace-body" data-theme={workspaceTheme} data-immersive={immersive || undefined} style={imagePaletteStyle}>
      {activeDrawer === 'navigation' && <div className="drawer-backdrop navigation-backdrop" aria-hidden="true" onClick={() => closeDrawer('navigation')} />}
      {(activeDrawer === 'context' || activeDrawer === 'portrait') && <div className="drawer-backdrop context-backdrop" aria-hidden="true" onClick={() => closeDrawer(activeDrawer)} />}
      <div ref={navigationDrawer} className="contents" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}
        role={activeDrawer === 'navigation' ? 'dialog' : undefined} aria-modal={activeDrawer === 'navigation' || undefined} aria-label={activeDrawer === 'navigation' ? '导航' : undefined}>
        <WorkspaceNavigation brand={navigationBrand} actions={navigationActions} drawers={navigationDrawers} {...{ state, selectedGroupId, sessionsByEntity, activeBySession,
          allEntities, setEntityId, choose, setEditor, openGuide, deleteScene, startSession }} />
      </div>
      <main className="session-workspace" inert={activeDrawer === 'navigation'} style={{ ...typographyStyle, ...chatColors }}
        data-entity-palette={chatColors ? workspaceTheme : undefined} data-reading-layout={readingLayout}
        data-emphasis={resolvedTypography.emphasisStyle} data-reading-width={resolvedTypography.readingWidth}>
        {((!session && !navigationCollapsed) || immersive) && <div className="window-drag-strip" aria-hidden="true" />}
        {!session && <header className={`welcome-toolbar ${navigationCollapsed ? 'is-desktop-visible' : ''}`}>
          <button ref={mobileNavTrigger} type="button" className="icon-button mobile-navigation" aria-label="打开导航" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
          {navigationCollapsed && <button ref={desktopNavOpen} type="button" className="icon-button desktop-navigation-open" aria-label="展开导航" title="展开导航" {...tooltipProps({ label: '展开导航', shortcut: formatShortcut(['mod', '\\']), side: 'bottom' })} aria-expanded={false} aria-controls="workspace-navigation" onClick={expandNavigation}><PanelLeftOpen size={16} aria-hidden="true" /></button>}
          {renderBrand()}
        </header>}
        {state.selection === 'session' && session ? <>
          <header className="chat-header" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}>
            <div className="chat-title-group" data-navigation-collapsed={navigationCollapsed || undefined}>
              <button ref={mobileNavTrigger} type="button" className="icon-button mobile-navigation" aria-label="打开导航" title="打开导航" {...tooltipProps({ label: '打开导航', side: 'bottom' })} aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
              {navigationCollapsed && <button ref={desktopNavOpen} type="button" className="icon-button desktop-navigation-open" aria-label="展开导航" title="展开导航" {...tooltipProps({ label: '展开导航', shortcut: formatShortcut(['mod', '\\']), side: 'bottom' })} aria-expanded={false} aria-controls="workspace-navigation" onClick={expandNavigation}><PanelLeftOpen size={16} aria-hidden="true" /></button>}
              <div className="chat-identity">
                {session.scene ? <button className="scene-member-trigger" aria-label="成员与发言" aria-haspopup="dialog"
                  title={`成员与发言 · ${session.scene.memberIds.map(id => session.scene!.names[id]).join('、')}`}
                  onClick={() => setEditor({ kind: 'session-settings', page: 'members' })}>
                  <SceneAvatar options={session.scene.options} ids={session.scene.memberIds} entities={state.entities} />
                </button> : <button type="button" aria-label="编辑实体资料" className="shrink-0" onClick={() => setEditor({ kind: 'entity', entity: state.currentEntity, page: 'basic' })}>
                  <EntityAvatar entity={state.currentEntity} guide={session.entityId === state.guideEntityId} className="header-avatar" />
                </button>}
                <button type="button" className="chat-entity-name truncate" title={session.scene ? '场景主页' : '实体主页'} aria-label={`打开${ownerName}主页`}
                  onClick={() => { setEntityId(selectedGroupId); choose(null) }}>{ownerName}</button>
                <span className="chat-title-separator" aria-hidden="true">/</span>
                <h2 className="truncate font-semibold" title={session.title} aria-label={session.title}>
                  <button className="block max-w-full truncate" aria-label={`管理会话：${session.title}`} onClick={() => setEditor({ kind: 'session-settings', page: 'basic' })}>
                    <SessionTitleLabel title={session.title} generating={state.generatingTitles.includes(session.id)} key={session.id} />
                  </button>
                </h2>
              </div>
              {!navigationOpen && state.generatingTitles.includes(session.id) && <SessionTitleStatus />}
            </div>
            <div className="chat-header-actions" role="group" aria-label="会话操作">
              {entityPortrait && <button ref={portraitTrigger} type="button" className="icon-button" aria-label="实体侧卡" title="实体侧卡" {...tooltipProps({ label: '实体侧卡', side: 'bottom' })} aria-expanded={showingPortrait} aria-controls={showingPortrait ? 'workspace-portrait' : undefined} onClick={() => {
                if (portraitOpen) setPortraitOpen(false)
                else openPortrait()
              }}><UserRound size={16} aria-hidden="true" /></button>}
              {worldBooks && <button type="button" className="icon-button world-book-activity-trigger" aria-label="切换世界书" aria-description={bookStatus} title={`切换世界书 · ${bookStatus}`} {...tooltipProps({ label: '切换世界书', detail: bookStatus, side: 'bottom' })} aria-haspopup="dialog" disabled={busy}
                onClick={() => setEditor({ kind: 'session-settings', page: 'context', focus: 'books' })}>
                <BookOpen size={16} aria-hidden="true" />
                {visibleBookCount !== null && visibleBookCount > 0 && <span className="world-book-activity-badge" aria-hidden="true">{visibleBookCount > 99 ? '99+' : visibleBookCount}</span>}
              </button>}
              <button type="button" className="icon-button" aria-label="会话设置" title="会话设置" {...tooltipProps({ label: '会话设置', side: 'bottom' })} aria-haspopup="dialog" onClick={() => setEditor({ kind: 'session-settings' })}><Settings size={16} aria-hidden="true" /></button>
              <button ref={contextTrigger} type="button" className="icon-button" aria-label="上下文" title="上下文" {...tooltipProps({ label: '上下文', side: 'bottom' })} aria-expanded={contextOpen} aria-controls={contextOpen ? 'workspace-context' : undefined} onClick={() => {
                const next = !contextOpen
                setContextOpen(next)
                if (next) setPortraitOpen(false)
              }}><Layers3 size={16} aria-hidden="true" /></button>
              <button type="button" {...more.triggerProps} className="icon-button session-more-trigger" aria-label="更多会话操作" aria-description={missingMacros ? `${missingMacros} 个自定义宏待填写` : undefined} title={missingMacros ? `更多会话操作 · ${missingMacros} 个宏待填写` : '更多会话操作'} {...tooltipProps({ label: '更多会话操作', detail: missingMacros ? `${missingMacros} 个宏待填写` : undefined, side: 'bottom' })}><Ellipsis size={16} aria-hidden="true" />{missingMacros > 0 && <span className="macro-alert-badge" aria-hidden="true">!</span>}</button>
              <div {...more.panelProps} className="session-more-popover" role="group" aria-label="更多会话操作">
                {!session.scene && availableMembers(state).length>1 && <button type="button" disabled={busy || !!active} onClick={()=>openFromMore({ kind: 'invite', session })}><UsersRound size={14}/>邀请成员</button>}
                <button type="button" aria-haspopup="dialog" disabled={busy || active?.result.kind === 'replace' || active?.result.kind === 'extend'} onClick={() => openFromMore({ kind: 'message', session, target: null })}><MessageSquarePlus size={14} aria-hidden="true" />手动插入消息</button>
                <button type="button" aria-haspopup="dialog" onClick={() => openFromMore({ kind: 'session-settings', page: 'context', focus: 'macros' })}><Settings2 size={14} aria-hidden="true" />自定义宏{missingMacros > 0 && <small className="macro-missing">{missingMacros} 项待填写</small>}</button>
                <button type="button" aria-haspopup="dialog" disabled={busy || !!active} onClick={() => openFromMore(selectedScene ? { kind: 'scene-settings', scene: selectedScene, page: 'initial', sourceId: session.id } : { kind: 'entity', entity: state.currentEntity, page: 'initial', sourceId: session.id })}><BookOpen size={14} aria-hidden="true" />{state.initialSessions.some(i => i.sourceId === session.id) ? '管理初始会话' : '转为初始会话…'}</button>
                <button type="button" aria-haspopup="dialog" onClick={() => openFromMore({ kind: 'snapshots' })}><History size={14} aria-hidden="true" />历史请求</button>
                <button type="button" title={`沉浸阅读（${formatShortcut(['mod', 'shift', 'L'])}）`} onClick={() => more.activate(toggleImmersive)}><Maximize size={14} aria-hidden="true" />沉浸阅读</button>
                {(session.scene || session.entityId !== state.guideEntityId) && <button type="button" disabled={busy} onClick={() => more.activate(() => void openGuide({ target: sessionReference(state, state.sessions.find(s => s.id === session.id)!) }))}><Sparkles size={14} />让助手调整此会话</button>}
              </div>
            </div>
          </header>
          <div className="session-body" data-visual-motion={look.motion}>
          <VisualEffect effect={look.effect} />
          {session.scene && (immersive || (!showingPortrait && !contextOpen)) && <SceneStage state={state} speaking={active?.speakerId} />}
          {!session.scene && appearance?.portrait && (immersive || (!showingPortrait && !contextOpen)) && <PortraitLayer motion={look.motion} id={appearance.portrait} layout={appearance.portraitLayout ?? defaultPortraitLayout} open={openPortrait} />}
          <section className="chat-panel" aria-label="当前会话" inert={activeDrawer === 'context' || activeDrawer === 'portrait'}>
          {findOpen && <SessionFindBar messages={session.messages} scrollRef={scroll} focusToken={findFocusToken} onClose={() => { setFindOpen(false); composerRef.current?.focus({ preventScroll: true }) }} />}
          {(error || forkNotice || memoryNotice) && <div className="chat-notices">
            {error && <div role="alert" className="error-box flex items-center justify-between gap-3">
              <span>{error}</span>
              <div className="flex shrink-0 items-center gap-2">
                {error.includes('配置存在外部修改冲突') && <button type="button" className="text-button" onClick={() => void window.chatsupiChat.configConflicts().then((list) => {
                  if (list.length) setConfigConflicts(list)
                  else setError('')
                }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '无法读取冲突列表'))}>处理冲突</button>}
                <button type="button" className="icon-button" aria-label="关闭错误提示" title="关闭错误提示" onClick={() => setError('')}><X size={14} aria-hidden="true" /></button>
              </div>
            </div>}
            {forkNotice && <div role="status" className="warning-box flex items-center justify-between gap-3">
              <span>{forkNotice}</span>
              <button type="button" className="icon-button" aria-label="关闭分叉提醒" onClick={() => dismissForkNotice(session.id)}><X size={14} aria-hidden="true" /></button>
            </div>}
            {memoryNotice && <div role="status" aria-live="polite" data-testid="memory-rollback-notice" className="warning-box flex items-center justify-between gap-3">
              <span>{memoryNotice}</span>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" className="text-button" onClick={() => { setImmersiveSession(null); setContextOpen(true); setPortraitOpen(false) }}>查看记忆本</button>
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
            <PracticeContext.Provider value={practicePanel && !session.scene ? {
              state, canSend, setEditor, followBottom, hasDraft: hasComposerContent,
              openContext: () => { setImmersiveSession(null); setPortraitOpen(false); setContextOpen(true) },
            } : null}>
              <ConversationTimeline key={session.id} finding={findOpen}
                emptyGuide={showGuideStart ? <GuideStart key={String(canConnect)} heading={guideHeading} {...{ state, busy, canConnect, setEditor }}
                  practice={() => void openPractice()} hasDraft={hasComposerContent} prefill={prompt => {
                    draftState.prefill(session.id, prompt)
                    composerRef.current?.focus({ preventScroll: true })
                  }} /> : undefined}
                {...{ state, actions, generation, panels, replySpeech, perform, activeInlineEdit, readingLayout,
                setInlineEditId, lockedMessage, setEditor, choose, follow, followBottom }} />
            </PracticeContext.Provider>
          </div>
          <Composer {...{ state, actions, draftState, generation, setEditor, atBottom, scrollToBottom, follow }} editing={!!activeInlineEdit}
            draftBudget={draftPreview?.budget} exitImmersive={immersive ? toggleImmersive : undefined}
            inputPreview={previewFromUsage ? inputPreview : undefined} />
          </section>
          {contextOpen && <div id="workspace-context" ref={contextDrawer} className="contents"
            role={activeDrawer === 'context' ? 'dialog' : undefined} aria-modal={activeDrawer === 'context' || undefined} aria-label={activeDrawer === 'context' ? '会话上下文' : undefined}>
            <ContextPanel state={state} hasDraft={hasDraft} send={send} save={perform} edit={editContext} close={() => closeDrawer('context')} disabled={busy}
              openPreview={() => openPreview()} openTools={() => setEditor({ kind: 'tools' })} openSettings={setEditor}
              create={(mode) => setEditor({ kind: 'custom', session, entry: null, initialMode: mode })}
              include={(instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.hasContextEntries ? setEditor({ kind: 'include', session, instance }) : send({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId })}
              editVariable={(binding) => setEditor({ kind: 'variable', session, binding })} />
          </div>}
          {showingPortrait && entity && entityPortrait && <div id="workspace-portrait" ref={portraitDrawer} className="contents"
            role={activeDrawer === 'portrait' ? 'dialog' : undefined} aria-modal={activeDrawer === 'portrait' || undefined} aria-label={activeDrawer === 'portrait' ? '实体侧卡' : undefined}>
            <EntitySidecard key={`${session.id}:${entity.id}`} portraitId={entityPortrait} motion={look.motion} state={state} disabled={busy}
              openEntitySettings={() => setEditor(memberSettings(state, selectedScene, entity.id) ?? null)}
              openContext={(entryId) => {
                contextJump.current = { entryId }
                setContextOpen(true)
                setPortraitOpen(false)
              }}
              close={() => closeDrawer('portrait')} />
          </div>}
          </div>
        </> : owner ? <OwnerHome key={owner.id} {...{ state, owner, actions, activeBySession, choose, setEditor, error, previous }}
          start={memberIds => startSession(owner.id, memberIds)} /> :
          <WorkspaceWelcome
            selected={unavailable}
            state={state}
            save={async command => {
              const result = await execute(command)
              if (result.kind === 'session') setFocusSessionId(result.id)
            }}
            allEntities={allEntities}
            openSession={choose}
            newScene={() => setEditor({ kind: 'new-scene' })}
            guideOpen={homeGuideOpen}
            setGuideOpen={setHomeGuideOpen}
            error={error}
            busy={busy}
            report={setError}
            start={item => startSession(item.id)}
            create={(initialSource) => setEditor({ kind: 'create', initialSource })}
            openModelSettings={() => setEditor({ kind: 'global', initialPage: 'models',
              onboarding: !state.global.models.length && !state.sessions.length ? { practice: () => void openPractice() } : undefined })}
            openPersonaSettings={() => setEditor({ kind: 'global', initialPage: 'module:user-persona' })}
            openPractice={() => void openPractice()}
            startNewEdition={() => void openPractice(true)}
            setGuideHidden={setHomeGuideHidden}
            guide={(prompt) => void openGuide({ prompt })}
          />}
      </main>
      <TooltipLayer />
    </div>
    {sceneDeletion && <SceneDeleteDialog {...sceneDeletion} />}
    {quickOpen && <QuickSwitcher
      state={state}
      allEntities={allEntities}
      onClose={() => setQuickOpen(false)}
      onEdit={setEditor}
      onSelectSession={(summary) => { setEntityId(summary.sceneId); choose(summary.id) }}
      onSelectEntity={(item) => {
        setEntityId(item.id)
        if (item.id === state.guideEntityId) void openGuide()
        else choose(null)
      }}
      onGoHome={goHome}
      onOpenSettings={() => setEditor({ kind: 'global' })}
      onOpenSessionSettings={() => setEditor({ kind: 'session-settings' })}
      onCreateEntity={() => setEditor({ kind: 'create' })}
      onOpenLibrary={() => setEditor({ kind: 'library' })}
      onOpenPresets={() => setEditor({ kind: 'presets' })}
      onOpenGuide={() => void openGuide()}
      onToggleContext={() => {
        const next = !contextOpen
        setContextOpen(next)
        if (next) setPortraitOpen(false)
      }}
      onToggleImmersive={toggleImmersive}
      onOpenFind={triggerOpenFind}
    />}
    {!previewFromUsage && inputPreview}
    {editor && <WorkspaceDialogs openScene={id => { setEditor(null); setEntityId(id); choose(null) }} {...{ state, editor, setEditor, actions, perform, remove, choose, deleteScene,
      openGuide, openPractice, replySpeech, draftState, sessionVisuals, nextBooks }} />}
    {configConflicts.length > 0 && <ConfigConflictDialog
      conflicts={configConflicts}
      onResolved={(remaining) => {
        setConfigConflicts(remaining)
        if (!remaining.length) {
          setError('')
          void refresh()
        }
      }}
      onClose={() => setConfigConflicts([])}
    />}
  </div></VoiceLibraryOptions.Provider></DrawingPresets.Provider></DialogTheme.Provider>
}
