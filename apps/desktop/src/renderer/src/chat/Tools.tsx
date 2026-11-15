import { useState } from 'react'
import type { ChatCommand, ChatState, SearchProvider } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { AttemptTrace, executionOwner } from './ExecutionTrace'

export function ToolsEditor({ state, send, busy, close }: { state: ChatState; send: (command: ChatCommand) => void; busy: boolean; close: () => void }) {
  const session = state.session!
  const entity = state.entities.find((item) => item.id === session.entityId)!
  const active = state.active.some((run) => run.sessionId === session.id)
  const ordinary = session.messages.filter((message) => session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id && entry.mode.kind === 'message'))
  const invalidPosition = (beforeMessageId: string | null) => beforeMessageId !== null && !ordinary.some((message) => message.id === beforeMessageId)
  return <Dialog title="会话工具与记录" onClose={close}>
    <p className="hint mb-4">模块在“配置模块”中添加。这里的启停只影响本会话后续运行。授权与启用分开，撤销授权会停止当前运行。</p>
    {entity.instances.filter((instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.toolModule).map((instance) => <section key={instance.instanceId} className="editor-card mb-3">
      <strong>{instance.name}</strong>
      {!session.context.includedInstances.includes(instance.instanceId)
        ? <Button disabled={busy} onClick={() => send({ type: 'module.include', sessionId: session.id, version: session.version, instanceId: instance.instanceId })}>纳入当前会话</Button>
        : <label>本会话参与状态<select disabled={busy} value={session.context.instanceStates[instance.instanceId] === undefined ? 'default' : session.context.instanceStates[instance.instanceId] ? 'enabled' : 'disabled'} onChange={(event) => send({ type: 'module.state', sessionId: session.id, version: session.version, instanceId: instance.instanceId, state: event.target.value as 'default' | 'enabled' | 'disabled' })}>
          <option value="default">跟随实体默认（{instance.enabled ? '启用' : '停用'}）</option><option value="enabled">本会话启用</option><option value="disabled">本会话停用</option></select></label>}
    </section>)}
    <p className="hint">有效工具：{state.tools.filter((tool) => tool.enabled && !tool.issue).map((tool) => tool.label).join('、') || '无'}</p>
    {state.tools.map((tool) => <label className="check-label my-2" key={tool.key}><input type="checkbox" checked={tool.enabled} disabled={busy} onChange={(event) => send({ type: 'tool.state', sessionId: session.id, version: session.version, key: tool.key, enabled: event.target.checked })} />{tool.label}{tool.issue && <span className="hint"> · 未配置：{tool.issue}</span>}</label>)}
    <p className="hint my-2">已保存授权 {state.toolGrants.length} 项</p><Button className="secondary-button" disabled={busy} onClick={() => send({ type: 'tool.revoke', sessionId: session.id })}>撤销会话全部授权并停止</Button>
    <details className="my-4" open={state.toolGroups.some((group) => group.enabled && invalidPosition(group.beforeMessageId)) || undefined}><summary>工具历史的上下文参与与位置</summary>
      <p className="hint">每条历史包含一轮完整的调用与结果，不能拆开。删除后不再参与未来请求，原始执行记录和过去的请求快照仍保留，不会撤销已发生的操作。</p>
      {!state.toolGroups.length && <p className="hint my-2">暂无工具上下文历史。</p>}
      {state.toolGroups.map((group) => <div className="editor-card my-2" key={group.id} data-testid="tool-history" data-group-id={group.id}>
        <label className="check-label"><input type="checkbox" checked={group.enabled} disabled={busy || active || (!group.enabled && invalidPosition(group.beforeMessageId))} onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: event.target.checked, beforeMessageId: group.beforeMessageId })} />参与上下文 · {group.id.slice(0, 8)}</label>
        <p className="hint">{executionOwner(state.executions.find((run) => run.id === group.runId)!, state)}</p>
        {invalidPosition(group.beforeMessageId) && <p className={group.enabled ? 'error-box my-2' : 'hint my-2'}>{group.enabled ? '此历史阻止发送：' : '此历史已排除：'}原定位消息已删除或移入系统区。可删除此历史，或重新定位后参与上下文。</p>}
        <label>上下文插入位置（不改变调用归属）<select value={group.beforeMessageId ?? ''} disabled={busy || active} onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: group.enabled, beforeMessageId: event.target.value || null })}>
          <option value="">对话结尾</option>{invalidPosition(group.beforeMessageId) && <option value={group.beforeMessageId!}>原位置失效，请修正</option>}
          {ordinary.map((message, i) => <option key={message.id} value={message.id}>消息 {i + 1} 之前：{message.text.slice(0, 30)}</option>)}
        </select></label><details><summary>原生调用与结果</summary><pre>{JSON.stringify(group.messages, null, 2)}</pre></details>
        <Button className="secondary-button mt-2" disabled={busy || active} onClick={() => {
          if (confirm('删除这条工具历史？它将不再参与未来请求，原始执行记录和过去的请求快照仍保留。此操作不可恢复，也不会撤销工具已发生的操作。')) send({ type: 'tool.group.delete', sessionId: session.id, version: session.version, groupId: group.id })
        }}>删除这条工具历史</Button>
      </div>)}
    </details>
    <details className="mt-4"><summary>全部执行记录 · {state.toolCalls.length} 次调用</summary>{state.executions.filter((run) => state.toolCalls.some((call) => call.runId === run.id)).map((run) => <section className="editor-card my-3" key={run.id}>
      <strong>{executionOwner(run, state)}</strong><AttemptTrace {...{ run, state, send, busy }} adopted={session.messages.some((message) => message.author === 'model' && message.runId === run.id)} />
    </section>)}</details>
  </Dialog>
}
export function SearchSettings({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [provider, setProvider] = useState<SearchProvider>('tavily'), [key, setKey] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async (value: string) => {
    setBusy(true); setError('')
    try { await save({ type: 'search.key', provider, key: value }); setKey('') } catch (error) { setError(error instanceof Error ? error.message : '保存失败') } finally { setBusy(false) }
  }
  return <Dialog title="搜索服务凭据" onClose={close}>
    <p className="hint mb-3">Tavily 和 Exa 官方接口，可能产生费用。此处只管理 Key，具体后端在 Web 模块中选择。不会自动切换服务，不读取其他应用凭据。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy}><label>搜索服务<select value={provider} onChange={(event) => { setProvider(event.target.value as SearchProvider); setKey('') }}><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
      <p className="hint my-2">{state.searchCredentials[provider] ? '已加密保存，不回传明文' : '尚未配置'}</p>
      <label>搜索 API Key<input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} /></label>
      <div className="mt-4 flex gap-2"><Button disabled={!key.trim()} onClick={() => void submit(key)}>保存搜索 Key</Button><Button className="secondary-button" onClick={() => { if (confirm('删除此搜索服务的 Key？')) void submit('') }}>删除已保存 Key</Button></div>
    </fieldset>
  </Dialog>
}
