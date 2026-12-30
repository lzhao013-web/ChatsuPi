import { flowNodes, processingFlowSchema, stepEnabled } from '@chatsupi/core/processing'
import { ModuleParticipation } from './ModuleParticipation'
import { useState, type ReactNode } from 'react'
import { memoryScopeLabel } from '@chatsupi/core/memory'
import { moduleOwner, moduleSources, type EntityTarget, type SceneTarget, type SessionTarget } from './settings-targets'
import { tableIdentity, tableSchema, tableScopes } from '@chatsupi/core/data-table'
import { TableRecords } from './TableRecords'
import { MemoryEditor } from './MemoryEditor'
import { InitialStatus } from './StatusReply'
import { ArrowDown, ArrowUp, ChevronRight, Eye, Layers3, Plus, RotateCcw, Trash2, Wrench, X } from 'lucide-react'
import type { ChatCommand, SessionChatState, ContextItem, ModuleEntry, ModuleInstance, ModuleMode, VariableBinding } from '@chatsupi/core/chat-contracts'
import { useConfirm } from '../components/ui/confirm-dialog'
import { positionDetail, positionSummary } from './InjectionEditor'
import './context-editor.css'

function PanelGroup({ title, count, children, issues }: { title: string; count: string; children: ReactNode; issues?: ReactNode }) {
  return <section className="context-group" aria-label={title}>
    <details>
      <summary className="context-row-heading"><span>{title}</span><small>{count}</small><ChevronRight size={15} aria-hidden="true" /></summary>
      <div className="context-group-body">{children}</div>
    </details>
    {issues}
  </section>
}

