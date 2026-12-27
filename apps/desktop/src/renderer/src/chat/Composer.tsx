import { useId, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject, type ReactNode } from 'react'
import { ArrowUpRight, ArrowDown, Layers3, Minimize, Play, RotateCcw, Send, Sparkles, Square, X } from 'lucide-react'
import type { ContextBudget, SessionChatState, RunIntent } from '@chatsupi/core/chat-contracts'
import { defaultAutoReplyLimit } from '@chatsupi/core/configuration'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { tooltipProps } from '../components/ui/tooltip'
import { isMacPlatform } from '../lib/shortcuts'
import type { useChat } from './useChat'
import { referenceLabel } from './ConfigurationGuide'
import { ContextUsage } from './ContextUsage'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ComposerNotices } from './ComposerNotices'
import { AttachImageButton, importImageFiles } from './ChatImages'
import { AssetImage } from './Appearance'
import { SceneSpeakerPicker } from './SceneSpeakerPicker'
import type { useComposerDraft } from './useComposerDraft'
import type { Editor } from './WorkspaceDialogs'
import type { GenerationControls } from './session-controls'

const wrapPairs: Record<string, [string, string]> = {
  '"': ['"', '"'],
  '“': ['“', '”'],
  '「': ['「', '」'],
  '『': ['『', '』'],
  '*': ['*', '*'],
}

interface Props {
  state: SessionChatState
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'execute' | 'send' | 'setError' | 'patchSessionSettings' | 'sceneNotices'>
  draftState: ReturnType<typeof useComposerDraft>
  generation: GenerationControls
  setEditor: (editor: Editor) => void
  setupPractice?: () => void
  editing: boolean
  atBottom: boolean
  scrollToBottom: (smooth: boolean) => void
  follow: RefObject<boolean>
  inputPreview: ReactNode
  draftBudget?: ContextBudget | null
  exitImmersive?: () => void
}

