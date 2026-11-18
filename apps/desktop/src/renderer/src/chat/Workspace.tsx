import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Ellipsis, Eye, EyeOff, FlaskConical, History, Layers3, Menu, PanelsTopLeft, MessageSquarePlus, Pencil, Plus, RotateCcw, Send, Settings, Settings2, Sparkles, Square, Trash2, X } from 'lucide-react'
import type { ChatCommand, ContextItem, CustomEntry, Entity, MessageEntry, ModuleEntry, ModuleInstance, ModuleMode, Session, SessionSummary, VariableBinding, RunSummary } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { App as ProbeApp } from '../App'
import { useChat } from './useChat'
import { EntityEditor } from './EntityEditor'
import { EntityActions } from './EntityActions'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'
import { CreateEditor } from './CreateEditor'
import { PresetManager } from './PresetManager'
import { GlobalSettings } from './GlobalSettings'
import { SessionSettings } from './SessionSettings'
import { SessionTitleEditor } from './SessionTitleEditor'
import { SessionTitleLabel, SessionTitleStatus } from './SessionTitleMotion'
import { EntryEditor, MessageEditor } from './ContentEditors'
import { ContextPanel } from './ContextPanel'
import { CustomEditor, IncludeEditor } from './CustomEditors'
import { VariableEditor } from './VariableEditor'
import { ToolsEditor } from './Tools'
import { ReplyActivity } from './ExecutionTrace'
import { RequestHistory } from './RequestHistory'
import { GenerationStatus } from './GenerationStatus'
import { ContextUsage } from './ContextUsage'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ComposerNotices } from './ComposerNotices'
import { MarkdownContent } from './MarkdownContent'
import { MessageFooter } from './MessageFooter'
import { EntityAvatar, imageUrl } from './Appearance'
import { conversationRows, runStatusNames as statusNames } from './transcript'

type Editor = { kind: 'create' } | { kind: 'presets' } | { kind: 'entity'; entity: Entity } | { kind: 'global'; showModelConnection?: boolean } | { kind: 'session-settings' } |
  { kind: 'message'; session: Session; messageId: string | null } | { kind: 'entry'; session: Session; entry: ModuleEntry; item: ContextItem } | { kind: 'snapshots' } | { kind: 'tools' } | { kind: 'session-title'; session: SessionSummary } |
  { kind: 'custom'; session: Session; entry: CustomEntry | null; initialMode: ModuleMode } | { kind: 'include'; session: Session; instance: ModuleInstance } | { kind: 'variable'; session: Session; binding: VariableBinding } | { kind: 'delete'; target: DeleteTarget }

export function Workspace() {
  const [probe, setProbe] = useState(window.chatsupi.available && location.hash === '#probe')
  if (probe) return <><div className="px-6 pt-4"><Button className="secondary-button" onClick={() => { history.replaceState(null, '', '#chat'); setProbe(false) }}>返回聊天</Button></div><ProbeApp /></>
  return <ChatWorkspace openProbe={() => { history.replaceState(null, '', '#probe'); setProbe(true) }} />
}