export function ContextPanel({ state, send, save, edit, create, include, editVariable, openTools, openPreview, openSettings, close, disabled, hasDraft }: {
  hasDraft: boolean
  save: (command: ChatCommand) => Promise<void>; state: SessionChatState; send: (command: ChatCommand) => void; edit: (item: ContextItem) => void
  create: (mode: ModuleMode) => void; include: (instance: ModuleInstance) => void; editVariable: (binding: VariableBinding) => void; openTools: () => void; openPreview: () => void; openSettings: (target: EntityTarget | SceneTarget | SessionTarget) => void; close: () => void; disabled: boolean
}) {
  const { ask, confirmDialog } = useConfirm()
  const session = state.session
  const [bookId, setBookId] = useState<string | null>(null)
  const openBook = state.memoryBooks.find((book) => book.instanceId === bookId)
  const active = state.active.find((run) => run.sessionId === session.id)
  const locked = (item: ContextItem | undefined) => item?.source.kind === 'message' &&
    (active?.userMessageId === item.source.messageId || ((active?.result.kind === 'replace' || active?.result.kind === 'extend') && active.result.messageId === item.source.messageId))
  const entity = state.currentEntity
  const [tableId, setTableId] = useState<string>()
  const tables = entity.instances.flatMap(instance => {
    if (instance.moduleId !== tableIdentity.moduleId || !session.context.includedInstances.includes(instance.instanceId) || !(session.context.instanceStates[instance.instanceId] ?? instance.enabled)) return []
    const config = tableSchema.safeParse(instance.config).data
    return config ? [{ instanceId: instance.instanceId, name: instance.name, config }] : []
  })
  const openTable = tables.find(table => table.instanceId === tableId)
  const scene = state.scenes.find(s => s.id === session.scene?.id)
  const sources = moduleSources(state, scene)
  const sourceLabel = (id: string) => moduleOwner(sources.get(id))
  const showTools = entity.instances.some((instance) => state.modules.some((module) => module.moduleId === instance.moduleId && module.hasTools))
    || state.toolGroups.length > 0 || state.toolCalls.length > 0 || state.toolGrants.length > 0
  const awaitingTools = state.toolCalls.some((call) => call.status === 'awaiting')
  const enabledToolCount = state.tools.filter((tool) => tool.enabled && !tool.issue).length
  const includedCount = entity.instances.filter((instance) => session.context.includedInstances.includes(instance.instanceId)).length
  const resolved = state.preview.ok ? state.preview.value : state.preview
  const items = resolved.items
  const byId = new Map(items.map((item) => [item.entryId, item]))
  const ordered = resolved.order.map((id) => byId.get(id)!)
  const system = ordered.filter((item) => item.mode.kind === 'system' && !item.reference && item.source.kind !== 'tool' && item.entryId !== 'scene-public' && item.entryId !== 'scene-situation')
  const books = (state.global.worldBooks ?? []).flatMap((book) => {
    const entries = ordered.filter((item) => item.reference?.bookId === book.id)
    return entries.length ? [{ book, entries }] : []
  })
  const dialogue = ordered.filter((item) => item.mode.kind !== 'system')
  const historyItems = dialogue.filter((item) => item.source.kind !== 'message' && !item.reference && !item.archiveId)
  const ordinaryItems = dialogue.filter((item) => item.source.kind === 'message')
  const { estimatedInputTokens, tokensBySource, contextWindow } = state.contextUsage
  const inlineEstimates = estimatedInputTokens !== null && state.preview.ok && !state.preview.value.outputCarrier
  const excludedMessages = ordinaryItems.filter(item => item.excluded).length
  const messageCount = [
    `${ordinaryItems.length} 条`,
    excludedMessages > 0 && `${excludedMessages} 条已排除`,
    inlineEstimates && `约 ${ordinaryItems.reduce((sum, item) => sum + (tokensBySource[item.entryId] ?? 0), 0).toLocaleString('zh-CN')} Token`,
  ].filter(Boolean).join(' · ')

  const entries = (members: ContextItem[]) => members.map((item) => {
      const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
      const module = entry.source.kind === 'module' ? entry as ModuleEntry : null
      const source = module && sources.get(module.source.instanceId)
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
        : item.excluded === 'compressed' ? '已压缩'
        : item.excluded === 'entry-disabled' ? '条目已排除'
          : item.excluded === 'empty' ? '空内容，不发送'
            : item.excluded === 'condition-unmet' ? '未命中'
              : item.excluded === 'source-disabled' ? '书库中已停用'
                : item.excluded === 'unsupported' ? '导入设置待处理'
                  : item.reference?.activation === 'constant' ? '常驻' : item.reference?.activation ? `命中「${item.reference.activation.keyword}」` : '参与上下文'
      const title = `${messageNumber ? `聊天 #${messageNumber} · ` : ''}${item.label}`
      return <div key={item.entryId} data-testid="context-entry" data-entry-id={entry.id} className="context-entry-row">
        <label className="context-activation" title={entry.enabled ? '取消激活此条目' : '激活此条目'}>
          <input className="settings-switch" type="checkbox" role="switch" aria-label={`激活条目：${title}`}
            checked={entry.enabled} disabled={disabled || locked(item)}
            onChange={event => send({ type: 'entry.state', ...targetCommand, enabled: event.currentTarget.checked })} />
        </label>
        <details className="context-entry">
        <summary className="context-entry-heading">
          <span className="context-row-heading">
            <span className={`context-entry-name ${item.excluded ? 'is-muted' : ''}`} title={title}>{title}</span>
            {(overridden || placementChanged || templateChanged) && <small className="is-changed">本会话已改</small>}
            {(item.excluded || item.reference?.activation) && <small>{statusText}</small>}
            {inlineEstimates && !item.excluded && <small className="context-entry-cost" data-source={item.mode.kind === 'message' ? 'history' : item.mode.kind === 'system' ? 'system' : 'reference'}>
              ≈ {tokensBySource[item.entryId].toLocaleString('zh-CN')}<span className="sr-only"> Token</span>
            </small>}
            <ChevronRight size={14} aria-hidden="true" />
          </span>
          {item.issue && <span className="context-issue">{item.issue}</span>}
        </summary>
        <div className="context-entry-body">
        <div className="context-meta-line">
          <span className={overridden ? 'is-accent' : undefined}>
            {item.memoryScope ? memoryScopeLabel(item.memoryScope) : module ? overridden ? '本会话覆盖' : `跟随${sourceLabel(module.source.instanceId)}` : entry.source.kind === 'custom' ? '本会话自定义' : '引用会话消息'}
          </span>
          <span className={item.excluded ? 'is-muted' : undefined}>{statusText}</span>
          {item.template && !item.excluded && <span className={item.expandedText === null ? 'is-danger' : 'is-template'}>{item.expandedText === null ? '模板异常' : '模板'}</span>}
          {module && item.defaultTemplate === true && !item.template && <span className="is-accent">普通文本 · 不展开变量</span>}
        </div>
        {item.mode.kind === 'history' && <p className={`context-position-line ${item.position ? '' : 'is-invalid'}`} title={positionDetail(item)}>{positionSummary(item, session)}</p>}
        {item.mode.kind === 'message' && <p className="context-position-line">普通消息 · {item.mode.role}</p>}
        <p className="context-excerpt">{item.text || '（空内容）'}</p>
        {item.template && <details className="context-template-source"><summary>{item.expandedText === null ? '模板未展开 · 查看原文' : '模板已展开 · 查看原文'}</summary><pre>{item.templateText}</pre></details>}
        <div className="context-card-actions">
          <button type="button" className="text-button" disabled={disabled || locked(item)} onClick={() => edit(item)}>{item.memoryScope ? '调整注入位置' : module ? '编辑贡献' : entry.source.kind === 'custom' ? '编辑自定义条目' : '编辑消息'}</button>
          {source && module && <button type="button" className="text-button" disabled={disabled} onClick={() => openSettings(source)}>编辑{sourceLabel(module.source.instanceId)}模块</button>}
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
        </div>
        </details>
      </div>
    })

  const contentSection = (title: string, members: ContextItem[], label: string, mode: ModuleMode) => <section className="context-subsection">
    <div className="context-subsection-head"><h4>{title}</h4>
      <button type="button" className="text-button context-add" disabled={disabled} onClick={() => create(mode)}><Plus size={13} aria-hidden="true" />{label}</button>
    </div>
    {members.length ? entries(members) : <p className="context-empty-hint">暂无条目</p>}
  </section>

  const groupedIssues = (members: ContextItem[]) => members.filter(item => item.issue).map(item =>
    <p key={item.entryId} className="context-issue context-group-issue">{item.label}：{item.issue}</p>)

  return <><aside key={`${session.id}:${entity.id}`} className="context-panel" aria-label="会话上下文" onKeyDown={(event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
      event.preventDefault(); close()
    }
  }}>
    <header className="context-panel-header">
      <div className="context-panel-top">
        <h2 className="flex items-center gap-1.5 font-semibold" title={session.scene ? `正在查看${entity.name}的上下文，不影响实体默认配置。` : `注入设置仅影响「${session.title}」，不修改实体默认配置。`}><Layers3 size={16} aria-hidden="true" />会话上下文</h2>
        <span className="context-saved-usage" title="已保存输入估算（Token）">
          <strong>{estimatedInputTokens === null ? (state.contextUsage.pendingId ? '估算中' : '估算不可用') : <>≈ {estimatedInputTokens.toLocaleString('zh-CN')}{contextWindow === null ? '' : ` / ${contextWindow.toLocaleString('zh-CN')}`}<span className="sr-only"> Token</span></>}</strong>
        </span>
        <button type="button" className="icon-button" aria-label="关闭上下文" onClick={close}><X size={16} aria-hidden="true" /></button>
      </div>
      {scene && <div className="hint context-scene-scope flex flex-wrap items-center gap-2">
        <span className="truncate">正在查看{entity.name}的上下文</span>
        <button type="button" className="text-button" onClick={() => openSettings({ kind: 'scene-settings', scene, focus: 'background' })}>公共背景</button>
        <button type="button" className="text-button" onClick={() => openSettings({ kind: 'session-settings', page: 'basic', focus: 'situation' })}>本场情况</button>
      </div>}
      <div className="context-shortcuts">
        <button type="button" className="context-tools-bar" aria-haspopup="dialog" onClick={openPreview}>
          <Eye size={14} aria-hidden="true" /><span>上下文预览</span>
          {hasDraft && <small>含草稿</small>}
        </button>
        {showTools && <button type="button" className={`context-tools-bar ${awaitingTools ? 'is-awaiting' : ''}`} aria-label="工具与授权" aria-description={awaitingTools ? '有工具等待授权' : `${enabledToolCount} 个可用`} aria-haspopup="dialog" onClick={openTools}>
          <Wrench size={14} aria-hidden="true" /><span>工具与授权</span>
          <small>{awaitingTools ? '待授权' : `${enabledToolCount}`}</small>
        </button>}
      </div>
    </header>
    <div className="context-panel-body">
      <section className="context-section" aria-label="内容与覆盖">
        <h3>内容与覆盖</h3>
        {!state.preview.ok && <p role="alert" className="error-box mt-2">{state.preview.error}</p>}
        {!!session.context.compression?.archives.length && <button className="text-button" type="button" onClick={openPreview}>历史压缩 · {resolved.activeArchives?.length ?? 0} / {session.context.compression.archives.length} 段生效，打开预览管理</button>}
        {contentSection('系统区', system, '添加会话指令', { kind: 'system' })}
        {contentSection('会话资料与历史注释', historyItems, '添加会话资料', { kind: 'history', position: 'start', role: 'user' })}
        {books.map(({ book, entries: members }) => <PanelGroup key={book.id} title={book.name}
          count={`命中 ${members.filter(item => !item.excluded && item.reference?.activation !== 'constant').length} · 常驻 ${members.filter(item => !item.excluded && item.reference?.activation === 'constant').length}`}
          issues={groupedIssues(members)}>{entries(members)}</PanelGroup>)}
        {ordinaryItems.length > 0 && <PanelGroup title="普通消息" count={messageCount} issues={groupedIssues(ordinaryItems)}>
          {entries(ordinaryItems)}<p className="hint">普通消息顺序在聊天区调整。</p>
        </PanelGroup>}
      </section>
      <PanelGroup title="模块参与" count={`已纳入 ${includedCount}/${entity.instances.length} 个模块`} issues={entity.instances.map(instance => {
        const issue = state.moduleIssues[instance.instanceId]
        const source = sources.get(instance.instanceId)
        return issue && <p key={instance.instanceId} className="context-issue">{instance.name}：{issue} {source && <button type="button" className="text-button" onClick={() => openSettings(source)}>修复模块配置</button>}</p>
      })}>
        {entity.instances.length === 0 && <p className="context-empty-hint">{scene ? '尚未装配模块。可在场景设置中添加公共模块或调整成员装配。' : '实体尚未装配模块，可在实体设置中添加。'}</p>}
        {entity.instances.map((instance) => {
          const included = session.context.includedInstances.includes(instance.instanceId)
          const descriptor = state.modules.find((module) => module.moduleId === instance.moduleId)
          const panel = state.statusPanels?.find(p => p.instanceId === instance.instanceId)
          const issue = state.moduleIssues[instance.instanceId]
          const source = sources.get(instance.instanceId)
          const owner = sourceLabel(instance.instanceId)
          const shared = source?.kind === 'scene-settings' && !source.memberId
          const environment = shared && descriptor?.scenePolicy === 'separate'
          const usesBooks = descriptor?.resourceBinding?.kind === 'world-books' && !issue
          const processor = descriptor?.fields.find(f => f.kind === 'processor')
          const flow = included && processor && processingFlowSchema.safeParse(instance.config[processor.key]).data
          const steps = flow ? flowNodes(flow) : []
          const enabledCount = steps.filter(n => stepEnabled(session.context.processingStates, instance.instanceId, n)).length
          return <div className={`context-instance-row ${included ? '' : 'is-unincluded'}`} key={instance.instanceId} data-testid="session-instance">
            <div className="context-instance-meta">
              <button className="text-button block max-w-full truncate font-medium" disabled={!source || disabled} title={`编辑${owner}模块：${instance.name}`} onClick={() => source && openSettings(source)}>{instance.name}</button>
              <span className="hint block truncate">{shared && '场景 · '}{flow && instance.name === descriptor?.name ? `应答前 ${flow.before.length} 步 · 应答后 ${flow.after.length} 步` : descriptor?.name ?? instance.moduleId}</span>
            </div>
            {environment ? <span className="hint">场景{instance.enabled ? '已启用' : '已停用'}</span> : usesBooks ? <span className="hint">{!instance.enabled ? `${owner}已停用` : included ? '在会话设置中选书' : '保存选书后纳入'}</span> :
              <ModuleParticipation session={session} instance={instance} source={source} disabled={disabled} send={send} issue={issue} include={include} />}
            {!!steps.length && <details className="col-span-full min-w-0 inspector-disclosure"><summary>流程步骤 · {(session.context.instanceStates[instance.instanceId] ?? instance.enabled) ? `${enabledCount}/${steps.length} 已启用` : '流程已停用'}</summary>
              {steps.map(node => {
                const state = session.context.processingStates?.[instance.instanceId]?.[node.id]
                return <label key={node.id} className="tool-module-state"><span>{node.name}</span>
                  <select aria-label={`${node.name}的步骤状态`} disabled={disabled} value={state === undefined ? 'default' : state === null ? 'missing' : state ? 'enabled' : 'disabled'} onChange={event => {
                    const value = event.target.value
                    if (value === 'default' || value === 'enabled' || value === 'disabled') send({ type: 'module.state', sessionId: session.id, version: session.version, instanceId: instance.instanceId, stepId: node.id, state: value })
                  }}>
                    {state === null && <option value="missing" disabled>原会话未纳入</option>}
                    <option value="default">跟随默认（{node.enabled ? '启用' : '停用'}）</option><option value="enabled">本会话启用</option><option value="disabled">本会话停用</option>
                  </select></label>
              })}
            </details>}
            {panel && !panel.current && <InitialStatus key={`${session.id}:${panel.groupId}`} panel={panel} session={session} send={send} locked={disabled || !!active} />}
          </div>
        })}
      </PanelGroup>

      {tables.length > 0 && <PanelGroup title="数据表" count={`${tables.length} 张`}>{tables.map(table => <div key={table.instanceId} className="context-card">
        <strong>{table.name}</strong><p className="hint">{tableScopes[table.config.scope]} · {table.config.fields.length} 个字段</p>
        <div className="context-card-actions"><button type="button" className="text-button" onClick={() => setTableId(table.instanceId)}>管理记录</button></div>
      </div>)}</PanelGroup>}
      {state.memoryBooks.length > 0 && <PanelGroup title="记忆本" count={`${state.memoryBooks.length} 本`}>{state.memoryBooks.map((book) => <div key={book.instanceId} className="context-card">
        <strong>{book.name}</strong><p className="hint">{memoryScopeLabel(book.scope)} · {book.entries.length} 条{book.lockedBy && ' · 运行中，仅可查看'}</p>
        <div className="context-card-actions"><button className="text-button" onClick={() => setBookId(book.instanceId)}>查看与编辑条目</button>
          {entity.instances.find((instance) => instance.instanceId === book.instanceId)?.config.write === true && <label className="check-label context-memory-readonly"><input className="settings-switch" type="checkbox" role="switch" disabled={disabled || !!active} checked={session.context.readOnlyMemory?.includes(book.instanceId) ?? false} onChange={(event) => send({ type: 'memory.read-only', sessionId: session.id, version: session.version, instanceId: book.instanceId, readOnly: event.target.checked })} />本会话模型只读</label>}</div>
      </div>)}</PanelGroup>}

      {resolved.bindings.length > 0 && <PanelGroup title="名称绑定" count={`${resolved.bindings.length} 个`}>
        <p className="hint mb-2.5">来自已纳入实例。停用实例会停用名称，改名不改写历史或开场白。</p>
        {resolved.bindings.map((binding) => <article className={`context-card ${binding.overridden ? 'is-overridden' : ''} ${binding.active ? '' : 'is-excluded'}`} data-testid="variable-binding" key={`${binding.instanceId}:${binding.name}`}>
          <div className="context-card-heading">
            <strong className="context-card-title"><code className="context-var-code">{`{{${binding.name}}}`}</code> = {binding.value || '（空名称）'}</strong>
          </div>
          <div className="context-badges">
            <span className={`ui-pill ${binding.overridden ? 'is-accent' : ''}`}>{binding.overridden ? '本会话覆盖' : `跟随${sourceLabel(binding.instanceId)}`}</span>
            <span className={`ui-pill ${binding.active ? '' : 'is-muted'}`}>{binding.active ? '参与模板' : '实例停用，不参与模板'}</span>
          </div>
          <p className="hint mt-1.5">{binding.label}</p>
          <div className="context-card-actions">
            <button type="button" className="text-button" disabled={disabled} onClick={() => editVariable(binding)}>{`覆盖 {{${binding.name}}} 名称`}</button>
            {binding.overridden && <button type="button" className="text-button" disabled={disabled} onClick={() => send({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: binding.instanceId, name: binding.name, value: null })}>{`恢复 {{${binding.name}}} 名称默认`}</button>}
          </div>
        </article>)}
      </PanelGroup>}
    </div>
  </aside>
  {openTable && <TableRecords key={`${session.id}:${session.entityId}:${openTable.instanceId}`} {...openTable} session={session} save={save} active={!!active} close={() => setTableId(undefined)} />}
  {openBook && <MemoryEditor key={`${session.id}:${openBook.instanceId}`} session={session} book={openBook} owner={state.sessions.find((item) => item.id === openBook.lockedBy)?.title} save={save} close={() => setBookId(null)} />}
  {confirmDialog}</>
}