export function Composer({ state, actions, draftState, generation, setEditor, setupPractice, editing, atBottom, scrollToBottom, follow, inputPreview, exitImmersive, draftBudget }: Props) {
  const { session, sceneTurn } = state
  const { busy, execute, send, setError, patchSessionSettings, sceneNotices } = actions
  const { active, phase, generationBlocked, canSend, canConnect, statusPending, statusFailed, modelChoosesSpeaker } = generation
  const { images, references, text: draft, hasDraft, intent: composerIntent, composing, composerRef, attachImages } = draftState
  const [importingImages, setImportingImages] = useState(false)
  const [draggingImages, setDraggingImages] = useState(false)
  const dragDepth = useRef(0)
  const modelBlockerId = useId()
  const placeholder = !session.scene && session.entityId === state.guideEntityId && !session.messages.length
    ? '比如：我想创建一个写作助手，该从哪里开始？'
    : session.messages.length === 1 && session.messages[0].author === 'initial' && state.executions.length === 0
      ? '输入回应，或留空点击右侧「生成回复」继续…' : '输入消息…'
  const attachFiles = (files: File[]) => {
    if (importingImages) return
    const targetSessionId = session.id
    void importImageFiles(files, ids => attachImages(targetSessionId, ids), setError, setImportingImages)
  }
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(event.clipboardData.items ?? [])
    const imageFiles = items.filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => file !== null)
    const files = imageFiles.length ? imageFiles : Array.from(event.clipboardData.files ?? []).filter(file => file.type.startsWith('image/'))
    if (!files.length) return
    // 同时含纯文本（例如从网页复制图文）时保留默认文字粘贴，避免吞掉正文。
    if (event.clipboardData.getData('text/plain')) return
    event.preventDefault()
    attachFiles(files)
  }
  const hasFiles = (event: DragEvent<HTMLDivElement>) => Array.from(event.dataTransfer.types ?? []).includes('Files')
  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDraggingImages(true)
  }
  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDraggingImages(false)
  }
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDraggingImages(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    const imageFiles = dropped.filter(file => file.type.startsWith('image/') || /\.(?:png|jpe?g)$/iu.test(file.name))
    if (!imageFiles.length) {
      setError('请拖入 PNG 或 JPEG 图片文件。')
      return
    }
    attachFiles(imageFiles)
  }
  const openPreview = (intent: RunIntent = composerIntent()) => setEditor({ kind: 'input-preview', intent })
  const autoReplyHint = `最多接话 ${session.settings.autoReplyLimit ?? defaultAutoReplyLimit} 条，不发送草稿。成员可按授权调用工具。`
  const resume = !active && !sceneTurn ? state.generation.resume : null
  const retry = !active && !sceneTurn ? state.generation.retry : null
  const canResumeAction = Boolean(resume && !resume.issue)
  const recoveryMessage = canResumeAction && retry ? '上一轮未完成，可从断点继续或重试。'
    : canResumeAction ? '上一轮在断点暂停，可继续生成。'
      : retry?.compressionFailed ? '上一轮自动压缩失败，可跳过本次压缩继续，或重试。'
        : retry ? '上一轮回复未保存，可以直接重试。'
          : null
  const sceneNotice = sceneNotices[session.id]
  const submit = async () => {
    if (statusPending || statusFailed || sceneTurn) return
    try {
      const result = await execute({ ...composerIntent(), sessionId: session.id, version: session.version })
      if (result.kind === 'run') draftState.sent(session.id)
      follow.current = true
    } catch (cause) { setError(cause instanceof Error ? cause.message : hasDraft ? '发送失败' : '生成失败') }
  }
  const modifierToSubmit = state.global.chatPreferences.sendShortcut === 'modifier-enter'
  const submitHint = modifierToSubmit ? 'Ctrl/Cmd+Enter 提交，Enter 换行' : 'Enter 提交，Shift+Enter 换行'
  const scene = state.scenes.find(s => s.id === session.scene?.id)
  const memberModel = session.scene?.options?.members?.[session.entityId]?.modelProfileId
  const thinkingIssue = state.sessionThinking?.issue ?? null
  const updateSessionModel = (modelProfileId: string): Promise<void> => {
    return patchSessionSettings({ type: 'session.model', sessionId: session.id, version: session.version, modelProfileId })
  }
  const updateSessionThinking = (thinkingLevel: SessionThinkingLevel | undefined, modelProfileId: string): Promise<void> => {
    return patchSessionSettings({ type: 'session.thinking', sessionId: session.id, version: session.version, modelProfileId, level: thinkingLevel ?? null })
  }
  return <footer className="composer">
    {!atBottom && <div className="scroll-to-bottom-anchor">
      <button type="button" className={`scroll-to-bottom ${active ? 'is-streaming' : ''}`} aria-label="回到底部" title="回到底部" {...tooltipProps({ label: '回到底部', side: 'top' })} onClick={() => scrollToBottom(true)}>
        <ArrowDown size={15} aria-hidden="true" />
        {active && <span className="activity-dot" aria-hidden="true" />}
      </button>
    </div>}
    {sceneNotice && <p className="hint composer-scene-notice" role="status">{sceneNotice}</p>}
    {!active && !sceneTurn && (draftBudget?.level === 'high' || draftBudget?.level === 'full') && <div className="composer-budget" role="status">
      {draftBudget.level === 'full' ? '含草稿的输入预计已达或超出窗口。' : '含草稿的输入接近上限。'}
      <button className="text-button" type="button" onClick={() => openPreview()}>预览与整理</button>
    </div>}
    {(canResumeAction || retry || resume?.issue) && <div className="composer-recovery">
      <div className="composer-recovery-copy">
        <span className={`composer-recovery-dot${resume?.issue ? ' is-warning' : ''}`} aria-hidden="true" />
        {resume?.issue
          ? <span className="hint" role="status">{resume.issue}</span>
          : <span className="composer-recovery-text">{recoveryMessage}</span>}
      </div>
      {(canResumeAction || retry) && <div className="composer-recovery-actions">
        {canResumeAction && resume && <>
          <button type="button" className="icon-button composer-preview-entry" aria-label="预览断点续跑的上下文" title="预览断点续跑的上下文" {...tooltipProps({ label: '预览断点续跑的上下文', side: 'top' })} aria-haspopup="dialog" onClick={() => openPreview({ type: 'resume', runId: resume.runId })}><Layers3 size={14} aria-hidden="true" /></button>
          <Button variant="tinted" size="sm" disabled={busy || statusPending || (statusFailed && resume.result.kind !== 'replace') || generationBlocked || !canSend} onClick={() => send({ type: 'resume', sessionId: session.id, version: session.version, runId: resume.runId })}><Play size={12} />从断点继续</Button>
        </>}
        {retry && <>
          {retry.compressionFailed && <>
            <button type="button" className="icon-button composer-preview-entry" aria-label="预览跳过压缩后的上下文" title="预览跳过压缩后的上下文" {...tooltipProps({ label: '预览跳过压缩后的上下文', side: 'top' })} aria-haspopup="dialog" onClick={() => openPreview({ type: 'retry', runId: retry.runId, skipAutoCompression: true })}><Layers3 size={14} aria-hidden="true" /></button>
            <Button variant="tinted" size="sm" disabled={busy || statusPending || (statusFailed && retry.result.kind !== 'replace') || generationBlocked || !canSend} onClick={() => send({ type: 'retry', sessionId: session.id, version: session.version, runId: retry.runId, skipAutoCompression: true })}><Play size={12} />跳过本次压缩并继续</Button>
          </>}
          <button type="button" className="icon-button composer-preview-entry" aria-label="预览重试的上下文" title="预览重试的上下文" {...tooltipProps({ label: '预览重试的上下文', side: 'top' })} aria-haspopup="dialog" onClick={() => openPreview({ type: 'retry', runId: retry.runId })}><Layers3 size={14} aria-hidden="true" /></button>
          <Button variant="secondary" size="sm" disabled={busy || statusPending || (statusFailed && retry.result.kind !== 'replace') || generationBlocked || !canSend} onClick={() => send({ type: 'retry', sessionId: session.id, version: session.version, runId: retry.runId })}><RotateCcw size={12} />重试</Button>
        </>}
      </div>}
    </div>}
    <div className="composer-shell" data-dragging={draggingImages || undefined}
      onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
    {(images.length > 0 || references.length > 0) && <div className="composer-attachments">
      {images.map((id, i) => <div key={id} className="composer-image"><AssetImage id={id} alt={`待发送图片 ${i + 1}`} className="composer-image-thumb" /><button type="button" aria-label={`移除图片 ${i + 1}`} onClick={() => draftState.removeImage(session.id, id)}><X size={13} /></button></div>)}
      {references.map(ref => <div key={`${ref.kind}:${ref.id}`} className="composer-attachment-chip"><span>{referenceLabel(ref)}</span><button type="button" className="text-button" aria-label={`移除草稿引用：${referenceLabel(ref)}`} onClick={() => draftState.removeReference(session.id, ref)}>移除</button></div>)}
    </div>}
    <textarea ref={composerRef} aria-label="输入消息" aria-description={submitHint} title={submitHint} rows={1} placeholder={placeholder} value={draft}
      onChange={(event) => draftState.setText(session.id, event.target.value)}
      onPaste={handlePaste}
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
            draftState.setText(session.id, next)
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
        <AttachImageButton disabled={importingImages} add={ids => attachImages(session.id, ids)} report={setError} pending={setImportingImages} />
        {exitImmersive ? <button type="button" className="text-button exit-immersive" title="退出沉浸阅读（Esc）" {...tooltipProps({ label: '退出沉浸阅读', shortcut: 'Esc', side: 'top' })} onClick={exitImmersive}>
          <Minimize size={14} aria-hidden="true" />退出沉浸阅读
        </button> : <ContextUsage key={`usage-${session.id}`} state={state} hasDraft={hasDraft}
          busy={busy || !!active || statusPending || !!sceneTurn || editing}
          openCompression={advanced => setEditor({ kind: 'compression', fromUsage: true, advanced })}
          openPreview={() => setEditor({ kind: 'input-preview', intent: composerIntent(), fromUsage: true })}
          preview={inputPreview} />}
        <ComposerNotices key={`notices-${session.id}`} modelBlocked={!canConnect} chatGptSubscription={state.sessionModel?.provider.kind === 'chatgpt-subscription'} thinkingIssue={thinkingIssue}
          canResetThinking={state.sessionThinking?.sessionOverride !== null && state.sessionThinking?.sessionOverride !== undefined}
          blockerId={modelBlockerId} state={state} openSettings={setEditor}
          switchModel={!memberModel && !busy && !generationBlocked && !active && !statusPending ? updateSessionModel : undefined}
          resetThinking={() => updateSessionThinking(undefined, memberModel ?? session.settings.modelProfileId)}
          openModelSettings={setupPractice ?? (() => setEditor({ kind: 'global', showModelConnection: true,
            initialConnectionId: state.global.models.find(m => m.id === (memberModel ?? session.settings.modelProfileId))?.connectionId }))} />
      </div>
      {session.scene && <SceneSpeakerPicker key={session.id} scene={session.scene} entities={state.entities} activeId={active?.speakerId} activity={sceneTurn} modelChooses={modelChoosesSpeaker} disabled={busy || generationBlocked} choose={speakerId => {
        const current = modelChoosesSpeaker && !session.scene!.speakerPinned ? null : session.scene!.nextSpeakerId
        if (speakerId !== current) send({ type: 'session.speaker', sessionId: session.id, version: session.version, speakerId })
        composerRef.current?.focus()
      }} />}
      <div className="composer-actions">
        {!exitImmersive && memberModel && scene && <button type="button" className="composer-choice" onClick={() => setEditor({ kind: 'scene-settings', scene, memberId: session.entityId, focus: 'model' })}
          title="修改此成员在本场景中的发言模型" aria-haspopup="dialog"><span className="truncate">{session.scene?.names[session.entityId]} · {state.global.models.find(m => m.id === memberModel)?.name}</span><ArrowUpRight size={13} aria-hidden="true" /></button>}
        {!exitImmersive && !memberModel && !state.global.models.length && <button type="button" className="composer-choice" onClick={setupPractice ?? (() => setEditor({ kind: 'global', initialPage: 'models' }))}>配置模型</button>}
        {!exitImmersive && !memberModel && state.global.models.length > 0 && <ComposerModelPicker key={session.id} openSettings={() => setEditor({ kind: 'session-settings', page: 'basic', focus: 'model' })} config={state.global} showToolNotice={state.toolGrants.length > 0 || state.toolGroups.some(group => group.enabled && !group.otherVersion)} modelProfileId={session.settings.modelProfileId}
          sessionThinkingLevels={session.settings.thinkingLevels}
          modelThinking={state.modelThinking} thinking={state.sessionThinking} busy={busy} locked={generationBlocked || !!active || statusPending}
          onChange={updateSessionModel}
          onChangeThinking={updateSessionThinking} />}
        {!active && !sceneTurn && !!session.scene && session.scene.memberIds.length > 1 && <Button variant="quiet" className="composer-auto-reply" disabled={busy || statusPending || statusFailed || generationBlocked || !canSend}
          title={autoReplyHint} {...tooltipProps({ label: '自动接话', detail: autoReplyHint, side: 'top' })}
          onClick={() => send({ type: 'scene.auto-reply', sessionId: session.id, version: session.version })}><Play size={12} />自动接话</Button>}
        {sceneTurn
          ? <Button className="composer-primary" disabled={sceneTurn.phase === 'stopping'} onClick={() => send({ type: 'scene.stop-turn', sessionId: session.id, activityId: sceneTurn.id })}><Square size={15} />{sceneTurn.kind === 'auto' ? '停止接话' : '停止生成'}</Button>
          : active ? <Button className="composer-primary" disabled={busy} onClick={() => send({ type: 'stop', sessionId: session.id, runId: active.runId })}><Square size={15} />{active.hasRunGrant ? '收回授权并停止' : phase === 'settling' ? '停止处理' : '停止生成'}</Button>
          : <Button className="composer-primary" disabled={busy || importingImages || statusPending || statusFailed || generationBlocked || !canSend} title={statusFailed ? '请先重试或跳过状态结算' : editing ? '请先保存或取消正在编辑的消息' : submitHint} {...tooltipProps({ label: statusFailed ? '请先重试或跳过状态结算' : editing ? '请先保存或取消正在编辑的消息' : hasDraft ? '发送消息' : '生成回复', detail: !statusFailed && !editing ? (modifierToSubmit ? 'Enter 换行' : 'Shift+Enter 换行') : undefined, shortcut: !statusFailed && !editing ? (modifierToSubmit ? (isMacPlatform() ? '⌘↩' : 'Ctrl+Enter') : 'Enter') : undefined, side: 'top' })} aria-describedby={!canSend ? modelBlockerId : undefined} onClick={() => void submit()}>{hasDraft ? <><Send size={15} />发送</> : <><Sparkles size={15} />生成回复</>}</Button>}
      </div>
    </div>
    </div>
  </footer>
}