function ChatWorkspace({ openProbe }: { openProbe: () => void }) {
  const { state, error, setError, busy, progress, select, execute, send, refresh } = useChat()
  const [editor, setEditor] = useState<Editor | null>(null)
  const [entityId, setEntityId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [contextOpen, setContextOpen] = useState(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [requestedTitles, setRequestedTitles] = useState<string[]>([])
  const moreId = useId()
  const modelBlockerId = useId()
  const moreTrigger = useRef<HTMLButtonElement>(null)
  const morePopover = useRef<HTMLDivElement>(null)
  const contextTrigger = useRef<HTMLButtonElement>(null)
  const openFromMore = (next: Editor) => {
    morePopover.current!.hidePopover()
    moreTrigger.current!.focus()
    setEditor(next)
  }
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const composing = useRef(false)
  const session = state?.session ?? null
  const draft = session ? drafts[session.id] ?? '' : ''
  const hasDraft = !!draft.trim()
  const entity = state?.entities.find((item) => item.id === (session?.entityId ?? entityId)) ?? null
  const active = state?.active.find((item) => item.sessionId === session?.id)
  const lockedMessage = (id: string | undefined) => !!id && (active?.userMessageId === id || (active?.result.kind === 'replace' && active.result.messageId === id))
  const live = session && active && progress[session.id]?.runId === active.runId ? progress[session.id] : active
  useEffect(() => { if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [session?.messages.length, live?.text, live?.thinking, live?.phase, session?.id, state?.toolCalls, state?.runSteps, state?.executions])
  const perform = async (command: ChatCommand): Promise<void> => { await execute(command) }
  const generateTitle = async (id: string) => {
    if (requestedTitles.includes(id)) return
    setRequestedTitles((current) => [...current, id])
    try { await execute({ type: 'session.generate-title', sessionId: id }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '会话标题未更改。') }
    finally { setRequestedTitles((current) => current.filter((sessionId) => sessionId !== id)) }
  }
  const remove = async (command: ChatCommand): Promise<void> => {
    try { await execute(command) }
    catch (cause) { await refresh(); throw cause }
  }
  const choose = (id: string | null) => { follow.current = true; setNavigationOpen(false); void select(id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败')) }
  const submit = async () => {
    if (!session) return
    try {
      await execute(hasDraft
        ? { type: 'send', sessionId: session.id, version: session.version, text: draft }
        : { type: 'generate', sessionId: session.id, version: session.version })
      if (hasDraft) setDrafts((current) => ({ ...current, [session.id]: '' }))
      follow.current = true
    } catch (cause) { setError(cause instanceof Error ? cause.message : hasDraft ? '发送失败' : '生成失败') }
  }
  if (!state) return <main className="p-8" role="status">{error || '正在打开本地会话…'}</main>
  const editContext = (item: ContextItem) => {
    if (!session) return
    const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
    if (entry.source.kind === 'message') setEditor({ kind: 'message', session, messageId: entry.source.messageId })
    else if (entry.source.kind === 'module') setEditor({ kind: 'entry', session, entry: entry as ModuleEntry, item })
    else setEditor({ kind: 'custom', session, entry: entry as CustomEntry, initialMode: (entry as CustomEntry).mode })
  }
  const rows = session ? conversationRows(session.messages, state.executions) : []
  const liveContent = (replyId: string) => {
    if (active?.replyId !== replyId || !live) return null
    const saved = state.runSteps.find((step) => step.runId === active.runId && step.sequence === live.sequence)
    const calls = state.toolCalls.filter((call) => call.runId === active.runId)
    const waiting = calls.some((call) => call.status === 'awaiting') ? '等待工具授权' : calls.some((call) => call.status === 'executing') ? '工具执行中' : '等待模型继续回答'
    const label = live.phase === 'tools' ? waiting : live.phase === 'waiting' && active.result.kind === 'replace' ? '正在重新生成' : undefined
    return <div className="live-output" data-testid="streaming-message" aria-busy="true">
      {live.phase !== 'thinking' && !(live.phase === 'tools' && calls.length) && <GenerationStatus phase={live.phase} label={label} />}
      {!saved?.toolCallIds.length && live.text && <MarkdownContent text={live.text} className={`message-text ${live.phase === 'output' ? 'streaming-text' : ''}`} />}
    </div>
  }
  const outcome = (attempts: RunSummary[]) => {
    const latest = attempts.at(-1)
    const failed = latest && ['failed', 'cancelled', 'interrupted'].includes(latest.status)
    const unknown = state.toolCalls.some((call) => call.status === 'unknown' && attempts.some((run) => run.id === call.runId))
    return failed || unknown ? <div className="reply-outcome">
      {failed && <p className="warning-box my-2">本次尝试：{statusNames[latest.status]}。{latest.error || '未完成输出默认不参与上下文。'}</p>}
      {unknown && <p className="warning-box my-2">有工具结果未知，外部操作可能已经发生，请先核实。</p>}
    </div> : null
  }
  const bindings = state.preview?.ok ? state.preview.value.bindings : state.preview?.bindings ?? []
  const canConnect = session && (state.hasCredential || (state.sessionModel?.provider.kind === 'openai-compatible' && state.sessionModel.provider.authMode === 'none'))
  const background = state.global.appearance?.background
  return <div className={`workspace ${background ? 'has-background' : ''}`} style={background ? { '--workspace-image': `url("${imageUrl(background)}")` } as CSSProperties : undefined}>
    <div className="workspace-body">
      <nav id="workspace-navigation" className={`navigation-panel ${navigationOpen ? 'is-open' : ''}`} aria-label="实体和会话">
        <header className="navigation-header">
          <div className="workspace-brand"><img className="logo-mark" src="./app-icon.png" alt="ChatsuPi 图标" width={28} height={28} /><h1>ChatsuPi</h1></div>
          <button className="icon-button mobile-navigation" aria-label="关闭导航" onClick={() => setNavigationOpen(false)}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="navigation-content">
        <div className="navigation-create">
          <button className="navigation-create-button" onClick={() => setEditor({ kind: 'create' })}><Plus size={13} aria-hidden="true" />新建实体</button>
          <button className="navigation-action preset-library-link" onClick={() => setEditor({ kind: 'presets' })}><PanelsTopLeft size={15} aria-hidden="true" /><span>预设库</span><ChevronRight size={13} aria-hidden="true" /></button>
        </div>
        <p className="hint navigation-label">你的对话实体</p>
        <div className="navigation-list" role="region" aria-label="实体与会话列表" tabIndex={0}>
        {state.entities.map((item) => <section key={item.id} className="entity-group">
          <div className={`entity-row ${entity?.id === item.id ? 'selected' : ''}`}>
            <button className="entity-button" aria-label={item.name} onClick={() => {
              setEntityId(item.id); choose(state.sessions.find((session) => session.entityId === item.id)?.id ?? null)
            }} aria-pressed={entity?.id === item.id} aria-expanded={entity?.id === item.id} aria-controls={`entity-sessions-${item.id}`} title={item.name}><ChevronRight className="entity-disclosure" size={13} aria-hidden="true" /><EntityAvatar entity={item} /><span className="truncate">{item.name}</span>{entity?.id !== item.id && state.active.some((run) => state.sessions.some((session) => session.id === run.sessionId && session.entityId === item.id)) && <span className="activity-dot" role="status" aria-label="有会话正在生成" title="有会话正在生成" />}</button>
            {entity?.id === item.id && <button className="icon-button" aria-label="新建会话" title={`为「${item.name}」新建会话`} disabled={busy} onClick={() => send({ type: 'session.create', entityId: item.id })}><Plus size={14} aria-hidden="true" /></button>}
            <EntityActions name={item.name} busy={busy} deleteDisabled={busy || state.active.some((run) => state.sessions.some((session) => session.id === run.sessionId && session.entityId === item.id))}
              edit={() => setEditor({ kind: 'entity', entity: item })} remove={() => {
                const related = state.sessions.filter((session) => session.entityId === item.id)
                setEditor({ kind: 'delete', target: { kind: 'entity', entity: item, sessions: related } })
              }} />
          </div>
          <div id={`entity-sessions-${item.id}`} className="session-list" hidden={entity?.id !== item.id}>{state.sessions.filter((session) => session.entityId === item.id).map((summary) => <div className={`session-row ${session?.id === summary.id ? 'selected' : ''}`} key={summary.id}>
            <button className="session-link" title={summary.title} aria-current={session?.id === summary.id ? 'page' : undefined} onClick={() => { setEntityId(item.id); choose(summary.id) }}><SessionTitleLabel title={summary.title} generating={state.generatingTitles.includes(summary.id)} />{state.active.some((run) => run.sessionId === summary.id) && <span className="activity-dot" />}</button>
            {state.generatingTitles.includes(summary.id) && <SessionTitleStatus />}
            <button type="button" className="icon-button navigation-rename" aria-label={`重命名会话${summary.title}`}
              title="重命名会话 · Ctrl＋点击重新生成标题"
              onClick={(event) => {
                if (event.ctrlKey) void generateTitle(summary.id)
                else setEditor({ kind: 'session-title', session: summary })
              }}><Pencil size={13} aria-hidden="true" /></button>
            <button className="icon-button navigation-delete" aria-label={`删除会话${summary.title}`} disabled={busy || state.active.some((run) => run.sessionId === summary.id)} onClick={() => {
              setEditor({ kind: 'delete', target: { kind: 'session', session: summary } })
            }}><Trash2 size={13} /></button>
          </div>)}</div>
        </section>)}
        {!state.entities.length && <p className="hint mt-4">从预设创建后，指令与资料都可以继续增删和独立配置。</p>}
        </div>
        </div>
        <footer className="navigation-footer">
          <button className="navigation-action" aria-label="全局设置" title="全局设置" onClick={() => setEditor({ kind: 'global' })}><Settings2 size={12} aria-hidden="true" /><span>全局设置</span></button>
          {window.chatsupi.available && <button className="navigation-action" aria-label="技术验证台" onClick={openProbe}><FlaskConical size={12} aria-hidden="true" /><span>技术验证台</span></button>}
        </footer>
      </nav>
      <main className="session-workspace">
        {!session && <header className="welcome-toolbar">
          <button className="icon-button mobile-navigation" aria-label="打开导航" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
          <div className="workspace-brand"><img className="logo-mark" src="./app-icon.png" alt="ChatsuPi 图标" width={28} height={28} /><h1>ChatsuPi</h1></div>
        </header>}
        {session ? <>
          <header className="chat-header">
            <div className="chat-title-group">
              <button className="icon-button mobile-navigation" aria-label="打开导航" title="打开导航" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={16} aria-hidden="true" /></button>
              <div className="chat-identity"><EntityAvatar entity={entity!} className="header-avatar" /><span className="chat-entity-name truncate" title={entity!.name}>{entity!.name}</span><span className="chat-title-separator" aria-hidden="true">/</span><h2 className="truncate font-semibold" title={session.title}><SessionTitleLabel title={session.title} generating={state.generatingTitles.includes(session.id)} key={session.id} /></h2></div>
              {!navigationOpen && state.generatingTitles.includes(session.id) && <SessionTitleStatus />}
            </div>
            <div className="chat-header-actions" role="group" aria-label="会话操作">
              <button type="button" className="icon-button" aria-label="会话设置" title="会话设置" aria-haspopup="dialog" onClick={() => setEditor({ kind: 'session-settings' })}><Settings size={16} aria-hidden="true" /></button>
              <button ref={contextTrigger} type="button" className="icon-button" aria-label="上下文" title="上下文" aria-expanded={contextOpen} onClick={() => setContextOpen(!contextOpen)}><Layers3 size={16} aria-hidden="true" /></button>
              <button ref={moreTrigger} type="button" className="icon-button session-more-trigger" aria-label="更多会话操作" title="更多会话操作" popoverTarget={moreId}><Ellipsis size={16} aria-hidden="true" /></button>
              <div ref={morePopover} id={moreId} popover="auto" className="session-more-popover" role="group" aria-label="更多会话操作"
                onToggle={(event) => { if (event.newState === 'open') event.currentTarget.querySelector<HTMLButtonElement>('button:not(:disabled)')!.focus() }}>
                <button type="button" aria-haspopup="dialog" disabled={busy || active?.result.kind === 'replace'} onClick={() => openFromMore({ kind: 'message', session, messageId: null })}><MessageSquarePlus size={14} aria-hidden="true" />手动插入消息</button>
                <button type="button" aria-haspopup="dialog" onClick={() => openFromMore({ kind: 'snapshots' })}><History size={14} aria-hidden="true" />历史请求</button>
              </div>
            </div>
          </header>
          <div className="session-body">
          <section className="chat-panel" aria-label="当前会话">
          {error && <p role="alert" className="error-box mx-4 mt-3">{error}</p>}
          <div ref={scroll} className="message-list" onScroll={() => { const el = scroll.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72 }}>
          <div className="message-column">
            {!rows.length && <div className="empty-conversation"><Sparkles size={28} /><h3>开始这一段对话</h3><p>模块提供默认内容，你决定实际发送什么。</p><button className="text-button" onClick={() => setEditor({ kind: 'entity', entity: entity! })}>编辑指令与资料</button></div>}
            {rows.map(({ id, message, attempts, detached }) => {
              if (!message) return <article key={id} className="message-card from-assistant execution-message" aria-label="助手执行记录" data-testid="execution-message" data-reply-id={id}>
                {detached && <div className="message-meta">原定位消息已删除</div>}
                <ReplyActivity {...{ attempts, state, send, busy }} adoptedRunId={null} live={active?.replyId === id ? live : undefined} />
                {liveContent(id)}
                {active?.replyId !== id && <p className="hint my-2">未产生回答正文。执行记录已保留，不作为空消息发送给模型。</p>}
                {outcome(attempts)}
              </article>
              const index = session.messages.findIndex((item) => item.id === message.id)
              const entry = session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id) as MessageEntry
              const role = entry.mode.kind === 'system' ? 'system' : entry.mode.role
              const roleLabel = role === 'system' ? '已移入系统区'
                : message.author === 'manual' || role !== (message.author === 'user' ? 'user' : 'assistant')
                  ? role === 'user' ? '作为用户消息' : '作为助手消息' : null
              const showMeta = !!roleLabel || message.edited || !entry.enabled || message.status !== 'complete'
              const authorLabel = message.author === 'user' ? '你的消息' : message.author === 'manual' ? '手动消息' : `${entity?.name}的回复`
              const locked = lockedMessage(message.id)
              const generating = active?.replyId === id
              const shownAttempts = attempts.filter((run) => run.id === (generating ? active.runId : message.runId))
              const content = <>
                {showMeta && <div className="message-meta">{message.author === 'manual' && <strong>手动消息</strong>}{roleLabel && <span>{roleLabel}</span>}{message.edited && <span>已编辑</span>}{!entry.enabled && <span>已排除</span>}{message.status !== 'complete' && <span>未完成 · {message.status === 'cancelled' ? '取消' : '失败'}</span>}</div>}
                <ReplyActivity {...{ state, send, busy }} attempts={shownAttempts} adoptedRunId={message.runId} live={generating ? live : undefined} />
                {generating ? liveContent(id) : message.text && <MarkdownContent text={message.text} />}
                {outcome(attempts)}
              </>
              return <article key={id} aria-label={authorLabel} data-testid="chat-message" data-message-id={message.id} data-reply-id={message.author === 'model' ? message.id : undefined} className={`message-card ${message.author === 'user' ? 'from-user' : 'from-assistant'} ${!entry.enabled ? 'is-excluded' : ''}`}>
                {message.author === 'user' ? <div className="user-message-bubble" data-testid="user-message-bubble">{content}</div> : content}
                <MessageFooter {...{ message, attempts, state, send, busy }}>
                  <button type="button" disabled={busy || locked} className="icon-button" aria-label="编辑" title="编辑消息" onClick={() => setEditor({ kind: 'message', session, messageId: message.id })}><Pencil size={13} aria-hidden="true" /></button>
                  <button type="button" disabled={busy || locked} className="icon-button" aria-label="参与上下文" aria-pressed={entry.enabled} title={entry.enabled ? '模型可见，点击排除上下文' : '模型不可见，点击参与上下文'} onClick={() => send({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text: message.text, role, enabled: !entry.enabled })}>{entry.enabled ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}</button>
                  <button disabled={busy || locked || index === 0 || lockedMessage(session.messages[index - 1]?.id)} className="icon-button" aria-label="上移消息" onClick={() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'up' })}><ArrowUp size={13} /></button>
                  <button disabled={busy || locked || index === session.messages.length - 1 || lockedMessage(session.messages[index + 1]?.id)} className="icon-button" aria-label="下移消息" onClick={() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'down' })}><ArrowDown size={13} /></button>
                  {state.generation.regenerate?.messageId === message.id && <button type="button" className="icon-button" aria-label="重新生成" title="重新生成回复" disabled={busy || !!active || !!editor || !canConnect} onClick={() => send({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: message.id })}><RotateCcw size={13} aria-hidden="true" /></button>}
                  <button disabled={busy || locked} className="icon-button" aria-label="删除消息" onClick={() => { if (confirm('删除这条消息？对应工具历史将自动排除上下文，原始执行记录和过去的请求快照仍保留。')) send({ type: 'message.delete', sessionId: session.id, version: session.version, messageId: message.id }) }}><Trash2 size={13} /></button>
                  {message.author === 'initial' && <>
                    <button type="button" className="icon-button" aria-label="更多消息选项" title="更多" popoverTarget={`message-more-${message.id}`}><Ellipsis size={13} aria-hidden="true" /></button>
                    <div id={`message-more-${message.id}`} popover="auto" className="message-more-popover">
                      <details className="message-initialization">
                        <summary><ChevronRight size={13} aria-hidden="true" />开场白初始化来源 · 只读</summary>
                        <pre>{JSON.stringify(message.initialization, null, 2)}</pre>
                      </details>
                    </div>
                  </>}
                </MessageFooter>
              </article>
            })}
            {state.runs[0]?.replyId === null && outcome([state.runs[0]])}
          </div>
          </div>
          <footer className="composer">
            <div className="composer-shell">
            <textarea aria-label="输入消息" aria-description="Enter 提交，Shift+Enter 换行" title="Enter 提交，Shift+Enter 换行" rows={1} placeholder="输入消息…" value={draft}
              onChange={(event) => setDrafts({ ...drafts, [session.id]: event.target.value })}
              onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current) {
                event.preventDefault(); if (!busy && !active && !editor && canConnect) void submit()
              } }} />
            <div className="composer-toolbar">
              <div className="composer-status">
                <ContextUsage key={`usage-${session.id}`} state={state} hasDraft={hasDraft} />
                <ComposerNotices key={`notices-${session.id}`} modelBlocked={!canConnect} blockerId={modelBlockerId} tools={state.tools} openModelSettings={() => setEditor({ kind: 'global', showModelConnection: true })} />
              </div>
              <div className="composer-actions">
                {!active && state.generation.retry && <Button className="secondary-button" disabled={busy || !!editor || !canConnect} onClick={() => send({ type: 'retry', sessionId: session.id, version: session.version, runId: state.generation.retry!.runId })}><RotateCcw size={12} />重试</Button>}
                <ComposerModelPicker key={session.id} config={state.global} modelProfileId={session.settings.modelProfileId} disabled={busy || !!editor || !!active}
                  onChange={(modelProfileId) => send({ type: 'session.settings', sessionId: session.id, version: session.version, settings: { ...session.settings, modelProfileId } })} />
                {active
                  ? <Button disabled={busy} onClick={() => send({ type: 'stop', sessionId: session.id, runId: active.runId })}><Square size={12} />停止生成</Button>
                  : <Button disabled={busy || !!editor || !canConnect} title="Enter 提交，Shift+Enter 换行" aria-describedby={!canConnect ? modelBlockerId : undefined} onClick={() => void submit()}>{hasDraft ? <><Send size={12} />发送</> : <><Sparkles size={12} />生成回复</>}</Button>}
              </div>
            </div>
            </div>
          </footer>
          </section>
          {contextOpen && <ContextPanel state={state} send={send} edit={editContext} close={() => { setContextOpen(false); contextTrigger.current!.focus() }} disabled={busy}
            openTools={() => setEditor({ kind: 'tools' })}
            create={(mode) => setEditor({ kind: 'custom', session, entry: null, initialMode: mode })}
            include={(instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.toolModule ? send({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId }) : setEditor({ kind: 'include', session, instance })}
            editVariable={(binding) => setEditor({ kind: 'variable', session, binding })} />}
          </div>
        </> : <div className="chat-panel">
          {error && <p role="alert" className="error-box mx-4 mt-3">{error}</p>}
          <div className="welcome"><img className="welcome-icon" src="./app-icon.png" alt="" width={88} height={88} /><h2>你的对话，由你决定</h2><p>把指令、角色、人设和资料组合成自己的对话实体。<br />直接编辑消息与上下文，保留每一次真实请求。</p><Button onClick={() => setEditor({ kind: 'create' })}><Plus size={16} />创建第一个实体</Button></div>
        </div>}
      </main>
    </div>
    {editor?.kind === 'delete' && <DeleteDialog target={editor.target} remove={remove} close={() => setEditor(null)} />}
    {editor?.kind === 'session-title' && <SessionTitleEditor session={editor.session} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'create' && <CreateEditor state={state} close={() => setEditor(null)} create={perform} />}
    {editor?.kind === 'presets' && <PresetManager state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'entity' && <EntityEditor entity={editor.entity} state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'global' && <GlobalSettings state={state} save={perform} close={() => setEditor(null)} showModelConnection={editor.showModelConnection} />}
    {editor?.kind === 'session-settings' && session && <SessionSettings state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'message' && <MessageEditor session={editor.session} messageId={editor.messageId} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'entry' && <EntryEditor session={editor.session} entry={editor.entry} item={editor.item} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'custom' && <CustomEditor session={editor.session} entry={editor.entry} initialMode={editor.initialMode} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'include' && <IncludeEditor session={editor.session} instance={editor.instance} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'variable' && <VariableEditor session={editor.session} binding={editor.binding} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'tools' && session && <ToolsEditor state={state} send={send} busy={busy} close={() => setEditor(null)} />}
    {editor?.kind === 'snapshots' && session && <RequestHistory key={session.id} sessionId={session.id} recent={state.runs} close={() => setEditor(null)} />}
  </div>
}
