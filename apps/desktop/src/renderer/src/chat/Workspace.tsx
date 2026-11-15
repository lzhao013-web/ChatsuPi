import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, FlaskConical, Layers3, Menu, MessageSquare, Plus, RotateCcw, Send, Settings2, Sparkles, Square, Trash2 } from 'lucide-react'
import type { ChatCommand, ContextItem, CustomEntry, Entity, MessageEntry, ModuleEntry, ModuleInstance, ModuleMode, Session, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { App as ProbeApp } from '../App'
import { useChat } from './useChat'
import { EntityEditor } from './EntityEditor'
import { ModelEditor } from './ModelEditor'
import { EntryEditor, MessageEditor } from './ContentEditors'
import { ContextPanel } from './ContextPanel'
import { CustomEditor, IncludeEditor } from './CustomEditors'
import { VariableEditor } from './VariableEditor'
import { SearchSettings, ToolActivity, ToolsEditor } from './Tools'

type Editor = { kind: 'create'; presetId: string } | { kind: 'entity'; entity: Entity } | { kind: 'model'; session: Session | null } |
  { kind: 'message'; session: Session; messageId: string | null } | { kind: 'entry'; session: Session; entry: ModuleEntry; item: ContextItem } | { kind: 'snapshots' } | { kind: 'tools' } | { kind: 'search' } |
  { kind: 'custom'; session: Session; entry: CustomEntry | null; initialMode: ModuleMode } | { kind: 'include'; session: Session; instance: ModuleInstance } | { kind: 'variable'; session: Session; binding: VariableBinding }
const triggerNames = { send: '发送', generate: '生成回复', retry: '重试', regenerate: '重新生成' }
const statusNames = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }

export function Workspace() {
  const [probe, setProbe] = useState(window.chatsupi.available && location.hash === '#probe')
  if (probe) return <><div className="px-6 pt-4"><Button className="secondary-button" onClick={() => { history.replaceState(null, '', '#chat'); setProbe(false) }}>返回聊天</Button></div><ProbeApp /></>
  return <ChatWorkspace openProbe={() => { history.replaceState(null, '', '#probe'); setProbe(true) }} />
}

