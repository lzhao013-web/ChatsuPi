import { useState } from 'react'
import { ArrowDown, ArrowUp, Layers3, Wrench, X } from 'lucide-react'
import type { ChatCommand, ChatState, ContextItem, ModuleEntry, ModuleInstance, ModuleMode, VariableBinding } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { positionDescription } from './InjectionEditor'

export function ContextPanel({ state, send, edit, create, include, editVariable, openTools, close, disabled }: {
  state: ChatState; send: (command: ChatCommand) => void; edit: (item: ContextItem) => void
  create: (mode: ModuleMode) => void; include: (instance: ModuleInstance) => void; editVariable: (binding: VariableBinding) => void; openTools: () => void; close: () => void; disabled: boolean
}) {
  const [operation, setOperation] = useState<'generate' | 'retry' | 'regenerate'>('generate')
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
  const resolved = state.preview?.ok ? state.preview.value : state.preview
  const items = resolved?.items ?? []
  const system = items.filter((item) => item.mode.kind === 'system')
  const dialogue = (resolved?.order ?? []).map((id) => items.find((item) => item.entryId === id)!).filter((item) => item.mode.kind !== 'system')
  const section = (name: string, members: ContextItem[]) => <section className="mt-5">
    <h3 className="mb-2 text-sm font-semibold">{name}</h3>
    {members.length === 0 && <p className="hint">暂无条目</p>}
    {members.map((item) => {
      const entry = session.context.entries.find((entry) => entry.id === item.entryId)!
      const module = entry.source.kind === 'module' ? entry as ModuleEntry : null
      const overridden = module !== null && module.override !== null
      const peers = item.mode.kind === 'system' ? system : item.position ? items.filter((other) => other.mode.kind === 'history' && other.position?.boundary === item.position!.boundary) : []
      const index = peers.findIndex((peer) => peer.entryId === item.entryId)
      const messageNumber = item.source.kind === 'message' ? session.messages.findIndex((message) => item.source.kind === 'message' && message.id === item.source.messageId) + 1 : null
      const targetCommand = { sessionId: session.id, version: session.version, entryId: entry.id }
      return <article key={item.entryId} data-testid="context-entry" data-entry-id={entry.id} className={`context-card ${item.excluded ? 'is-excluded' : ''} ${overridden ? 'is-overridden' : ''}`}>
        <div className="context-card-heading"><strong className="break-words text-sm">{messageNumber && `聊天 #${messageNumber} · `}{item.label}</strong>
          <span className="context-origin">{module ? overridden ? '正文 · 本会话覆盖' : '正文 · 跟随实体' : entry.source.kind === 'custom' ? '本会话自定义' : '引用会话消息'}</span>
        </div>
        {module && <p className="hint mt-1">来自实体「{entity.name}」</p>}
        <p className="hint mt-1">{item.excluded === 'instance-disabled' ? '实例已停用' : item.excluded === 'entry-disabled' ? '条目已排除' : item.excluded === 'empty' ? '空内容，不发送' : '参与上下文'}</p>
        {item.mode.kind === 'history' && <p className="hint mt-1">{positionDescription(item)}</p>}
        {item.mode.kind === 'message' && <p className="hint">普通消息 · {item.mode.role}</p>}
        {item.issue && <p className="error-box mt-2">{item.issue}</p>}
        <p className="context-excerpt line-clamp-3">{item.text || '（空内容）'}</p>
        {item.template && <details className="my-2 text-xs"><summary>{item.expandedText === null ? '模板未展开 · 查看原文' : '模板已展开 · 查看原文'}</summary><pre>{item.templateText}</pre></details>}
        {item.source.kind !== 'message' && !item.template && <p className="hint mb-2">普通文本 · 不展开变量</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className="text-button" disabled={disabled || locked(item)} onClick={() => edit(item)}>{module ? '编辑贡献' : entry.source.kind === 'custom' ? '编辑自定义条目' : '编辑消息'}</button>
          <button className="text-button" disabled={disabled || locked(item)} onClick={() => send({ type: 'entry.state', ...targetCommand, enabled: !entry.enabled })}>{entry.enabled ? '排除条目' : '参与条目'}</button>
          {module && <>
            {module.override !== null && <button className="text-button" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'content' })}>恢复正文默认</button>}
            {item.defaultMode && JSON.stringify(module.mode) !== JSON.stringify(item.defaultMode) && <button className="text-button" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'placement' })}>恢复注入与位置默认</button>}
            {item.defaultTemplate !== null && module.template !== item.defaultTemplate && <button className="text-button" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'template' })}>恢复模板模式默认</button>}
            {!module.enabled && <button className="text-button" disabled={disabled} onClick={() => send({ type: 'entry.reset', ...targetCommand, field: 'participation' })}>恢复条目参与默认</button>}
          </>}
          {entry.source.kind === 'custom' && <button className="text-button danger-button" disabled={disabled} onClick={() => {
            if (confirm('删除当前会话的这个自定义条目？旧请求快照仍保留。')) send({ type: 'custom.delete', ...targetCommand })
          }}>删除自定义条目</button>}
          {item.mode.kind !== 'message' && <span className="ml-auto flex">
            <button className="icon-button" aria-label={`上移${item.label}`} title="系统区排序或同一解析位置内排序" disabled={disabled || locked(item) || index <= 0 || locked(peers[index - 1])} onClick={() => send({ type: 'entry.move', ...targetCommand, direction: 'up' })}><ArrowUp size={14} /></button>
            <button className="icon-button" aria-label={`下移${item.label}`} title="系统区排序或同一解析位置内排序" disabled={disabled || locked(item) || index < 0 || index === peers.length - 1 || locked(peers[index + 1])} onClick={() => send({ type: 'entry.move', ...targetCommand, direction: 'down' })}><ArrowDown size={14} /></button>
          </span>}
        </div>
      </article>
    })}
  </section>
  return <aside className="context-panel" aria-label="会话上下文">
    <header className="flex items-center justify-between"><h2 className="flex items-center gap-2 font-semibold"><Layers3 size={17} />会话上下文</h2><button className="icon-button" aria-label="关闭上下文" onClick={close}><X size={17} /></button></header>
    <p className="hint mt-2">只影响「{session.title}」，不修改实体默认配置。</p>
    {showTools && <button type="button" className="navigation-action context-tools-link" aria-haspopup="dialog" onClick={openTools}>
      <Wrench size={14} aria-hidden="true" />工具与授权
    </button>}
    <section className="context-section" aria-label="模块参与">
      <h3>模块参与</h3>
      {entity.instances.length === 0 && <p className="hint">实体尚未装配模块，可在实体设置中添加。</p>}
      {entity.instances.map((instance) => {
        const included = session.context.includedInstances.includes(instance.instanceId)
        return <div className="context-instance-row" key={instance.instanceId} data-testid="session-instance">
          <div><strong className="block truncate font-medium" title={instance.name}>{instance.name}</strong><span className="hint">{state.modules.find((module) => module.moduleId === instance.moduleId)?.name ?? instance.moduleId}</span></div>
          {included ? <select aria-label={`${instance.name}的会话参与状态`} disabled={disabled} value={session.context.instanceStates[instance.instanceId] === undefined ? 'default' : session.context.instanceStates[instance.instanceId] ? 'enabled' : 'disabled'}
            onChange={(event) => send({ type: 'module.state', sessionId: session.id, version: session.version, instanceId: instance.instanceId, state: event.target.value as 'default' | 'enabled' | 'disabled' })}>
            <option value="default">跟随实体（{instance.enabled ? '启用' : '停用'}）</option><option value="enabled">本会话启用</option><option value="disabled">本会话停用</option>
          </select> : <Button className="secondary-button" disabled={disabled} onClick={() => include(instance)}>未纳入 · 纳入当前会话</Button>}
        </div>
      })}
    </section>
    <section className="context-section" aria-label="内容与覆盖">
      <h3>内容与覆盖</h3>
      <div className="flex flex-wrap gap-2"><Button className="secondary-button" disabled={disabled} onClick={() => create({ kind: 'system' })}>添加会话指令</Button><Button className="secondary-button" disabled={disabled} onClick={() => create({ kind: 'history', position: 'start', role: 'user' })}>添加会话资料</Button></div>
      {state.preview && !state.preview.ok && <p role="alert" className="error-box mt-3">{state.preview.error}</p>}
      {section('系统区 · 各来源按序归并', system)}
      {section('会话资料与历史注释', dialogue.filter((item) => item.source.kind !== 'message'))}
      <details className="mt-4"><summary>查看模型输入中的普通消息</summary>{section('对话区 · 普通消息', dialogue.filter((item) => item.source.kind === 'message'))}</details>
    </section>
    {(resolved?.bindings.length ?? 0) > 0 && <section className="context-section" aria-label="名称绑定"><h3>名称绑定</h3>
      <p className="hint my-2">来自已纳入的实例。停用实例会停用名称，排除该实例的正文不会停用名称。改名不改写历史或开场白。</p>
      {resolved!.bindings.map((binding) => <article className="context-card" data-testid="variable-binding" key={`${binding.instanceId}:${binding.name}`}>
        <strong>{`{{${binding.name}}}`} = {binding.value || '（空名称）'}</strong><p className="hint">{binding.label} · {binding.overridden ? '本会话覆盖' : '跟随实体'} · {binding.active ? '参与模板' : '实例停用，不参与模板'}</p>
        <button className="text-button" disabled={disabled} onClick={() => editVariable(binding)}>{`覆盖 {{${binding.name}}} 名称`}</button>
        {binding.overridden && <button className="text-button ml-2" disabled={disabled} onClick={() => send({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: binding.instanceId, name: binding.name, value: null })}>{`恢复 {{${binding.name}}} 名称默认`}</button>}
      </article>)}
    </section>}
    <p className="hint mt-5">以上按当前已保存历史排列。系统区和同一解析位置可跨来源调序，不同位置请编辑位置规则。普通消息顺序在聊天区调整。替换操作的深度位置见下方预览。</p>
    <details className="mt-5 text-sm"><summary>按操作预览有效输入（逻辑编译）</summary>
      <label className="mt-3">预览操作<select value={operation} onChange={(event) => setOperation(event.target.value as typeof operation)}>
        <option value="generate">生成回复 · 追加</option><option value="retry">重试最近运行</option><option value="regenerate">重新生成末尾回复</option>
      </select></label>
      <p className="hint my-2">不含未发送输入。系统区汇总一次，历史内资料按普通消息表达。供应商实际字段请查看历史请求。</p>
      {target && <p className="hint">替换目标：{target}，本次临时排除其正文，不改变参与开关。</p>}
      {!selectedPreview && <p className="hint">当前没有可用的操作目标。</p>}
      {selectedPreview && !selectedPreview.ok && <p role="alert" className="error-box">{selectedPreview.error}</p>}
      {selectedPreview?.ok && <>
        {selectedPreview.value.items.filter((item) => item.mode.kind === 'history').map((item) => <p className="hint my-2" key={item.entryId}>{item.label} · {positionDescription(item)}{item.excluded && ' · 本次不发送'}</p>)}
        <div data-testid="operation-preview">{selectedPreview.value.messages.map((message, index) => <div className="context-card" key={index}><strong>{message.role}</strong><pre>{message.content}</pre></div>)}</div>
      </>}
    </details>
  </aside>
}
