import { createContext, Fragment, memo, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, AudioLines, Check, ChevronRight, Copy, CornerDownRight, Eye, EyeOff, GitFork, Layers3, Minimize2, Pencil, Pin, PinOff, RotateCcw, Sparkles, Trash2, X } from 'lucide-react'
import { defaultCompression, type SessionChatState, type ChatCommand, type RunIntent, type RunProgress, type RunSummary } from '@chatsupi/core/chat-contracts'
import { activeSpeech, speechMessage } from '@chatsupi/core/speech'
import { SpeechAttachment, type useReplySpeech } from './ReplySpeech'
import type { ReadingLayout } from '@chatsupi/core/appearance'
import { resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import { Button, IconButton } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { openNativeContextMenu } from '../lib/context-menu'
import type { DesktopContextMenuEntry } from '../../../shared/desktop'
import type { useChat } from './useChat'
import { findPracticeEntity, isPracticeEntity, lastPracticeSession } from './practice-guide'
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
import type { DrawingJob } from '@chatsupi/core/illustration'
import { DrawingStatus, useDrawingJobs } from './DrawingJobs'
import { activityIndex, timelineRows, type TimelineItem } from './timeline-data'
import { MessageResources, ResourcePlayback, ResourceValue } from './ResourceValue'
import { DiceDock, DiceReceipt } from './DiceDock'
import { MessageFooter } from './MessageFooter'
import { ReplyDetails } from './ReplyDetails'
import { AssetImage, EntityAvatar } from './Appearance'
import { memberSettings } from './settings-targets'
import { replyTimeline, runStatusNames as statusNames } from './transcript'
import type { useSessionPanels } from './useSessionPanels'
import { useHistoryWindow } from './useHistoryWindow'
import type { Editor } from './WorkspaceDialogs'
import type { GenerationControls } from './session-controls'

interface Props {
  state: SessionChatState
  finding: boolean
  emptyGuide?: ReactNode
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

function UnknownToolNotice({ run, attempt, current, count }: { run: RunSummary; attempt: number; current: boolean; count: number }) {
  // 只记住本机已关闭的提醒。同一次运行再出现未知结果时也要重新提醒。
  const key = `chatsupi:unknown-tool-notice:${run.sessionId}:${run.id}`
  const [closedCount, setClosedCount] = useState(() => {
    try { return Number(localStorage.getItem(key)) } catch { return 0 }
  })
  if (closedCount === count) return null
  function close() {
    setClosedCount(count)
    try { localStorage.setItem(key, String(count)) } catch { /* 存储不可用时仅关闭当前显示的提醒。 */ }
  }
  return <div className="warning-box my-2 flex items-center justify-between gap-3" role="alert">
    <span>{current ? '本次尝试' : '此前尝试'} #{attempt}：有工具结果未知，外部操作可能已经发生，请先核实。</span>
    <IconButton aria-label={`关闭尝试 #${attempt} 的工具结果未知提醒`} title="关闭这条提醒，保留生成记录" onClick={close}>
      <X size={14} aria-hidden="true" />
    </IconButton>
  </div>
}

const LiveProgress = createContext<{
  progress?: RunProgress
  state: SessionChatState
  activity: ReturnType<typeof activityIndex>
  destinations: ReturnType<typeof configurationDestinations>
} | null>(null)

// 发送时操作的可用性、会话版本和回调会改变，静态图标不必跟着每一行重画。
const icons = {
  copied: <Check size={14} aria-hidden="true" />, copy: <Copy size={14} aria-hidden="true" />,
  edit: <Pencil size={14} aria-hidden="true" />, included: <Eye size={14} aria-hidden="true" />, excluded: <EyeOff size={14} aria-hidden="true" />,
}

export const ConversationTimeline = memo(function ConversationTimeline({ state, finding, emptyGuide, readingLayout, actions: { busy, send, setError, historyState, stream }, generation, panels, replySpeech, perform, followBottom,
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
  const memoryWriteSet = useMemo(() => new Set(history.memoryWriteMessageIds), [history.memoryWriteMessageIds])
  const activity = useMemo(() => activityIndex(history), [history])
  const summaries = useMemo(() => {
    const activeIds = new Set(history.preview.ok ? history.preview.value.activeArchives : [])
    return new Map(history.session.context.compression?.archives.flatMap(a => a.messageIds.length && activeIds.has(a.id)
      ? [[a.messageIds.at(-1)!, a] as const] : []))
  }, [history])
  const { runSteps, toolCalls } = state
  const liveActivity = useMemo(() => runSteps === history.runSteps && toolCalls === history.toolCalls
    ? activity : activityIndex({ runSteps, toolCalls }), [runSteps, toolCalls, history, activity])
  const liveView = useMemo(() => active ? { progress: live, state, activity: liveActivity, destinations: liveDestinations } : null,
    [active, live, state, liveActivity, liveDestinations])
  const { clips, jobs, consumed, queue } = replySpeech
  const rows = useMemo(() => timelineRows(history, clips, jobs, activity), [history, clips, jobs, activity])
  const skipped = useMemo(() => {
    if (!queue.length) return []
    const visible = new Set(rows.flatMap(row => row.clip && row.message?.text === row.clip.sourceText ? [row.clip.id] : []))
    const inactive = new Set(rows.flatMap(row => row.otherJobs.map(job => job.id)))
    for (const clip of clips) if (!visible.has(clip.id)) inactive.add(clip.id)
    return queue.filter(item => inactive.has(item.id))
  }, [clips, queue, rows])
  const playingId = queue[0]?.ready && !skipped.includes(queue[0]) ? clips.find(clip => clip.id === queue[0].id)?.id : undefined
  useEffect(() => {
    for (const item of skipped) consumed(item.id)
  }, [consumed, skipped])
  // 正在运行、待核实的工具和自动播放不能等用户翻到那一页。
  const requiredIndex = useMemo(() => rows.findIndex(row => row.activeRunId || row.id === activeInlineEdit ||
    (playingId && row.clip?.id === playingId) || row.attempts.some(run => activity.calls.get(run.id)?.some(call => call.status === 'unknown'))),
  [rows, activeInlineEdit, playingId, activity])
  const { column, from } = useHistoryWindow(rows.length, requiredIndex, finding, follow, followBottom)
  const statusLocked = busy || !!active || generationBlocked
  const closeInlineEdit = useCallback((messageId: string) => {
    setInlineEditId(null)
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-message-id="${messageId}"] button[aria-label="编辑"]`)?.focus({ preventScroll: true })
    })
  }, [setInlineEditId])
  const latestRun = state.executions.at(-1)
  const outcome = useCallback((state: SessionChatState, attempts: RunSummary[], currentId?: string | null, dismiss?: () => void) => {
    const latest = attempts.at(-1)
    const running = latest && latest.id === active?.runId
    const unfinished = latest && !running && ['failed', 'cancelled', 'interrupted'].includes(latest.status)
    const warning = attempts.flatMap((run, index) => {
      const calls = run.id === active?.runId ? state.toolCalls : activity.calls.get(run.id)
      const count = calls?.filter(call => call.runId === run.id && call.status === 'unknown').length
      return count ? [<UnknownToolNotice key={run.id} run={run} attempt={index + 1} current={run.id === currentId} count={count} />] : []
    })
    const fixModel = unfinished && latest.status === 'failed' && !latest.processing && <button type="button" className="text-button" onClick={() => {
      const id = state.session.scene?.options?.members?.[state.session.entityId]?.modelProfileId ?? state.session.settings.modelProfileId
      setEditor({ kind: 'global', initialPage: 'models', showModelConnection: true, initialConnectionId: state.global.models.find(m => m.id === id)?.connectionId })
    }}>检查当前模型连接</button>
    const recovery = unfinished && latest.processing && <>
      <Recovery run={latest} state={state} send={send} openCompression={() => setEditor({ kind: 'compression' })} />
      <ActivityFold key={latest.id} summary="查看这次处理记录"><ProcessingTrace run={latest} /></ActivityFold>
    </>
    if (dismiss && latest && latest.status !== 'running') {
      const heading = { succeeded: '未产生最终回答', failed: '生成失败', cancelled: '生成已取消', interrupted: '生成已中断' }[latest.status]
      return <header className="execution-summary">
        <div className="execution-summary-row">
          <h3>{heading}</h3>
          <Button type="button" variant="danger-soft" size="sm" disabled={busy} title="移除卡片并排除本轮工具历史，不再从断点继续。执行记录和历史请求仍保留。" onClick={dismiss}><Trash2 size={13} aria-hidden="true" />从聊天中移除</Button>
        </div>
        {latest.error && <p className={`run-notice ${runStatusTones[latest.status]}`}>{latest.error}</p>}
        {fixModel}{recovery}{warning}
      </header>
    }
    return unfinished || warning.length ? <div className="reply-outcome">
      {unfinished && <p className={`run-notice my-2 ${runStatusTones[latest.status]}`}>本次尝试：{statusNames[latest.status]}。{latest.error || '未完成输出默认不参与上下文。'}</p>}
      {fixModel}{recovery}{warning}
    </div> : null
  }, [send, busy, activity, active?.runId, setEditor])
  // 只有当前运行所在行订阅流式正文和工具增量。用量回填不重建历史元素。
  const messages = useMemo(() => rows.slice(from).map(row => {
    const summary = row.message && summaries.get(row.message.id)
    return <Fragment key={row.id}><TimelineRow row={row} rowCount={rows.length}
      state={history} destinations={destinations} copied={copiedMessageId === row.sourceKey}
      drawingJobs={drawings?.get(row.id)} activity={activity} memoryWriteSet={memoryWriteSet}
      {...{ busy, send, setError, readingLayout, perform, activeInlineEdit, setInlineEditId, lockedMessage,
        setEditor, choose, follow, active, canSend, generationBlocked, statusPending, statusFailed, statusTurns,
        closeInlineEdit, copyMessage, outcome, ask }} />
      {summary && <div className="message-date-divider"><span>已压缩 {summary.messageIds.length} 条消息 · <button type="button" className="text-button" aria-haspopup="dialog"
        onClick={() => setEditor({ kind: 'compression', archiveId: summary.id })}>查看摘要</button></span></div>}
    </Fragment>
  }), [
    rows, from, history, destinations, copiedMessageId, drawings, activity, memoryWriteSet, summaries,
    busy, send, setError, readingLayout, perform, activeInlineEdit, setInlineEditId, lockedMessage, setEditor, choose, follow,
    active, canSend, generationBlocked, statusPending, statusFailed, statusTurns, closeInlineEdit, copyMessage, outcome, ask,
  ])
  const practice = !rows.length && !session.scene && !isPracticeEntity(state.currentEntity) && session.entityId !== state.guideEntityId
    ? findPracticeEntity(state) : undefined
  const lesson = practice && lastPracticeSession(state, practice.id)
  const playback = useMemo(() => ({ playId: playingId, consumed: replySpeech.consumed }), [playingId, replySpeech.consumed])
  return <>
    <ResourcePlayback.Provider value={playback}><div ref={column} className="message-column" data-image-gallery>
      {!rows.length && (emptyGuide ?? <div className="empty-conversation"><Sparkles size={28} /><h3>开始这一段对话</h3><p>模块提供默认内容，你决定实际发送什么。</p><button className="text-button" onClick={() => setEditor(session.scene
        ? { kind: 'scene-settings', scene: state.scenes.find(s => s.id === session.scene!.id)! }
        : { kind: 'entity', entity: state.currentEntity })}>{session.scene ? '编辑场景与成员' : '编辑指令与资料'}</button>
        {lesson && <button className="text-button" onClick={() => choose(lesson.id)}>返回操作练习</button>}</div>)}
      <LiveProgress value={liveView}>{messages}</LiveProgress>
      {latestRun?.replyId === null && outcome(state, [latestRun])}
      {state.resourceSurfaces?.map(surface => <section key={surface.instanceId} aria-label={surface.label} className="status-start-panel" data-image-gallery><div className="status-start-header"><h3>{surface.label}</h3></div><MessageResources items={surface.resources} /></section>)}
      {entity?.instances.filter(instance => instance.moduleId === statusPanelModuleId &&
        session.context.includedInstances.includes(instance.instanceId) && (session.context.instanceStates[instance.instanceId] ?? instance.enabled) &&
        state.moduleIssues[instance.instanceId]).map(instance => <p key={instance.instanceId} className="warning-box status-start-panel" role="alert">
        状态面板不可用：{state.moduleIssues[instance.instanceId]}
      </p>)}
      <StatusDock key={session.id} panels={panels} session={session} send={send} locked={statusLocked} />
      <DiceDock session={session} dice={state.dice} locked={statusLocked || statusPending || statusFailed} {...panels.diceControls} />
    </div></ResourcePlayback.Provider>
    <span className="sr-only" role="status" aria-live="polite">{copiedMessageId ? '已复制消息正文' : ''}</span>
    {confirmDialog}
  </>
})

type RowProps = Omit<Props, 'finding' | 'emptyGuide' | 'generation' | 'actions' | 'panels' | 'replySpeech' | 'followBottom'> & Pick<Props['actions'], 'busy' | 'send' | 'setError'> &
  Pick<GenerationControls, 'active' | 'canSend' | 'generationBlocked' | 'statusPending' | 'statusFailed'> & {
    row: TimelineItem
    rowCount: number
    copied: boolean
    statusTurns: Props['panels']['statusTurns']
    destinations: ReturnType<typeof configurationDestinations>
    activity: ReturnType<typeof activityIndex>
    drawingJobs?: DrawingJob[]
    memoryWriteSet: Set<string>
    closeInlineEdit: (id: string) => void
    copyMessage: (id: string, text: string) => Promise<void>
    outcome: (state: SessionChatState, attempts: RunSummary[], currentId?: string | null, dismiss?: () => void) => ReactNode
    ask: ReturnType<typeof useConfirm>['ask']
  }

const TimelineRow = memo(function TimelineRow(props: RowProps) {
  const { row, rowCount, copied, busy, send, setError, readingLayout, perform, activeInlineEdit, setInlineEditId,
    lockedMessage, setEditor, choose, follow, active, canSend, generationBlocked, statusPending, statusFailed,
    statusTurns, drawingJobs, memoryWriteSet, closeInlineEdit, copyMessage, outcome, ask } = props
  const current = row.activeRunId !== null ? use(LiveProgress) : null
  const live = current?.progress
  const { state, destinations, activity } = current ?? props
  const { currentEntity: entity, session } = state
  const { id, message, attempts, detached, index, rowIndex, dateLabel, focus, shownAttempts, source, sourceKey, clip, speechJob, audio, copyText } = row
  const generating = focus.kind === 'attempt' || focus.kind === 'extension'
  const extending = focus.kind === 'extension'
  const statusLocked = busy || !!active || generationBlocked
  const openPreview = (intent: RunIntent) => setEditor({ kind: 'input-preview', intent })
  const destinationLinks = (runs: RunSummary[]) => runs.flatMap(run => Array.from(destinations?.get(run.id) ?? [], ([key, ref]) => <button key={`${run.id}:${key}`} type="button" className="text-button" onClick={() => {
    if (ref.kind === 'session') choose(ref.id)
    else if (ref.kind === 'global') setEditor({ kind: 'global', initialPage: ref.page })
    else if (ref.kind === 'scene') setEditor({ kind: 'scene-settings', scene: state.scenes.find(s => s.id === ref.id)! })
    else if (ref.kind === 'preset') setEditor({ kind: 'presets', presetId: ref.id })
    else setEditor({ kind: 'entity', entity: state.entities.find(e => e.id === ref.id)! })
  }}>打开「{ref.label}」</button>))
  const tableImpact = '随回复采用的数据表变更也会回滚。独立登记和后续修改会保留。'
  async function deleteAfter(index: number, rowIndex: number) {
    const count = session.messages.length - index - 1
    const cards = rowCount - rowIndex - 1 - count
    const writes = memoryWriteSet
    const later = session.messages.slice(index + 1)
    const rollback = later.some(item => writes.has(item.id))
    const rollbackTables = later.some(item => state.tableWriteMessageIds.includes(item.id))
    if (await ask({
      title: '删除后续消息？',
      description: `保留第 ${index + 1} 条消息及之前的内容，删除后面的 ${count} 条消息${cards ? `并移除 ${cards} 张执行卡片` : ''}。`,
      impact: `对应语音、插画和绘图任务将移除，关联工具历史将从上下文排除。已提交的绘图仍可能计费。${rollback ? '这些回复写入且未被后续修改的记忆也会回滚。' : ''}${rollbackTables ? tableImpact : ''}原始执行记录和历史请求仍保留。`,
      warning: '此操作无法撤销。', confirmLabel: '删除后续消息', tone: 'danger', destructiveIcon: true,
    })) send({ type: 'message.deleteAfter', sessionId: session.id, version: session.version, messageId: session.messages[index].id })
  }
  async function removeSpeech(clipId: string, sessionId: string) {
    if (!await ask({ title: '删除语音？', description: '只删除这段音频，消息和参考音频保留。', confirmLabel: '删除语音', cancelLabel: '取消', tone: 'danger' })) return
    try { await window.chatsupiSpeech.remove(sessionId, clipId) }
    catch (error) { setError(error instanceof Error ? error.message : '删除语音失败。') }
  }
  const authorId=message?.speaker?.id ?? source?.speakerId ?? shownAttempts.at(-1)?.speakerId ?? session.entityId
  const author=state.memberViews?.[authorId]?.entity ?? state.entities.find(e=>e.id===authorId)
  const displayMode = resolveReplyDisplayMode(author?.replyDisplayMode, session.settings.replyDisplayMode)
  const memberView=state.memberViews?.[authorId]
  const rowSession=memberView ? {...session,entityId:authorId,context:memberView.context} : session
  const rowVoice=author && activeSpeech(author,rowSession)
  const rowDrawing=author && activeDrawing(author,rowSession)
  const snapshots = statusTurns.get(id)
  const isInlineEditing = activeInlineEdit === id
  const bodyFirst = displayMode === 'body-first' && focus.kind !== 'execution' && message?.author !== 'user' && !isInlineEditing
  const openSpeech = rowVoice && author && message && speechMessage(message) ? () => setEditor({ kind: 'speech', target: {
    sessionId: session.id, messageId: id, instanceId: rowVoice.instanceId,
    version: session.version, entityRevision: author.revision, globalRevision: state.global.revision,
  } }) : undefined
  const removeSpeechForSession = (clipId: string) => void removeSpeech(clipId, session.id)
  const attach = (imageId: string) => setEditor({ kind: 'attach-image', imageId })
  const renderText = (text: string, streaming = false, after?: (original?: ReactNode) => ReactNode) => <RegexReply text={text} streaming={streaming} after={after} className={streaming ? 'message-text chat-prose streaming-text' : 'message-text chat-prose'}
    depth={index < 0 ? 0 : session.messages.length - index - 1} rules={generating && active ? (extending && message?.author !== 'model' ? [] : active.regexRules) : session.scene ? session.scene.rulesBySpeaker?.[authorId] ?? [] : state.replyRegex.rules}
    issue={generating ? undefined : session.scene ? session.scene.ruleIssues?.[authorId] ?? null : state.replyRegex.issue} copy={message && !generating ? (shown) => void copyMessage(sourceKey, shown) : undefined} />
  const renderReply = () => {
    const progress = generating ? live : undefined
    const steps = source ? activity.steps.get(source.id) ?? [] : []
    const calls = source ? activity.calls.get(source.id) ?? [] : []
    const hold = source?.processing?.hold
    const saved = progress && steps.find(step => step.sequence === progress.sequence)
    const delta = progress && !hold && !saved?.toolCallIds.length ? progress.text : ''
    const prefix = extending && message?.author === 'model' ? message.text : ''
    const streaming = !!delta && progress?.phase === 'output'
    const stepName = active && active.phase === live?.phase ? active.processingStep : undefined
    const label = progress?.phase === 'output' && hold ? '正在生成回复'
      : progress?.phase === 'waiting' && active?.result.kind === 'replace' ? '正在重新生成'
      : progress?.phase === 'waiting' && active?.result.kind === 'extend' ? '正在续写' : undefined
    const plain = message && message.author !== 'model' && focus.kind !== 'attempt' && message.text && <MarkdownContent text={message.text} className="message-text chat-prose" deferLayout={message.author !== 'user'} />
    const answer = focus.kind === 'saved' && message?.author === 'model' ? message.text : ''
    if (!bodyFirst) {
      const statusInActivity = progress?.phase === 'thinking' || (progress?.phase === 'tools' && !!calls.length)
      const statusLabel = progress?.phase === 'tools' ? '等待模型继续回答' : label
      return <ReplyActivity key={sourceKey} {...{ activity, message, state, send, busy, renderText, displayMode }} attempts={shownAttempts} live={progress}>
        {answer ? renderText(answer) : plain}
        {progress && active && <div className="live-output" data-testid="streaming-message" aria-busy="true">
          {source?.processing
            ? <ProcessingLive run={source} phase={progress.phase} step={stepName} showStatus={!statusInActivity} label={statusLabel} draft={hold ? progress.text : undefined} />
            : !statusInActivity && <GenerationStatus phase={progress.phase} label={statusLabel} />}
          {(prefix || delta) && <Fragment key={progress.sequence}>{renderText(prefix + delta, streaming)}</Fragment>}
        </div>}
      </ReplyActivity>
    }
    const blocks = source ? replyTimeline(source, steps, calls, { displayMode, live: progress }) : []
    const segments = blocks.find(block => block.kind === 'activity')?.segments ?? []
    // 整段正文只运行一次显示正则，工具轮之间不插入原文入口。
    const parts = blocks.flatMap(block => block.kind === 'text' ? [block.text] : [])
    const text = prefix + [...parts, answer || delta].filter(Boolean).join('\n\n')
    const content = renderText(text, streaming, original => <ReplyDetails {...{ row, steps, segments, state, send, busy, snapshots, attach, original, stepName, label, openSpeech }}
      live={live?.phase === 'attaching' ? live : progress} drawingJobs={drawingJobs ?? []} remove={removeSpeechForSession} report={setError} />)
    // 同一次运行写入正文时保留播放器和展开状态，换版本时才重建。
    return <div key={source?.id ?? sourceKey} className={progress ? 'body-first-output live-output' : 'body-first-output'}
      data-testid={progress ? 'streaming-message' : undefined} aria-busy={progress ? true : undefined}>
      {plain}{content}
    </div>
  }
  const resources = !bodyFirst && <>
    <MessageResources items={row.inline} />
    {row.pictures.map(p => <PictureDetails key={`${sourceKey}:${p.id}`} picture={p} onAttach={() => attach(p.id)} />)}
  </>
  const withDate = (card: ReactNode) => <Fragment key={id}>
    {dateLabel && <div className="message-date-divider" role="separator" aria-label={dateLabel}><span>{dateLabel}</span></div>}
    {card}
  </Fragment>
  if (!message) return withDate(<article className="message-card from-assistant execution-message" aria-label="助手执行记录" data-testid="execution-message" data-reply-id={id}>
    {session.scene && <div className="message-meta"><strong>{author?.name}</strong></div>}
    {detached && <div className="message-meta">原定位消息已删除</div>}
    {outcome(state, attempts, shownAttempts.at(-1)?.id, generating ? undefined : () => send({ type: 'execution.dismiss', sessionId: session.id, runId: attempts.at(-1)!.id }))}
    <Fragment key="content">{renderReply()}</Fragment>
    {!!destinations?.get(shownAttempts.at(-1)?.id ?? '')?.size && <div className="reply-footer">{destinationLinks(shownAttempts)}</div>}
    {resources}
  </article>)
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
  const isLatestReply = rowIndex === rowCount - 1 && message.author !== 'user' && !generating
  const content = isInlineEditing
    ? <InlineMessageEditor key={message.id} session={session} message={message} entry={entry} save={perform} close={() => closeInlineEdit(message.id)} />
    : <Fragment key="content">
      {focus.kind !== 'attempt' && message.images?.length && <div className="message-image-strip">{message.images.map(({ assetId, resourceId }, i) => <AssetImage zoomable key={resourceId} id={assetId} alt={`消息附图 ${i + 1}`} className="message-image" />)}</div>}
      {focus.kind !== 'attempt' && showMeta && <div className="message-meta">{message.author === 'manual' && <strong>手动消息</strong>}{roleLabel && <span>{roleLabel}</span>}{message.edited && <span>已编辑</span>}{!entry.enabled && <span>已排除</span>}{message.status !== 'complete' && <span>未完成 · {message.status === 'cancelled' ? '取消' : '失败'}</span>}</div>}
      {renderReply()}
      {focus.kind === 'saved' && source?.processing?.recovery === 'extra' && <Recovery run={source} state={state} send={send} />}
      {outcome(state, attempts, source?.id)}
    </Fragment>
  const deleteCurrentMessage = () => void (async () => {
    const hasMemoryWrites = memoryWriteSet.has(message.id)
    if (await ask({
      title: '删除消息？',
      description: row.hasIllustrations || drawingJobs?.length ? '删除这条消息也将移除对应插画和绘图任务。已提交的绘图仍可能计费。' : '确定删除这条消息吗？',
      impact: (hasMemoryWrites
        ? '对应工具历史将自动排除上下文，此回复写入且未被后续修改的记忆条目也将一并回滚；原始执行记录和过去的请求快照仍保留。'
        : '对应工具历史将自动排除上下文，原始执行记录和过去的请求快照仍保留。') + (state.tableWriteMessageIds.includes(message.id) ? tableImpact : ''),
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
  return withDate(<article aria-label={authorLabel} data-testid="chat-message" data-message-id={message.id} data-reply-id={message.author === 'model' ? message.id : undefined} className={`message-card ${message.author === 'user' ? 'from-user' : 'from-assistant'} ${!entry.enabled ? 'is-excluded' : ''} ${isLatestReply ? 'is-latest-reply' : ''} ${isInlineEditing ? 'is-inline-editing' : ''}`}
      onContextMenu={isInlineEditing ? undefined : (event) => {
        const menuEntries: DesktopContextMenuEntry[] = [
          { id: 'copy', label: '复制消息', disabled: !copyText },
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
          copy: () => void copyMessage(sourceKey, copyText),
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
    {message.dice && <DiceReceipt record={message.dice} />}
    {resources}
    {!bodyFirst && drawingJobs?.map(job => <DrawingStatus key={job.id} sessionId={session.id} job={job} otherVersion={job.versionKey !== row.versionKey} report={setError} />)}
    {!bodyFirst && focus.kind === 'saved' && active && source && live?.phase === 'attaching' && <ProcessingLive key={`processing:${sourceKey}`} run={source} phase="attaching" step={active.processingStep} />}
    {!bodyFirst && row.otherJobs.map(job => <SpeechAttachment key={job.id} otherVersion job={job} stale={false} sessionId={session.id} remove={removeSpeechForSession} report={setError} />)}
    {!bodyFirst && (clip || speechJob) && <SpeechAttachment key={`speech:${sourceKey}`} clip={clip} job={speechJob}
      openSpeech={generating ? undefined : openSpeech} audio={audio ? <ResourceValue result={audio.content} label={audio.label} playback /> : undefined}
      stale={clip?.sourceText !== message.text} sessionId={session.id} remove={removeSpeechForSession} report={setError} />}
    {!bodyFirst && snapshots && <StatusReply key={`status:${sourceKey}`} snapshots={snapshots} />}
    {!isInlineEditing && <MessageFooter {...{ message, row, state, send, bodyFirst }} busy={busy || statusPending} links={destinationLinks(shownAttempts)}
      primary={<>
        <button type="button" disabled={!copyText} className="icon-button" data-copied={copied || undefined} aria-label="复制" title={copied ? '已复制正文' : message.author === 'model' && state.replyRegex.rules.some((rule) => rule.enabled && rule.target !== 'context') ? '复制消息原文' : '复制消息'} onClick={() => void copyMessage(sourceKey, copyText)}>{copied ? icons.copied : icons.copy}</button>
        <button type="button" disabled={busy || locked} className="icon-button" aria-label="编辑" title="编辑消息" onClick={() => setInlineEditId(message.id)}>{icons.edit}</button>
        <button type="button" disabled={busy || locked} className="icon-button" aria-label="参与上下文" aria-pressed={entry.enabled} title={entry.enabled ? '模型可见，点击排除上下文' : '模型不可见，点击参与上下文'} onClick={() => send({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text: message.text, role, enabled: !entry.enabled })}>{entry.enabled ? icons.included : icons.excluded}</button>
        {state.generation.regenerate?.messageId === message.id && <button type="button" className="icon-button" aria-label="重新生成" title="重新生成回复" disabled={busy || !!active || statusPending || generationBlocked || !canSend} onClick={() => send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: message.id })}><RotateCcw size={14} aria-hidden="true" /></button>}
        {state.generation.continue?.messageId === message.id && <button type="button" className="icon-button" aria-label="续写" title="续写末尾回复" disabled={busy || !!active || statusPending || statusFailed || generationBlocked || !canSend} onClick={() => send({ type: 'continue', sessionId: session.id, version: session.version, messageId: message.id })}><CornerDownRight size={14} aria-hidden="true" /></button>}
      </>}
      menu={(activate, records) => <>
        {openSpeech && <button type="button" disabled={generating || (speechJob !== undefined && speechJob.phase !== 'failed')}
          onClick={() => activate(openSpeech)}>
          <AudioLines size={14} aria-hidden="true" />{clip ? '重新生成语音' : '生成语音'}</button>}
        {rowDrawing && <button type="button" disabled={busy || !!active} onClick={() => activate(() => setEditor({ kind: 'illustration', messageId: id, sessionId: session.id }))}><Sparkles size={14} />画一张</button>}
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
  </article>)
})
