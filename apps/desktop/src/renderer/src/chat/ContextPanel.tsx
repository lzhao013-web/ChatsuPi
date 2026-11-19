import { useState } from 'react'
import { ArrowDown, ArrowUp, Layers3, Maximize2, Plus, RotateCcw, Trash2, Wrench, X } from 'lucide-react'
import type { ChatCommand, ChatState, ContextItem, ModuleEntry, ModuleInstance, ModuleMode, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { positionDescription, positionDetail, positionSummary } from './InjectionEditor'
import './context-editor.css'

const operationLabels = {
  generate: '生成回复 · 追加',
  retry: '重试最近运行',
  regenerate: '重新生成末尾回复',
} as const

export function ContextPanel({ state, send, edit, create, include, editVariable, openTools, close, disabled }: {
  state: ChatState; send: (command: ChatCommand) => void; edit: (item: ContextItem) => void
  create: (mode: ModuleMode) => void; include: (instance: ModuleInstance) => void; editVariable: (binding: VariableBinding) => void; openTools: () => void; close: () => void; disabled: boolean
}) {
  const [operation, setOperation] = useState<'generate' | 'retry' | 'regenerate'>('generate')
  const [previewDialogOpen, setPreviewDialogOpen] = useState(false)
  const { ask, confirmDialog } = useConfirm()
  const selectedPreview = operation === 'generate' ? state.preview : state.generation[operation]?.preview
  const target = operation === 'regenerate' ? state.generation.regenerate?.messageId
    : operation === 'retry' && state.generation.retry?.result.kind === 'replace' ? state.generation.retry.result.messageId : null
  const session = state.session!
  const active = state.active.find((run) => run.sessionId === session.id)
  const locked = (item: ContextItem | undefined) => item?.source.kind === 'message' &&
    (active?.userMessageId === item.source.messageId || (active?.result.kind === 'replace' && active.result.messageId === item.source.messageId))
  const entity = state.entities.find((entity) => entity.id === session.entityId)!
  const showTools = entity.instances.some((instance) => state.modules.some((module) => module.moduleId === instance.moduleId && module.toolModule))
    || state.toolGroups.length > 0 || state.toolCalls.length > 0
  const awaitingTools = state.toolCalls.some((call) => call.status === 'awaiting')
  const enabledToolCount = state.tools.filter((tool) => tool.enabled && !tool.issue).length
  const includedCount = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)).length
  const resolved = state.preview?.ok ? state.preview.value : state.preview
  const items = resolved?.items ?? []
  const system = items.filter((item) => item.mode.kind === 'system')
  const dialogue = (resolved?.order ?? []).map((id) => items.find((item) => item.entryId === id)!).filter((item) => item.mode.kind !== 'system')
  const historyItems = dialogue.filter((item) => item.source.kind !== 'message')
  const ordinaryItems = dialogue.filter((item) => item.source.kind === 'message')

  const renderPreviewContent = (inDialog: boolean) => <>
    <p className="hint my-2">不含未发送输入。系统区汇总一次，历史内资料按普通消息表达。供应商实际字段请查看历史请求。</p>
    {target && <p className="warning-box my-2">替换目标消息将在本次生成时临时排除，不改变原参与开关。</p>}
    {!selectedPreview && <p className="context-empty-hint">当前没有可用的操作目标。</p>}
    {selectedPreview && !selectedPreview.ok && <p role="alert" className="error-box">{selectedPreview.error}</p>}
    {selectedPreview?.ok && <>
      {selectedPreview.value.items.some((item) => item.mode.kind === 'history') && <div className="context-preview-positions">
        {selectedPreview.value.items.filter((item) => item.mode.kind === 'history').map((item) => <p className="hint" key={item.entryId}>
          <strong>{item.label}</strong> · {positionDescription(item, session)}{item.excluded && ' · 本次不发送'}
        </p>)}
      </div>}
      <div className={inDialog ? 'context-preview-messages is-wide' : 'context-preview-messages'} data-testid={inDialog ? undefined : 'operation-preview'}>
        {selectedPreview.value.messages.map((message, index) => <article className="context-preview-message" key={index}>
          <header className="context-preview-message-head">
            <span className="context-pill">{message.role}</span>
            <span className="hint">#{index + 1} · {message.content.length} 字</span>
          </header>
          <pre>{message.content || '（空内容）'}</pre>
        </article>)}
      </div>
    </>}
  </>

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
      const peers = item.mode.kind === 'system' ? system : item.position ? items.filter((other) => other.mode.kind === 'history' && other.position?.boundary === item.position!.boundary) : []
      const index = peers.findIndex((peer) => peer.entryId === item.entryId)
      const messageNumber = item.source.kind === 'message' ? session.messages.findIndex((message) => item.source.kind === 'message' && message.id === item.source.messageId) + 1 : null
      const targetCommand = { sessionId: session.id, version: session.version, entryId: entry.id }
      const statusText = item.excluded === 'instance-disabled' ? '实例已停用'
        : item.excluded === 'entry-disabled' ? '条目已排除'
          : item.excluded === 'empty' ? '空内容，不发送' : '参与上下文'
      return <article key={item.entryId} data-testid="context-entry" data-entry-id={entry.id}
        className={`context-card ${item.excluded ? 'is-excluded' : ''} ${hasResettableOverride ? 'is-overridden' : ''} ${item.issue ? 'has-issue' : ''}`}>
        <div className="context-card-heading">
          <strong className="context-card-title">{messageNumber && `聊天 #${messageNumber} · `}{item.label}</strong>
        </div>
        <div className="context-badges">
          <span className={`context-pill ${overridden ? 'is-accent' : ''}`}>
            {module ? overridden ? '本会话覆盖' : '跟随实体' : entry.source.kind === 'custom' ? '本会话自定义' : '引用会话消息'}
          </span>
          <span className={`context-pill ${item.excluded ? 'is-muted' : ''}`}>{statusText}</span>
          {item.template && <span className={`context-pill ${item.expandedText === null ? 'is-danger' : 'is-template'}`}>{item.expandedText === null ? '模板异常' : '模板'}</span>}
          {module && item.defaultTemplate === true && !item.template && <span className="context-pill is-accent">普通文本 · 不展开变量</span>}
        </div>
        {item.mode.kind === 'history' && <p className={`context-position-line ${item.position ? '' : 'is-invalid'}`} title={positionDetail(item)}>{positionSummary(item, session)}</p>}
        {item.mode.kind === 'message' && <p className="context-position-line">普通消息 · {item.mode.role}</p>}
        {item.issue && <p className="error-box mt-2">{item.issue}</p>}
        <p className="context-excerpt line-clamp-3">{item.text || '（空内容）'}</p>
        {item.template && <details className="context-template-source"><summary>{item.expandedText === null ? '模板未展开 · 查看原文' : '模板已展开 · 查看原文'}</summary><pre>{item.templateText}</pre></details>}
        <div className="context-card-actions">
          <button type="button" className="text-button" disabled={disabled || locked(item)} onClick={() => edit(item)}>{module ? '编辑贡献' : entry.source.kind === 'custom' ? '编辑自定义条目' : '编辑消息'}</button>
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
            {item.mode.kind !== 'message' && <>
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
      <p className="hint mt-1 truncate" title={`只影响「${session.title}」，不修改实体默认配置。`}>只影响「{session.title}」，不修改实体默认配置。</p>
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
          return <div className={`context-instance-row ${included ? '' : 'is-unincluded'}`} key={instance.instanceId} data-testid="session-instance">
            <div className="context-instance-meta">
              <strong className="block truncate font-medium" title={instance.name}>{instance.name}</strong>
              <span className="hint block truncate">{state.modules.find((module) => module.moduleId === instance.moduleId)?.name ?? instance.moduleId}</span>
            </div>
            {included ? <select aria-label={`${instance.name}的会话参与状态`} disabled={disabled} value={session.context.instanceStates[instance.instanceId] === undefined ? 'default' : session.context.instanceStates[instance.instanceId] ? 'enabled' : 'disabled'}
              onChange={(event) => send({ type: 'module.state', sessionId: session.id, version: session.version, instanceId: instance.instanceId, state: event.target.value as 'default' | 'enabled' | 'disabled' })}>
              <option value="default">跟随实体（{instance.enabled ? '启用' : '停用'}）</option><option value="enabled">本会话启用</option><option value="disabled">本会话停用</option>
            </select> : <Button type="button" variant="secondary" className="context-include-button" disabled={disabled} onClick={() => include(instance)}>未纳入 · 纳入当前会话</Button>}
          </div>
        })}
      </section>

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

      <section className="context-section" aria-label="有效输入预览">
        <details className="context-preview-disclosure">
          <summary>按操作预览有效输入（逻辑编译）</summary>
          <div className="context-preview-toolbar">
            <label>预览操作<select value={operation} onChange={(event) => setOperation(event.target.value as typeof operation)}>
              <option value="generate">{operationLabels.generate}</option>
              <option value="retry">{operationLabels.retry}</option>
              <option value="regenerate">{operationLabels.regenerate}</option>
            </select></label>
            <Button type="button" variant="secondary" className="context-expand-preview" onClick={() => setPreviewDialogOpen(true)}>
              <Maximize2 size={13} aria-hidden="true" />放大查看
            </Button>
          </div>
          {renderPreviewContent(false)}
        </details>
        <p className="hint mt-3">系统区与同一解析位置内支持跨来源排序；普通消息顺序在聊天区调整。</p>
      </section>
    </div>
  </aside>
  {previewDialogOpen && <Dialog title="有效输入预览（逻辑编译）" className="context-preview-dialog" onClose={() => setPreviewDialogOpen(false)}
    footer={<div className="app-dialog-actions">
      <Button type="button" variant="secondary" onClick={() => setPreviewDialogOpen(false)}>关闭</Button>
    </div>}>
    <div className="context-preview-tabs" role="tablist" aria-label="预览操作切换">
      {(['generate', 'retry', 'regenerate'] as const).map((kind) => <button key={kind} type="button" role="tab" aria-selected={operation === kind}
        className={`context-preview-tab ${operation === kind ? 'is-active' : ''}`}
        onClick={() => setOperation(kind)}>{operationLabels[kind]}</button>)}
    </div>
    {renderPreviewContent(true)}
  </Dialog>}
  {confirmDialog}</>
}
