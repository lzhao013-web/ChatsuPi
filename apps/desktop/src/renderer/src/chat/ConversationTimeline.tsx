import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, AudioLines, Check, ChevronRight, Copy, CornerDownRight, Eye, EyeOff, GitFork, Layers3, Minimize2, Pencil, Pin, PinOff, RotateCcw, Sparkles, Trash2 } from 'lucide-react'
import { conversationRows, defaultCompression, type SessionChatState, type ChatCommand, type RunIntent, type RunProgress, type RunSummary } from '@chatsupi/core/chat-contracts'
import { activeSpeech, speechMessage, speechVersion } from '@chatsupi/core/speech'
import { SpeechAttachment, type useReplySpeech } from './ReplySpeech'
import type { ReadingLayout } from '@chatsupi/core/appearance'
import { resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { openNativeContextMenu } from '../lib/context-menu'
import type { DesktopContextMenuEntry } from '../../../shared/desktop'
import type { useChat } from './useChat'
import { configurationDestinations } from './ConfigurationGuide'
import { InlineMessageEditor } from './ContentEditors'
import { ReplyActivity, runStatusTones } from './ExecutionTrace'
import { ActivityFold } from './ActivityToggle'
import { ProcessingLive, ProcessingTrace, Recovery } from './ProcessingTrace'
import { GenerationStatus } from './GenerationStatus'
import { MarkdownContent } from './MarkdownContent'
import { RegexReply } from './RegexReply'
import { statusPanelModuleId } from '@chatsupi/core/status-panel'
import { StatusReply } from './StatusReply'
import { StatusDock } from './StatusDock'
import type { DrawingJob, Illustration } from '@chatsupi/core/illustration'
import { DrawingStatus, useDrawingJobs } from './DrawingJobs'
import type { SpeechClip, SpeechJob } from '@chatsupi/core/speech'
import { resourceVersion, type ReplyResource } from '@chatsupi/core/entity-content'
import { MessageResources, ResourcePlayback, ResourceValue } from './ResourceValue'
import { MessageFooter } from './MessageFooter'
import { AssetImage, EntityAvatar } from './Appearance'
import { memberSettings } from './settings-targets'
import { formatDateDivider, localDateKey } from './appearance-styles'
import { runStatusNames as statusNames } from './transcript'
import type { useSessionPanels } from './useSessionPanels'
import type { Editor } from './WorkspaceDialogs'
import type { GenerationControls } from './session-controls'

interface Props {
  state: SessionChatState
  readingLayout: ReadingLayout
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'send' | 'setError' | 'historyState' | 'stream'>
  followBottom: () => void
  generation: GenerationControls
  panels: ReturnType<typeof useSessionPanels>
  replySpeech: ReturnType<typeof useReplySpeech>
  perform: (command: ChatCommand) => Promise<void>
  activeInlineEdit: string | null
  setInlineEditId: (id: string | null) => void
  lockedMessage: (id: string | undefined) => boolean
  setEditor: (editor: Editor) => void
  choose: (id: string) => void
  follow: RefObject<boolean>
}

import { activeDrawing, PictureDetails } from './IllustrationDialog'
export const ConversationTimeline = memo(function ConversationTimeline({ state, readingLayout, actions: { busy, send, setError, historyState, stream }, generation, panels, replySpeech, perform, followBottom,
  activeInlineEdit, setInlineEditId, lockedMessage, setEditor, choose, follow }: Props) {
  const { currentEntity: entity, session } = state
  const { canSend, generationBlocked, statusPending, statusFailed } = generation
  // 增量只改变本次运行，其他行继续使用上一次完整读取的引用。
  const history = historyState ?? state
  const active = history.active.find(run => run.sessionId === session.id)
  const live = useSyncExternalStore(stream.subscribe, () => active && stream.current(active))
  const { statusTurns } = panels
  const drawings = useDrawingJobs(session.id, setError)
  useEffect(followBottom, [followBottom, live?.text, live?.thinking, live?.phase, drawings])
  const destinations = useMemo(() => configurationDestinations(history.toolCalls, history), [history])
  const liveDestinations = useMemo(() => {
    if (!active || state.toolCalls === history.toolCalls) return destinations
    const links = configurationDestinations(state.toolCalls.filter(call => call.runId === active.runId), history)
    return links.size ? new Map([...destinations, ...links]) : destinations
  }, [state.toolCalls, active, history, destinations])
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null)
  const { ask, confirmDialog } = useConfirm()
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])
  const copyMessage = useCallback(async (messageId: string, text: string) => {
    if (!text) return
    try {
      await window.chatsupiChat.copyText(text)
      setCopiedMessageId(messageId)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedMessageId((current) => current === messageId ? null : current), 1600)
    } catch { setError('无法写入系统剪贴板，请重试。') }
  }, [setError])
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
  const illustrationsByMessage = useMemo(() => {
    const grouped = new Map<string, Illustration[]>()
    for (const item of history.illustrations ?? []) {
      const list = grouped.get(item.messageId)
      if (list) list.push(item)
      else grouped.set(item.messageId, [item])
    }
    return grouped
  }, [history.illustrations])
  const memoryWriteSet = useMemo(() => new Set(history.memoryWriteMessageIds), [history.memoryWriteMessageIds])
  const clipsByKey = useMemo(() => {
    const map = new Map<string, SpeechClip>()
    for (const clip of replySpeech.clips) map.set(`${clip.messageId}:${clip.versionKey}`, clip)
    return map
  }, [replySpeech.clips])
  const jobsByKey = useMemo(() => {
    const map = new Map<string, SpeechJob>()
    for (const job of replySpeech.jobs) map.set(`${job.messageId}:${job.versionKey}`, job)
    return map
  }, [replySpeech.jobs])
  const unknownRunIds = useMemo(() => {
    const set = new Set<string>()
    for (const call of history.toolCalls) if (call.status === 'unknown') set.add(call.runId)
    return set
  }, [history.toolCalls])
  const requestedClip = replySpeech.clips.find(c => c.id === replySpeech.playId)
  const playingId = requestedClip && session?.messages.some(m => m.id === requestedClip.messageId && speechVersion(m) === requestedClip.versionKey && m.text === requestedClip.sourceText) ? requestedClip.id : undefined
  const statusLocked = busy || !!active || generationBlocked
  const closeInlineEdit = useCallback((messageId: string) => {
    setInlineEditId(null)
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-message-id="${messageId}"] button[aria-label="编辑"]`)?.focus({ preventScroll: true })
    })
  }, [setInlineEditId])
  const latestRun = state.executions.at(-1)
  const rows = useMemo(() => {
    let index = -1, previousDate = ''
    return conversationRows(session.messages, state.executions, state.dismissedRunIds).map((row, rowIndex) => {
      const message = row.message
      const date = message ? localDateKey(message.createdAt) : ''
      const dateLabel = message && date && previousDate !== date ? formatDateDivider(message.createdAt) : ''
      if (message) previousDate = date
      return { ...row, index: message ? ++index : -1, dateLabel, rowIndex }
    })
  }, [session.messages, state.executions, state.dismissedRunIds])
  const outcome = useCallback((state: SessionChatState, attempts: RunSummary[], dismiss?: () => void) => {
    const latest = attempts.at(-1)
    const unfinished = latest && ['failed', 'cancelled', 'interrupted'].includes(latest.status)
    const unknown = attempts.some((run) => unknownRunIds.has(run.id) || (run.id === active?.runId && state.toolCalls.some((call) => call.status === 'unknown' && call.runId === run.id)))
    const recovery = latest?.processing && <><Recovery run={latest} state={state} send={send} openCompression={() => setEditor({ kind: 'compression' })} />{unfinished && <ActivityFold key={latest.id} summary="查看这次处理记录"><ProcessingTrace run={latest} /></ActivityFold>}</>
    const warning = unknown && <p className="warning-box my-2">有工具结果未知，外部操作可能已经发生，请先核实。</p>
    if (dismiss && latest && latest.status !== 'running') {
      const heading = { succeeded: '未产生最终回答', failed: '生成失败', cancelled: '生成已取消', interrupted: '生成已中断' }[latest.status]
      return <header className="execution-summary">
        <div className="execution-summary-row">
          <h3>{heading}</h3>
          <Button type="button" variant="danger-soft" size="sm" disabled={busy} title="移除卡片并排除本轮工具历史，不再从断点继续。执行记录和历史请求仍保留。" onClick={dismiss}><Trash2 size={13} aria-hidden="true" />从聊天中移除</Button>
        </div>
        {latest.error && <p className={`run-notice ${runStatusTones[latest.status]}`}>{latest.error}</p>}
        {recovery}{warning}
      </header>
    }
    return unfinished || unknown || latest?.processing?.recovery ? <div className="reply-outcome">
      {unfinished && <p className={`run-notice my-2 ${runStatusTones[latest.status]}`}>本次尝试：{statusNames[latest.status]}。{latest.error || '未完成输出默认不参与上下文。'}</p>}
      {recovery}{warning}
    </div> : null
  }, [send, busy, unknownRunIds, active?.runId, setEditor])
  const playback = useMemo(() => ({ playId: playingId, consumed: replySpeech.consumed }), [playingId, replySpeech.consumed])
  return <>
    <ResourcePlayback.Provider value={playback}><div className="message-column" data-image-gallery>
      {!rows.length && <div className="empty-conversation"><Sparkles size={28} /><h3>开始这一段对话</h3><p>模块提供默认内容，你决定实际发送什么。</p><button className="text-button" onClick={() => setEditor(session.scene
        ? { kind: 'scene-settings', scene: state.scenes.find(s => s.id === session.scene!.id)! }
        : { kind: 'entity', entity: state.currentEntity })}>{session.scene ? '编辑场景与成员' : '编辑指令与资料'}</button></div>}
      {rows.map(row => {
        const isActiveRow = active?.replyId === row.id
        const rowIllustrations = isActiveRow ? state.illustrations?.filter(p => p.messageId === row.id) : illustrationsByMessage.get(row.id)
        return <TimelineRow key={row.id} row={row} rowCount={rows.length}
          state={isActiveRow ? state : history} destinations={isActiveRow ? liveDestinations : destinations}
          live={isActiveRow ? live : undefined} copied={copiedMessageId === row.id}
          drawingJobs={drawings?.get(row.id)} rowIllustrations={rowIllustrations} memoryWriteSet={memoryWriteSet} clipsByKey={clipsByKey} jobsByKey={jobsByKey}
          {...{ busy, send, setError, readingLayout, replySpeech, perform, activeInlineEdit, setInlineEditId, lockedMessage,
            setEditor, choose, follow, active, canSend, generationBlocked, statusPending, statusFailed, statusTurns,
            inlineByMessage, closeInlineEdit, copyMessage, outcome, ask }} />
      })}
      {latestRun?.replyId === null && outcome(state, [latestRun])}
      {state.resourceSurfaces?.map(surface => <section key={surface.instanceId} aria-label={surface.label} className="status-start-panel" data-image-gallery><div className="status-start-header"><h3>{surface.label}</h3></div><MessageResources items={surface.resources} /></section>)}
      {entity?.instances.filter(instance => instance.moduleId === statusPanelModuleId &&
        session.context.includedInstances.includes(instance.instanceId) && (session.context.instanceStates[instance.instanceId] ?? instance.enabled) &&
        state.moduleIssues[instance.instanceId]).map(instance => <p key={instance.instanceId} className="warning-box status-start-panel" role="alert">
        状态面板不可用：{state.moduleIssues[instance.instanceId]}
      </p>)}
      <StatusDock key={session.id} panels={panels} session={session} send={send} locked={statusLocked} />
    </div></ResourcePlayback.Provider>
    <span className="sr-only" role="status" aria-live="polite">{copiedMessageId ? '已复制消息正文' : ''}</span>
    {confirmDialog}
  </>
})

type RowProps = Omit<Props, 'generation' | 'actions' | 'panels' | 'followBottom'> & Pick<Props['actions'], 'busy' | 'send' | 'setError'> &
  Pick<GenerationControls, 'active' | 'canSend' | 'generationBlocked' | 'statusPending' | 'statusFailed'> & {
    live?: RunProgress
    row: ReturnType<typeof conversationRows>[number] & { index: number; rowIndex: number; dateLabel: string }
    rowCount: number
    copied: boolean
    statusTurns: Props['panels']['statusTurns']
    destinations: ReturnType<typeof configurationDestinations>
    inlineByMessage: Map<string, ReplyResource[]>
    rowIllustrations?: Illustration[]
    drawingJobs?: DrawingJob[]
    memoryWriteSet: Set<string>
    clipsByKey: Map<string, SpeechClip>
    jobsByKey: Map<string, SpeechJob>
    closeInlineEdit: (id: string) => void
    copyMessage: (id: string, text: string) => Promise<void>
    outcome: (state: SessionChatState, attempts: RunSummary[], dismiss?: () => void) => ReactNode
    ask: ReturnType<typeof useConfirm>['ask']
  }

const TimelineRow = memo(function TimelineRow({ row, rowCount, live, copied, state, busy, send, setError,
  readingLayout, perform, activeInlineEdit, setInlineEditId, lockedMessage, setEditor, choose, follow,
  active, canSend, generationBlocked, statusPending, statusFailed, statusTurns, destinations, inlineByMessage,
  rowIllustrations, drawingJobs, memoryWriteSet, clipsByKey, jobsByKey, closeInlineEdit, copyMessage, outcome, ask }: RowProps) {
  const { currentEntity: entity, session } = state
  const { id, message, attempts, detached, index, rowIndex, dateLabel } = row
  const statusLocked = busy || !!active || generationBlocked
  const openPreview = (intent: RunIntent) => setEditor({ kind: 'input-preview', intent })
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
  const destinationLinks = (runs: RunSummary[]) => runs.flatMap(run => Array.from(destinations?.get(run.id) ?? [], ([key, ref]) => <button key={`${run.id}:${key}`} type="button" className="text-button" onClick={() => {
    if (ref.kind === 'session') choose(ref.id)
    else if (ref.kind === 'global') setEditor({ kind: 'global', initialPage: ref.page })
    else if (ref.kind === 'scene') setEditor({ kind: 'scene-settings', scene: state.scenes.find(s => s.id === ref.id)! })
    else if (ref.kind === 'preset') setEditor({ kind: 'presets', presetId: ref.id })
    else setEditor({ kind: 'entity', entity: state.entities.find(e => e.id === ref.id)! })
  }}>打开「{ref.label}」</button>))
  async function deleteAfter(index: number, rowIndex: number) {
    const count = session.messages.length - index - 1
    const cards = rowCount - rowIndex - 1 - count
    const writes = memoryWriteSet
    const rollback = session.messages.slice(index + 1).some(item => writes.has(item.id))
    if (await ask({
      title: '删除后续消息？',
      description: `保留第 ${index + 1} 条消息及之前的内容，删除后面的 ${count} 条消息${cards ? `并移除 ${cards} 张执行卡片` : ''}。`,
      impact: `对应语音、插画和绘图任务将移除，关联工具历史将从上下文排除。已提交的绘图仍可能计费。${rollback ? '这些回复写入且未被后续修改的记忆也会回滚。' : ''}原始执行记录和历史请求仍保留。`,
      warning: '此操作无法撤销。', confirmLabel: '删除后续消息', tone: 'danger', destructiveIcon: true,
    })) send({ type: 'message.deleteAfter', sessionId: session.id, version: session.version, messageId: session.messages[index].id })
  }
  async function removeSpeech(clipId: string, sessionId: string) {
    if (!await ask({ title: '删除语音？', description: '只删除这段音频，消息和参考音频保留。', confirmLabel: '删除语音', cancelLabel: '取消', tone: 'danger' })) return
    try { await window.chatsupiSpeech.remove(sessionId, clipId) }
    catch (error) { setError(error instanceof Error ? error.message : '删除语音失败。') }
  }
  const generating = active?.replyId === id && !((live?.phase === 'settling' || live?.phase === 'attaching') && message?.runId === active.runId)
  const authorId=message?.speaker?.id ?? attempts.at(-1)?.speakerId ?? session.entityId
  const author=state.memberViews?.[authorId]?.entity ?? state.entities.find(e=>e.id===authorId)
  const displayMode = resolveReplyDisplayMode(author?.replyDisplayMode, session.settings.replyDisplayMode)
  const memberView=state.memberViews?.[authorId]
  const rowSession=memberView ? {...session,entityId:authorId,context:memberView.context} : session
  const rowVoice=author && activeSpeech(author,rowSession)
  const rowDrawing=author && activeDrawing(author,rowSession)
  const snapshots = statusTurns.get(id)
  const extending = generating && active.result.kind === 'extend'
  const renderText = (text: string, streaming = false) => <RegexReply text={text} streaming={streaming} className={streaming ? 'message-text chat-prose streaming-text' : 'message-text chat-prose'}
    depth={index < 0 ? 0 : session.messages.length - index - 1} rules={generating ? (extending && message?.author !== 'model' ? [] : active.regexRules) : session.scene ? session.scene.rulesBySpeaker?.[authorId] ?? [] : state.replyRegex.rules}
    issue={generating ? undefined : session.scene ? session.scene.ruleIssues?.[authorId] ?? null : state.replyRegex.issue} copy={message && !generating ? (shown) => void copyMessage(id, shown) : undefined} />
  if (!message) return <article key={id} className="message-card from-assistant execution-message" aria-label="助手执行记录" data-testid="execution-message" data-reply-id={id}>
    {session.scene && <div className="message-meta"><strong>{author?.name}</strong></div>}
    {detached && <div className="message-meta">原定位消息已删除</div>}
    {outcome(state, attempts, generating ? undefined : () => send({ type: 'execution.dismiss', sessionId: session.id, runId: attempts.at(-1)!.id }))}
    <ReplyActivity {...{ attempts, message, state, send, busy, renderText, displayMode }} live={generating ? live : undefined}>{liveContent(id, renderText)}</ReplyActivity>
    {!!destinations?.get(attempts.at(-1)?.id ?? '')?.size && <div className="reply-footer">{destinationLinks(attempts)}</div>}
    <MessageResources items={inlineByMessage.get(id)?.filter(r => attempts.some(a => a.id === r.versionKey)) ?? []} />
    {rowIllustrations?.filter(p => attempts.some(a => a.id === p.runId)).map(p => <PictureDetails key={p.id} picture={p} onAttach={() => setEditor({ kind: 'attach-image', imageId: p.id })} />)}
  </article>
  const entry = state.messageEntries[message.id]
  const role = entry.mode.kind === 'system' ? 'system' : entry.mode.role
  const roleLabel = role === 'system' ? '已移入系统区'
    : message.author === 'manual' || role !== (message.author === 'user' ? 'user' : 'assistant')
      ? role === 'user' ? '作为用户消息' : '作为助手消息' : null
  const showMeta = !!roleLabel || message.edited || !entry.enabled || message.status !== 'complete'
  const authorLabel = message.author === 'user' ? '你的消息' : message.author === 'manual' ? '手动消息' : `${message.speaker?.name ?? entity?.name}的回复`
  const locked = lockedMessage(message.id)
  const protectedIds = session.context.compression?.protectedIds ?? []
  const pinned = protectedIds.includes(message.id)
  const compressionLocked = busy || !!active || statusPending || generationBlocked
  const isInlineEditing = activeInlineEdit === message.id
  const isLatestReply = rowIndex === rowCount - 1 && message.author !== 'user' && !generating
  const voiceVersion = speechVersion(message)
  const speechKey = `${id}:${voiceVersion}`
  const clip = clipsByKey.get(speechKey)
  const speechJob = jobsByKey.get(speechKey)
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
      {outcome(state, attempts)}
    </>
  const deleteCurrentMessage = () => void (async () => {
    const hasMemoryWrites = memoryWriteSet.has(message.id)
    if (await ask({
      title: '删除消息？',
      description: rowIllustrations?.length || drawingJobs?.length ? '删除这条消息也将移除对应插画和绘图任务。已提交的绘图仍可能计费。' : '确定删除这条消息吗？',
      impact: hasMemoryWrites
        ? '对应工具历史将自动排除上下文，此回复写入且未被后续修改的记忆条目也将一并回滚；原始执行记录和过去的请求快照仍保留。'
        : '对应工具历史将自动排除上下文，原始执行记录和过去的请求快照仍保留。',
      warning: '此操作无法撤销。',
      confirmLabel: '删除消息',
      destructiveIcon: true,
    })) send({ type: 'message.delete', sessionId: session.id, version: session.version, messageId: message.id })
  })()
  const canRegenerate = state.generation.regenerate?.messageId === message.id
  const canContinue = state.generation.continue?.messageId === message.id
  const isCompressedHidden = !!session.context.hiddenMessages?.includes(message.id)
  const speaker = session.scene && message.speaker
  const profile = speaker && memberSettings(state, state.scenes.find(s => s.id === session.scene?.id), speaker.id)
  return <Fragment key={id}>
    {dateLabel && <div className="message-date-divider" role="separator" aria-label={dateLabel}><span>{dateLabel}</span></div>}
    <article aria-label={authorLabel} data-testid="chat-message" data-message-id={message.id} data-reply-id={message.author === 'model' ? message.id : undefined} className={`message-card ${message.author === 'user' ? 'from-user' : 'from-assistant'} ${!entry.enabled ? 'is-excluded' : ''} ${isLatestReply ? 'is-latest-reply' : ''} ${isInlineEditing ? 'is-inline-editing' : ''}`}
      onContextMenu={isInlineEditing ? undefined : (event) => {
        const menuEntries: DesktopContextMenuEntry[] = [
          { id: 'copy', label: '复制消息', disabled: !message.text },
          { id: 'edit', label: '编辑消息', disabled: busy || locked },
          { id: 'toggle-context', label: entry.enabled ? '从上下文排除' : '恢复参与上下文', disabled: busy || locked },
          ...(canRegenerate ? [{ id: 'regenerate', label: '重新生成回复', disabled: busy || !!active || statusPending || generationBlocked || !canSend }] : []),
          ...(canContinue ? [{ id: 'continue', label: '续写末尾回复', disabled: busy || !!active || statusPending || statusFailed || generationBlocked || !canSend }] : []),
          { type: 'separator' },
          { id: 'fork', label: '从这里分叉', disabled: busy || !!active || statusPending || generationBlocked },
          ...(!isCompressedHidden ? [
            { id: 'compress', label: '压缩到这里', disabled: compressionLocked },
            { id: 'protect', label: pinned ? '取消保护' : '保护此消息', disabled: compressionLocked },
          ] : []),
          { type: 'separator' },
          ...(index < session.messages.length - 1 ? [{ id: 'delete-after', label: '从此条后删除', danger: true, disabled: statusLocked || statusPending }] : []),
          { id: 'delete', label: '删除消息', danger: true, disabled: busy || locked },
        ]
        void openNativeContextMenu(event, menuEntries, {
          copy: () => void copyMessage(message.id, message.text),
          edit: () => setInlineEditId(message.id),
          'toggle-context': () => send({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text: message.text, role, enabled: !entry.enabled }),
          regenerate: () => send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: message.id }),
          continue: () => send({ type: 'continue', sessionId: session.id, version: session.version, messageId: message.id }),
          fork: () => {
            follow.current = true
            send({ type: 'session.fork', sessionId: session.id, version: session.version, messageId: message.id })
          },
          compress: () => setEditor({ kind: 'compression', throughMessageId: message.id }),
          protect: () => send({
            type: 'compression.configure',
            sessionId: session.id,
            version: session.version,
            settings: session.context.compression?.settings ?? defaultCompression,
            protectedIds: pinned ? protectedIds.filter(item => item !== message.id) : [...protectedIds, message.id],
          }),
          'delete-after': () => void deleteAfter(index, rowIndex),
          delete: deleteCurrentMessage,
        })
      }}>
    {speaker && (profile ? <button type="button" className="scene-author" aria-haspopup="dialog" disabled={busy}
      title={`编辑${speaker.name}的${profile.kind === 'entity' ? '实体' : '场景成员'}设置`} onClick={() => setEditor(profile)}>
      <EntityAvatar entity={author ?? speaker} />{speaker.name}
    </button> : <div className="scene-author"><EntityAvatar entity={author ?? speaker} />{speaker.name}</div>)}
    {message.author === 'user' && !isInlineEditing
      ? readingLayout === 'continuous' ? <div className="reading-user-text">{content}</div> : <div className="user-message-bubble" data-testid="user-message-bubble">{content}</div>
      : content}
    <MessageResources items={remainingInlineResources} />
    {drawingJobs?.map(job => <DrawingStatus key={job.id} sessionId={session.id} job={job} otherVersion={job.versionKey !== resourceVersion(message)} report={setError} />)}
    {rowIllustrations?.filter(p => p.runId === message.runId && p.greetingIndex === (message.author === 'initial' ? message.greetingIndex ?? 0 : 0)).map(p => <PictureDetails key={p.id} picture={p} onAttach={() => setEditor({ kind: 'attach-image', imageId: p.id })} />)}
    {active?.runId === message.runId && live?.phase === 'attaching' && attempts.find(r => r.id === message.runId) && <ProcessingLive run={attempts.find(r => r.id === message.runId)!} phase="attaching" step={active.processingStep} />}

    {(clip || speechJob) && <SpeechAttachment key={`${id}:${voiceVersion}`} {...{ clip }} job={speechJob}
      audio={speechAudioResource ? <ResourceValue result={speechAudioResource.content} label={speechAudioResource.label} playback /> : undefined}
      stale={clip?.sourceText !== message.text} sessionId={session.id} remove={(clipId) => void removeSpeech(clipId, session.id)} report={setError} />}
    {snapshots && <StatusReply key={message.runId} snapshots={snapshots} />}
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
        {!session.context.hiddenMessages?.includes(message.id) && <>
          <button type="button" disabled={compressionLocked} aria-haspopup="dialog" onClick={() => activate(() => setEditor({ kind: 'compression', throughMessageId: message.id }))}>
            <Minimize2 size={14} aria-hidden="true" />压缩到这里</button>
          <button type="button" disabled={compressionLocked} title={`仅影响${session.scene ? `「${entity.name}」` : '当前会话'}的历史压缩。保护已压缩的消息会暂停对应摘要。`}
            onClick={() => activate(() => send({ type: 'compression.configure', sessionId: session.id, version: session.version,
              settings: session.context.compression?.settings ?? defaultCompression,
              protectedIds: pinned ? protectedIds.filter(id => id !== message.id) : [...protectedIds, message.id] }))}>
            {pinned ? <><PinOff size={14} aria-hidden="true" />取消保护</> : <><Pin size={14} aria-hidden="true" />保护此消息</>}</button>
        </>}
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
        {index < session.messages.length - 1 && <button type="button" className="danger-button" disabled={statusLocked || statusPending}
          onClick={() => activate(() => void deleteAfter(index, rowIndex))}><Trash2 size={14} aria-hidden="true" />从此条后删除</button>}
        <button type="button" className="danger-button" disabled={busy || locked} onClick={() => activate(deleteCurrentMessage)}><Trash2 size={14} aria-hidden="true" />删除消息</button>
      </>}
    />}
  </article>
  </Fragment>
})