function ChatWorkspace({ openProbe }: { openProbe: () => void }) {
  const { state, error, setError, busy, progress, select, execute, send } = useChat()
  const [editor, setEditor] = useState<Editor | null>(null)
  const [entityId, setEntityId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [contextOpen, setContextOpen] = useState(false)
  const [allowTools, setAllowTools] = useState(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const composing = useRef(false)
  const session = state?.session ?? null
  const entity = state?.entities.find((item) => item.id === (session?.entityId ?? entityId)) ?? null
  const active = state?.active.find((item) => item.sessionId === session?.id)
  const lockedMessage = (id: string | undefined) => !!id && (active?.userMessageId === id || (active?.result.kind === 'replace' && active.result.messageId === id))
  const live = session && active && progress[session.id]?.runId === active.runId ? progress[session.id].text : active?.text ?? ''
  useEffect(() => { if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [session?.messages.length, live, session?.id, state?.toolCalls.length])
  const repeat = (command: ChatCommand) => { send(command); setAllowTools(false) }
  const perform = async (command: ChatCommand): Promise<void> => { await execute(command) }
  const choose = (id: string | null) => { setAllowTools(false); follow.current = true; setNavigationOpen(false); void select(id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '读取失败')) }
  const submit = async () => {
    if (!session) return
    const text = drafts[session.id] ?? ''
    try {
      await execute({ type: 'send', sessionId: session.id, version: session.version, text })
      setDrafts((current) => ({ ...current, [session.id]: '' })); follow.current = true
    } catch (cause) { setError(cause instanceof Error ? cause.message : '发送失败') }
  }
  if (!state) return <main className="p-8" role="status">{error || '正在打开本地会话…'}</main>
  const editContext = (item: ContextItem) => {
    if (!session) return
    const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
    if (entry.source.kind === 'message') setEditor({ kind: 'message', session, messageId: entry.source.messageId })
    else if (entry.source.kind === 'module') setEditor({ kind: 'entry', session, entry: entry as ModuleEntry, item })
    else setEditor({ kind: 'custom', session, entry: entry as CustomEntry, initialMode: (entry as CustomEntry).mode })
  }
  const bindings = state.preview?.ok ? state.preview.value.bindings : state.preview?.bindings ?? []
  const canConnect = session && (state.hasCredential || (session.model.provider.kind === 'openai-compatible' && session.model.provider.authMode === 'none'))
  return <div className="workspace">
    <header className="workspace-header">
      <button className="icon-button mobile-navigation" aria-label="打开导航" onClick={() => setNavigationOpen(!navigationOpen)}><Menu size={20} /></button>
      <div className="flex items-center gap-3"><span className="logo-mark"><Sparkles size={23} /></span><div><h1 className="font-semibold">ChatsuPi</h1><p className="hint">本地优先 · 模块组合</p></div></div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <button className="header-button" onClick={() => setEditor({ kind: 'model', session: null })}><Settings2 size={16} /><span>新会话模型</span></button>
        <button className="header-button" onClick={() => setEditor({ kind: 'search' })}>搜索服务</button>
        {window.chatsupi.available && <button className="header-button" onClick={openProbe}><FlaskConical size={16} /><span>技术验证台</span></button>}
        {session && <button className="header-button" onClick={() => setEditor({ kind: 'tools' })}>工具 · {state.tools.filter((tool) => tool.enabled && !tool.issue).length}</button>}
        {session && <button className="header-button" aria-label="上下文" onClick={() => setContextOpen(!contextOpen)}><Layers3 size={16} /><span>上下文</span></button>}
      </div>
    </header>
    <div className="workspace-body">
      <nav className={`navigation-panel ${navigationOpen ? 'is-open' : ''}`} aria-label="实体和会话">
        <Button className="w-full" onClick={() => setEditor({ kind: 'create', presetId: 'assistant' })}><Plus size={16} />创建基础助手</Button>
        <Button className="secondary-button mt-2 w-full" onClick={() => setEditor({ kind: 'create', presetId: 'rp' })}><Plus size={16} />创建 1v1 RP</Button>
        <p className="hint mb-2 mt-6">你的对话实体</p>
        {state.entities.map((item) => <section key={item.id} className="mb-4">
          <button className={`entity-button ${entity?.id === item.id ? 'selected' : ''}`} onClick={() => {
            setEntityId(item.id); choose(state.sessions.find((session) => session.entityId === item.id)?.id ?? null)
          }}><span className="avatar">{item.name.slice(0, 1)}</span><span className="truncate">{item.name}</span></button>
          <div className="ml-3 mt-1 border-l border-purple-100 pl-3">{state.sessions.filter((session) => session.entityId === item.id).map((summary) => <div className="session-row" key={summary.id}>
            <button className={session?.id === summary.id ? 'session-link selected' : 'session-link'} onClick={() => { setEntityId(item.id); choose(summary.id) }}><MessageSquare size={13} /><span className="truncate">{summary.title}</span>{state.active.some((run) => run.sessionId === summary.id) && <span className="activity-dot" />}</button>
            <button className="icon-button" aria-label={`删除会话${summary.title}`} disabled={busy || state.active.some((run) => run.sessionId === summary.id)} onClick={() => {
              if (confirm(`删除会话“${summary.title}”及其消息、运行与请求快照？`)) send({ type: 'session.delete', sessionId: summary.id, version: summary.version })
            }}><Trash2 size={13} /></button>
          </div>)}</div>
        </section>)}
        {!state.entities.length && <p className="hint mt-4">从预设创建后，指令与资料都可以继续增删和独立配置。</p>}
        {entity && <div className="mt-auto flex flex-col gap-2 pt-4">
          <Button className="secondary-button" disabled={busy} onClick={() => send({ type: 'session.create', entityId: entity.id, title: `对话 ${state.sessions.filter((session) => session.entityId === entity.id).length + 1}` })}><Plus size={15} />新建会话</Button>
          <Button className="secondary-button" onClick={() => setEditor({ kind: 'entity', entity })}>配置模块</Button>
          <button className="text-button text-red-700" disabled={busy || state.active.some((run) => state.sessions.some((session) => session.id === run.sessionId && session.entityId === entity.id))} onClick={() => {
            const related = state.sessions.filter((session) => session.entityId === entity.id)
            if (confirm(`删除“${entity.name}”及其 ${related.length} 个会话（${related.map((session) => session.title).join('、') || '无'}）、消息和快照？`)) send({ type: 'entity.delete', id: entity.id, revision: entity.revision, confirmedSessionIds: related.map((session) => session.id) })
          }}>删除实体及关联会话</button>
        </div>}
      </nav>
      <main className="chat-panel">
        {error && <p role="alert" className="error-box mx-4 mt-3">{error}</p>}
        {session ? <>
          <header className="chat-header"><div className="min-w-0"><h2 className="truncate font-semibold">{entity?.name} <span className="font-normal text-slate-500">/ {session.title}</span></h2>
            <button className="text-button text-left" onClick={() => setEditor({ kind: 'model', session })}>{session.model.provider.modelId} · 模型设置</button></div>
            <div className="ml-auto flex gap-2"><button className="text-button" disabled={busy || active?.result.kind === 'replace'} onClick={() => setEditor({ kind: 'message', session, messageId: null })}>插入消息</button><button className="text-button" onClick={() => setEditor({ kind: 'snapshots' })}>历史请求</button></div>
          </header>
          <div ref={scroll} className="message-list" onScroll={() => { const el = scroll.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72 }}>
            {!session.messages.length && <div className="empty-conversation"><Sparkles size={28} /><h3>开始这一段对话</h3><p>模块提供默认内容，你决定实际发送什么。</p><button className="text-button" onClick={() => setEditor({ kind: 'entity', entity: entity! })}>编辑指令与资料</button></div>}
            {session.messages.map((message, index) => {
              const entry = session.context.entries.find((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id) as MessageEntry
              const role = entry.mode.kind === 'system' ? 'system' : entry.mode.role
              const locked = lockedMessage(message.id)
              return <article key={message.id} data-testid="chat-message" className={`message-card ${message.author === 'user' ? 'from-user' : 'from-assistant'} ${!entry.enabled ? 'is-excluded' : ''}`}>
                <div className="message-meta"><strong>{message.author === 'user' ? '你' : message.author === 'model' || message.author === 'initial' ? entity?.name : '手动消息'}</strong><span>{role === 'system' ? '已移入系统区' : role}</span>{message.author === 'initial' && <span>配置的开场白 · 未调用模型</span>}{message.edited && <span>已编辑</span>}{!entry.enabled && <span>已排除</span>}{message.status !== 'complete' && <span>未完成 · {message.status === 'cancelled' ? '取消' : '失败'}</span>}</div>
                <div className="message-text">{message.text || '（空回复）'}</div>
                {message.author === 'initial' && <details className="mt-2 text-xs"><summary>开场白初始化来源 · 只读</summary><pre>{JSON.stringify(message.initialization, null, 2)}</pre></details>}
                {state.toolCalls.some((call) => call.runId === message.runId) && <details className="my-2 text-sm"><summary>查看本次工具执行</summary>{state.toolCalls.filter((call) => call.runId === message.runId).map((call) => <div key={call.callId}><strong>{call.tool?.label ?? call.name} · {call.status}</strong><pre>{call.result}</pre></div>)}</details>}
                <div className="message-actions">
                  <button disabled={busy || locked} className="text-button" onClick={() => setEditor({ kind: 'message', session, messageId: message.id })}>编辑</button>
                  <button disabled={busy || locked} className="text-button" onClick={() => send({ type: 'message.save', sessionId: session.id, version: session.version, messageId: message.id, text: message.text, role, enabled: !entry.enabled })}>{entry.enabled ? '排除上下文' : '参与上下文'}</button>
                  <button disabled={busy || locked || index === 0 || lockedMessage(session.messages[index - 1]?.id)} className="icon-button" aria-label="上移消息" onClick={() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'up' })}><ArrowUp size={13} /></button>
                  <button disabled={busy || locked || index === session.messages.length - 1 || lockedMessage(session.messages[index + 1]?.id)} className="icon-button" aria-label="下移消息" onClick={() => send({ type: 'message.move', sessionId: session.id, version: session.version, messageId: message.id, direction: 'down' })}><ArrowDown size={13} /></button>
                  {state.generation.regenerate?.messageId === message.id && <button className="text-button" disabled={busy || !!active || !!editor || !canConnect} onClick={() => repeat({ type: 'regenerate', sessionId: session.id, version: session.version, messageId: message.id, allowTools })}>重新生成</button>}
                  <button disabled={busy || locked} className="icon-button" aria-label="删除消息" onClick={() => { if (confirm('删除这条消息？过去的请求快照仍保留。')) send({ type: 'message.delete', sessionId: session.id, version: session.version, messageId: message.id }) }}><Trash2 size={13} /></button>
                </div>
              </article>
            })}
            <ToolActivity state={state} send={send} busy={busy} />
            {active && <article className="message-card from-assistant" data-testid="streaming-message"><p className="message-meta">{active.result.kind === 'replace' ? '正在生成替换内容…成功后才替换原回复。' : '正在生成…'}</p><div className="message-text">{live || '等待模型响应…'}</div></article>}
            {state.runs[0] && ['failed', 'cancelled', 'interrupted'].includes(state.runs[0].status) && <p className="warning-box">最近一次运行：{statusNames[state.runs[0].status]}。{state.runs[0].error || '部分输出默认不参与上下文。'}</p>}
          </div>
          <footer className="composer">
            {state.tools.filter((tool) => tool.enabled && tool.issue).map((tool) => <p className="hint mb-2" key={tool.key}>{tool.label}未配置，不会声明给模型：{tool.issue}</p>)}
            {!!state.toolCalls.length && <label className="check-label mb-2"><input type="checkbox" checked={allowTools} disabled={!!active} onChange={(event) => setAllowTools(event.target.checked)} />下次重试或重新生成允许重新调用工具（可能再次读取、传输或收费）</label>}
            {!!state.toolCalls.length && <p className="hint mb-2">默认仅生成回答，不重做已有工具操作。结果未知时请先核实。</p>}
            {!canConnect && <p className="hint mb-2">先在本会话的模型设置中配置 Key，或明确选择无需鉴权的自定义接口。</p>}
            <textarea aria-label="输入消息" rows={3} placeholder="输入消息，Enter 发送，Shift+Enter 换行" value={drafts[session.id] ?? ''}
              onChange={(event) => setDrafts({ ...drafts, [session.id]: event.target.value })}
              onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current) {
                event.preventDefault(); if (!busy && !active && !editor && canConnect && drafts[session.id]?.trim()) void submit()
              } }} />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3"><p className="hint">按已保存上下文生成 · 未发送文字仅由“发送”提交</p><div className="flex flex-wrap gap-2">
              {!active && <>
                <Button className="secondary-button" disabled={busy || !!editor || !canConnect} onClick={() => send({ type: 'generate', sessionId: session.id, version: session.version })}><Sparkles size={15} />生成回复</Button>
                {state.generation.retry && <Button className="secondary-button" disabled={busy || !!editor || !canConnect} onClick={() => repeat({ type: 'retry', sessionId: session.id, version: session.version, runId: state.generation.retry!.runId, allowTools })}><RotateCcw size={15} />重试</Button>}
              </>}{active
              ? <Button disabled={busy} onClick={() => send({ type: 'stop', sessionId: session.id, runId: active.runId })}><Square size={15} />停止生成</Button>
              : <Button disabled={busy || !!editor || !canConnect || !drafts[session.id]?.trim()} onClick={() => void submit()}><Send size={15} />发送</Button>}</div></div>
          </footer>
        </> : <div className="welcome"><div className="welcome-icon"><Sparkles size={36} /></div><h2>你的对话，由你决定</h2><p>把指令、角色、人设和资料组合成自己的对话实体。<br />直接编辑消息与上下文，保留每一次真实请求。</p><Button onClick={() => setEditor({ kind: 'create', presetId: 'assistant' })}><Plus size={16} />创建第一个助手</Button></div>}
      </main>
      {session && contextOpen && <ContextPanel state={state} send={send} edit={editContext} close={() => setContextOpen(false)} disabled={busy}
        create={(mode) => setEditor({ kind: 'custom', session, entry: null, initialMode: mode })}
        include={(instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.toolModule ? send({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId }) : setEditor({ kind: 'include', session, instance })}
        editVariable={(binding) => setEditor({ kind: 'variable', session, binding })} />}
    </div>
    {editor?.kind === 'create' && <CreateEditor initialPreset={editor.presetId} presets={state.presets} close={() => setEditor(null)} create={async (name, presetId) => {
      const result = await execute({ type: 'entity.create', presetId, name })
      if (result.kind !== 'entity') throw new Error('创建实体未返回实体身份')
      setEntityId(result.id)
      await execute({ type: 'session.create', entityId: result.id, title: '对话 1' })
    }} />}
    {editor?.kind === 'entity' && <EntityEditor entity={editor.entity} state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'model' && <ModelEditor initial={editor.session?.model ?? state.defaults} models={state.models} hasCredential={editor.session ? state.hasCredential : state.defaultHasCredential} scope={editor.session ? `仅会话“${editor.session.title}”` : '之后新建的会话，不修改已有会话'} close={() => setEditor(null)}
      save={async (settings, apiKey) => { await perform({ type: 'model.save', sessionId: editor.session?.id ?? null, version: editor.session?.version ?? null, settings, ...(apiKey ? { apiKey } : {}) }) }} />}
    {editor?.kind === 'message' && <MessageEditor session={editor.session} messageId={editor.messageId} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'entry' && <EntryEditor session={editor.session} entry={editor.entry} item={editor.item} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'custom' && <CustomEditor session={editor.session} entry={editor.entry} initialMode={editor.initialMode} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'include' && <IncludeEditor session={editor.session} instance={editor.instance} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'variable' && <VariableEditor session={editor.session} binding={editor.binding} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'tools' && session && <ToolsEditor state={state} send={send} busy={busy} close={() => setEditor(null)} />}
    {editor?.kind === 'search' && <SearchSettings state={state} save={perform} close={() => setEditor(null)} />}
    {editor?.kind === 'snapshots' && <Dialog title="历史请求 · 只读" onClose={() => setEditor(null)}>
      <p className="hint mb-4">当前展示最近 20 次运行，更早记录仍保存在数据库。冻结输入保留当时的配置、来源、覆盖和排除原因。逻辑映射不是供应商原样消息数组，实际字段单独列出。</p>
      {!state.runs.length && <p>尚无运行记录。</p>}
      {state.runs.map((run) => <article className="editor-card mb-4" key={run.id}><strong>{triggerNames[run.trigger]} · {statusNames[run.status]} · {new Date(run.createdAt).toLocaleString()}</strong><p className="hint">{run.result.kind === 'replace' ? `替换消息：${run.result.messageId}` : '追加回复'}{run.retriedRunId && ` · 重试来源：${run.retriedRunId}`}</p>{run.error && <p className="error-box">{run.error}</p>}
        <details className="mt-3"><summary>本次输出（失败或取消时可能不完整）</summary><pre>{run.text || '（没有保存的输出）'}</pre></details>
        <details className="mt-3"><summary>当时的冻结输入与逻辑来源</summary><pre>{run.inputJson}</pre></details>
        {run.requests.map((request) => <details key={request.sequence} className="mt-3"><summary>实际请求字段 #{request.sequence}</summary><pre>{request.payloadJson}</pre></details>)}
        {!run.requests.length && <p className="hint">没有捕获请求字段，不代表已发送到模型。</p>}
      </article>)}
    </Dialog>}
  </div>
}

function CreateEditor({ initialPreset, presets, create, close }: { initialPreset: string; presets: { id: string; name: string }[]; create: (name: string, presetId: string) => Promise<void>; close: () => void }) {
  const [presetId, setPresetId] = useState(initialPreset)
  const [name, setName] = useState(initialPreset === 'assistant' ? '我的助手' : '林'), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const preset = presets.find((item) => item.id === presetId)!
  return <Dialog title={`创建${preset.name}`} onClose={close}><p className="hint mb-4">预设只决定初始模块组合，创建后可以自由调整。RP 预设装配角色、人设、指令和资料，并初始化一次可编辑开场白，不调用模型。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <label>创建预设<select disabled={busy} value={presetId} onChange={(event) => setPresetId(event.target.value)}>{presets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label className="mt-3">{presetId === 'assistant' ? '助手名称' : '实体名称'}<input value={name} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
    <div className="mt-5 flex justify-end"><Button disabled={busy || !name.trim()} onClick={() => {
      setBusy(true); void create(name, presetId).then(close).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '创建失败')).finally(() => setBusy(false))
    }}>{presetId === 'assistant' ? '创建助手' : '创建角色'}</Button></div>
  </Dialog>
}
