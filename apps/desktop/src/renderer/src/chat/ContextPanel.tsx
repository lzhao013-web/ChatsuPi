import { useState } from 'react'
import { memoryScopeLabel } from '@chatsupi/core/memory'
import { MemoryEditor } from './MemoryEditor'
import { ArrowDown, ArrowUp, Layers3, Plus, RotateCcw, Trash2, Wrench, X } from 'lucide-react'
import type { ChatCommand, ChatState, ContextItem, Entity, ModuleEntry, ModuleInstance, ModuleMode, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { positionDetail, positionSummary } from './InjectionEditor'
import './context-editor.css'

export function ContextPanel({ state, send, save, edit, create, include, editVariable, openTools, openPreview, openEntitySettings, close, disabled }: {
  save: (command: ChatCommand) => Promise<void>; state: ChatState; send: (command: ChatCommand) => void; edit: (item: ContextItem) => void
  create: (mode: ModuleMode) => void; include: (instance: ModuleInstance) => void; editVariable: (binding: VariableBinding) => void; openTools: () => void; openPreview: () => void; openEntitySettings: (entity: Entity) => void; close: () => void; disabled: boolean
}) {
  const { ask, confirmDialog } = useConfirm()
  const session = state.session!
  const [bookId, setBookId] = useState<string | null>(null)
  const openBook = state.memoryBooks.find((book) => book.instanceId === bookId)
  const active = state.active.find((run) => run.sessionId === session.id)
  const locked = (item: ContextItem | undefined) => item?.source.kind === 'message' &&
    (active?.userMessageId === item.source.messageId || ((active?.result.kind === 'replace' || active?.result.kind === 'extend') && active.result.messageId === item.source.messageId))
  const entity = state.entities.find((entity) => entity.id === session.entityId)!
  const showTools = entity.instances.some((instance) => state.modules.some((module) => module.moduleId === instance.moduleId && module.hasTools))
    || state.toolGroups.length > 0 || state.toolCalls.length > 0
  const awaitingTools = state.toolCalls.some((call) => call.status === 'awaiting')
  const enabledToolCount = state.tools.filter((tool) => tool.enabled && !tool.issue).length
  const includedCount = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)).length
  const resolved = state.preview?.ok ? state.preview.value : state.preview
  const items = resolved?.items ?? []
  const byId = new Map(items.map((item) => [item.entryId, item]))
  const ordered = (resolved?.order ?? []).map((id) => byId.get(id)!)
  const system = ordered.filter((item) => item.mode.kind === 'system' && !item.reference)
  const books = (state.global.worldBooks ?? []).flatMap((book) => {
    const entries = ordered.filter((item) => item.reference?.bookId === book.id)
    return entries.length ? [{ book, entries }] : []
  })
  const dialogue = (resolved?.order ?? []).map((id) => items.find((item) => item.entryId === id)!).filter((item) => item.mode.kind !== 'system')
  const historyItems = dialogue.filter((item) => item.source.kind !== 'message' && !item.reference)
  const ordinaryItems = dialogue.filter((item) => item.source.kind === 'message')

  const section = (name: string, members: ContextItem[]) => <section className="context-subsection">
    <div className="context-subsection-head">
      <h4>{name}</h4>
      <span className="context-count-pill">{members.length}</span>
    </div>
    {members.length === 0 && <p className="context-empty-hint">暂无条目</p>}
    {members.map((item) => {
      const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
      const module = entry.source.kind === 'module' ? entry as ModuleEntry : null
      const overridden = module !== null && module.override !== null
      const placementChanged = module !== null && !!item.defaultMode && JSON.stringify(module.mode) !== JSON.stringify(item.defaultMode)
      const templateChanged = module !== null && item.defaultTemplate !== null && module.template !== item.defaultTemplate
      const participationChanged = module !== null && !module.enabled
      const hasResettableOverride = overridden || placementChanged || templateChanged || participationChanged
      const peers = item.mode.kind === 'system' ? system : item.position ? items.filter((other) => !other.reference && other.mode.kind === 'history' && other.position?.boundary === item.position!.boundary) : []
      const index = peers.findIndex((peer) => peer.entryId === item.entryId)
      const messageNumber = item.source.kind === 'message' ? session.messages.findIndex((message) => item.source.kind === 'message' && message.id === item.source.messageId) + 1 : null
      const targetCommand = { sessionId: session.id, version: session.version, entryId: entry.id }
      const statusText = item.excluded === 'instance-disabled' ? '实例已停用'
        : item.excluded === 'entry-disabled' ? '条目已排除'
          : item.excluded === 'empty' ? '空内容，不发送'
            : item.excluded === 'condition-unmet' ? '未命中'
              : item.excluded === 'source-disabled' ? '书库中已停用'
                : item.excluded === 'unsupported' ? '导入设置待处理'
                  : item.reference?.activation === 'constant' ? '常驻' : item.reference?.activation ? `命中「${item.reference.activation.keyword}」` : '参与上下文'
      return <article key={item.entryId} data-testid="context-entry" data-entry-id={entry.id}
        className={`context-card ${item.excluded ? 'is-excluded' : ''} ${hasResettableOverride ? 'is-overridden' : ''} ${item.issue ? 'has-issue' : ''}`}>
        <div className="context-card-heading">
          <strong className="context-card-title">{messageNumber && `聊天 #${messageNumber} · `}{item.label}</strong>
        </div>
        <div className="context-badges">
          <span className={`context-pill ${overridden ? 'is-accent' : ''}`}>
            {item.memoryScope ? memoryScopeLabel(item.memoryScope) : module ? overridden ? '本会话覆盖' : '跟随实体' : entry.source.kind === 'custom' ? '本会话自定义' : '引用会话消息'}
          </span>
          <span className={`context-pill ${item.excluded ? 'is-muted' : ''}`}>{statusText}</span>
          {item.template && !item.excluded && <span className={`context-pill ${item.expandedText === null ? 'is-danger' : 'is-template'}`}>{item.expandedText === null ? '模板异常' : '模板'}</span>}
          {module && item.defaultTemplate === true && !item.template && <span className="context-pill is-accent">普通文本 · 不展开变量</span>}
        </div>
        {item.mode.kind === 'history' && <p className={`context-position-line ${item.position ? '' : 'is-invalid'}`} title={positionDetail(item)}>{positionSummary(item, session)}</p>}
        {item.mode.kind === 'message' && <p className="context-position-line">普通消息 · {item.mode.role}</p>}
        {item.issue && <p className="error-box mt-2">{item.issue}</p>}
        <p className="context-excerpt line-clamp-3">{item.text || '（空内容）'}</p>
        {item.template && <details className="context-template-source"><summary>{item.expandedText === null ? '模板未展开 · 查看原文' : '模板已展开 · 查看原文'}</summary><pre>{item.templateText}</pre></details>}
        <div className="context-card-actions">
          <button type="button" className="text-button" disabled={disabled || locked(item)} onClick={() => edit(item)}>{item.memoryScope ? '调整注入位置' : module ? '编辑贡献' : entry.source.kind === 'custom' ? '编辑自定义条目' : '编辑消息'}</button>
          <button type="button" className="text-button" disabled={disabled || locked(item)} onClick={() => send({ type: 'entry.state', ...targetCommand, enabled: !entry.enabled })}>{entry.enabled ? '排除条目' : '参与条目'}</button>
          <span className="ml-auto flex items-center">
            {entry.source.kind === 'custom' && <button type="button" className="icon-button context-card-delete" aria-label="删除自定义条目" title="删除自定义条目" disabled={disabled} onClick={() => void (async () => {
              if (await ask({
                title: '删除自定义条目？',
                description: `确定删除当前会话的“${item.label}”吗？`,
                impact: '旧请求快照仍保留，不影响其他条目或实体配置。',
                warning: '此操作无法撤销。',
                confirmLabel: '删除自定义条目',
                destructiveIcon: true,
              })) send({ type: 'custom.delete', ...targetCommand })
            })()}><Trash2 size={14} aria-hidden="true" /></button>}
            {item.mode.kind !== 'message' && !item.reference && <>
              <button type="button" className="icon-button" aria-label={`上移${item.label}`} title="系统区排序或同一解析位置内排序" disabled={disabled || locked(item) || index <= 0 || locked(peers[index - 1])} onClick={() => send({ type: 'entry.move', ...targetCommand, direction: 'up' })}><ArrowUp size={14} /></button>
              <button type="button" className="icon-button" aria-label={`下移${item.label}`} title="系统区排序或同一解析位置内排序" disabled={disabled || locked(item) || index < 0 || index === peers.length - 1 || locked(peers[index + 1])} onClick={() => send({ type: 'entry.move', ...targetCommand, direction: 'down' })}><ArrowDown size={14} /></button>
            </>}
          </span>
        </div>
        {module && hasResettableOverride && <div className="context-reset-strip" role="group" aria-label={`恢复${item.label}的默认项`}>
          <span className="context-reset-label"><RotateCcw size={11} aria-hidden="true" />恢复默认</span>
          {overridden && <button type="button" className="context-reset-chip" aria-label="恢复正文默认" title="恢复正文默认" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'content' })}>正文</button>}
          {placementChanged && <button type="button" className="context-reset-chip" aria-label="恢复注入与位置默认" title="恢复注入与位置默认" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'placement' })}>注入与位置</button>}
          {templateChanged && <button type="button" className="context-reset-chip" aria-label="恢复模板模式默认" title="恢复模板模式默认" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'template' })}>模板模式</button>}
          {participationChanged && <button type="button" className="context-reset-chip" aria-label="恢复条目参与默认" title="恢复条目参与默认" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'participation' })}>条目参与</button>}
        </div>}
      </article>
    })}
  </section>

  return <><aside className="context-panel" aria-label="会话上下文" onKeyDown={(event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
      event.preventDefault(); close()
    }
  }}>
    <header className="context-panel-header">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><Layers3 size={17} aria-hidden="true" />会话上下文</h2>
        <button type="button" className="icon-button" aria-label="关闭上下文" onClick={close}><X size={17} aria-hidden="true" /></button>
      </div>
      <p className="hint mt-1 truncate" title={`只影响「${session.title}」，不修改实体默认配置。`}>注入设置仅影响「{session.title}」。</p>
      <button type="button" className="context-tools-bar" aria-haspopup="dialog" onClick={openPreview}>
        <Layers3 size={14} aria-hidden="true" />上下文预览
        <span className="context-count-pill ml-auto">{state.contextUsage?.estimatedInputTokens == null ? '估算不可用' : `已保存约 ${state.contextUsage.estimatedInputTokens.toLocaleString('zh-CN')} Token`}</span>
      </button>
      {showTools && <button type="button" className={`context-tools-bar ${awaitingTools ? 'is-awaiting' : ''}`} aria-label="工具与授权" aria-description={awaitingTools ? '有工具等待授权' : enabledToolCount > 0 ? `${enabledToolCount} 个可用` : undefined} aria-haspopup="dialog" onClick={openTools}>
        <Wrench size={14} aria-hidden="true" />
        <span>工具与授权</span>
        {awaitingTools ? <span className="context-pill is-warning ml-auto">待授权</span>
          : enabledToolCount > 0 && <span className="context-count-pill ml-auto">{enabledToolCount} 个可用</span>}
      </button>}
    </header>
    <div className="context-panel-body">
      <section className="context-section is-first" aria-label="模块参与">
        <div className="context-section-head">
          <h3>模块参与</h3>
          {entity.instances.length > 0 && <span className="context-count-pill">{includedCount}/{entity.instances.length} 已纳入</span>}
        </div>
        {entity.instances.length === 0 && <p className="context-empty-hint">实体尚未装配模块，可在实体设置中添加。</p>}
        {entity.instances.map((instance) => {
          const included = session.context.includedInstances.includes(instance.instanceId)
          const descriptor = state.modules.find((module) => module.moduleId === instance.moduleId)
          const issue = state.moduleIssues[instance.instanceId]
          const usesBooks = descriptor?.resourceBinding?.kind === 'world-books' && !issue
          return <div className={`context-instance-row ${included ? '' : 'is-unincluded'}`} key={instance.instanceId} data-testid="session-instance">
            <div className="context-instance-meta">
              <strong className="block truncate font-medium" title={instance.name}>{instance.name}</strong>
              <span className="hint block truncate">{descriptor?.name ?? instance.moduleId}</span>
              {issue && <div className="hint"><span>{issue}</span>{' '}<button type="button" className="text-button" onClick={() => openEntitySettings(entity)}>修复模块配置</button></div>}
            </div>
            {usesBooks ? <span className="hint">{!instance.enabled ? '实体已停用' : included ? '在会话设置中选书' : '保存选书后纳入'}</span> : included ? <select aria-label={`${instance.name}的会话参与状态`} disabled={disabled} value={session.context.instanceStates[instance.instanceId] === undefined ? 'default' : session.context.instanceStates[instance.instanceId] ? 'enabled' : 'disabled'}
              onChange={(event) => send({ type: 'module.state', sessionId: session.id, version: session.version, instanceId: instance.instanceId, state: event.target.value as 'default' | 'enabled' | 'disabled' })}>
              <option value="default">跟随实体（{instance.enabled ? '启用' : '停用'}）</option><option value="enabled">本会话启用</option><option value="disabled">本会话停用</option>
            </select> : <Button type="button" variant="secondary" className="context-include-button" disabled={disabled || !!issue} onClick={() => include(instance)}>未纳入 · 纳入当前会话</Button>}
          </div>
        })}
      </section>

      {state.memoryBooks.length > 0 && <section className="context-section" aria-label="记忆本"><h3>记忆本</h3>{state.memoryBooks.map((book) => <div key={book.instanceId} className="context-card">
        <strong>{book.name}</strong><p className="hint">{memoryScopeLabel(book.scope)} · {book.entries.length} 条{book.lockedBy && ' · 运行中，仅可查看'}</p>
        <div className="context-card-actions"><button className="text-button" onClick={() => setBookId(book.instanceId)}>查看与编辑条目</button>
          {entity.instances.find((instance) => instance.instanceId === book.instanceId)?.config.write === true && <label className="check-label"><input type="checkbox" disabled={disabled || !!active} checked={session.context.readOnlyMemory?.includes(book.instanceId) ?? false} onChange={(event) => send({ type: 'memory.read-only', sessionId: session.id, version: session.version, instanceId: book.instanceId, readOnly: event.target.checked })} />本会话模型只读</label>}</div>
      </div>)}</section>}
      <section className="context-section" aria-label="内容与覆盖">
        <div className="context-section-head">
          <h3>内容与覆盖</h3>
          <span className="context-count-pill">{system.length + historyItems.length} 条</span>
        </div>
        <div className="context-add-actions">
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => create({ kind: 'system' })}><Plus size={13} aria-hidden="true" />添加会话指令</Button>
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => create({ kind: 'history', position: 'start', role: 'user' })}><Plus size={13} aria-hidden="true" />添加会话资料</Button>
        </div>
        {state.preview && !state.preview.ok && <p role="alert" className="error-box mt-3">{state.preview.error}</p>}
        {section('系统区 · 各来源按序归并', system)}
        {section('会话资料与历史注释', historyItems)}
        {books.map(({ book, entries }) => <details className="context-disclosure" key={book.id}>
          <summary>{book.name} · 命中 {entries.filter((item) => item.excluded === null && item.reference?.activation !== 'constant').length} 条 · 常驻 {entries.filter((item) => item.excluded === null && item.reference?.activation === 'constant').length} 条</summary>
          {section('世界书条目', entries)}
        </details>)}
        <details className="context-disclosure">
          <summary>查看模型输入中的普通消息（{ordinaryItems.length}）</summary>
          {section('对话区 · 普通消息', ordinaryItems)}
        </details>
      </section>

      {(resolved?.bindings.length ?? 0) > 0 && <section className="context-section" aria-label="名称绑定">
        <div className="context-section-head">
          <h3>名称绑定</h3>
          <span className="context-count-pill">{resolved!.bindings.length}</span>
        </div>
        <p className="hint mb-2.5">来自已纳入实例。停用实例会停用名称，改名不改写历史或开场白。</p>
        {resolved!.bindings.map((binding) => <article className={`context-card ${binding.overridden ? 'is-overridden' : ''} ${binding.active ? '' : 'is-excluded'}`} data-testid="variable-binding" key={`${binding.instanceId}:${binding.name}`}>
          <div className="context-card-heading">
            <strong className="context-card-title"><code className="context-var-code">{`{{${binding.name}}}`}</code> = {binding.value || '（空名称）'}</strong>
          </div>
          <div className="context-badges">
            <span className={`context-pill ${binding.overridden ? 'is-accent' : ''}`}>{binding.overridden ? '本会话覆盖' : '跟随实体'}</span>
            <span className={`context-pill ${binding.active ? '' : 'is-muted'}`}>{binding.active ? '参与模板' : '实例停用，不参与模板'}</span>
          </div>
          <p className="hint mt-1.5">{binding.label}</p>
          <div className="context-card-actions">
            <button type="button" className="text-button" disabled={disabled} onClick={() => editVariable(binding)}>{`覆盖 {{${binding.name}}} 名称`}</button>
            {binding.overridden && <button type="button" className="text-button" disabled={disabled} onClick={() => send({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: binding.instanceId, name: binding.name, value: null })}>{`恢复 {{${binding.name}}} 名称默认`}</button>}
          </div>
        </article>)}
      </section>}

      <p className="hint mt-3">系统区与同一解析位置内支持跨来源排序。普通消息顺序在聊天区调整。</p>
    </div>
  </aside>
  {openBook && <MemoryEditor key={`${session.id}:${openBook.instanceId}:${openBook.revision}:${openBook.lockedBy}`} session={session} book={openBook} owner={state.sessions.find((item) => item.id === openBook.lockedBy)?.title} save={save} close={() => setBookId(null)} />}
  {confirmDialog}</>
}
