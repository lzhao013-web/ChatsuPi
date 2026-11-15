import { useState } from 'react'
import type { ChatCommand, ChatState, SearchProvider, ToolCallRecord } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

const statuses = { awaiting: '等待授权', executing: '执行中', succeeded: '成功', failed: '失败', denied: '已拒绝', cancelled: '已取消', unknown: '结果未知，需核实' }
function ToolCard({ call, state, send, busy }: { call: ToolCallRecord; state: ChatState; send: (command: ChatCommand) => void; busy: boolean }) {
  const [remember, setRemember] = useState(false)
  const active = state.active.some((run) => run.runId === call.runId)
  return <article className="editor-card my-2" data-testid="tool-call">
    <strong>{call.tool?.label ?? call.name} · {statuses[call.status]}</strong>
    <details className="my-2 text-sm"><summary>查看参数与结果</summary><pre>{JSON.stringify(call.args, null, 2)}</pre><pre>{call.result || '尚无结果'}</pre></details>
    {call.status === 'awaiting' && active && call.scope && <div>
      <p className="warning-box break-words">{call.scope}</p><p className="hint">只批准此工具请求。停止不能撤销已发生的读取、传输或费用。</p>
      <label className="check-label my-2"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />记住本会话相同工具、配置与范围的授权</label>
      <div className="flex gap-2"><Button disabled={busy} onClick={() => send({ type: 'tool.approve', sessionId: state.session!.id, runId: call.runId, callId: call.callId, allow: true, remember })}>允许这次调用</Button>
        <Button className="secondary-button" disabled={busy} onClick={() => send({ type: 'tool.approve', sessionId: state.session!.id, runId: call.runId, callId: call.callId, allow: false, remember: false })}>拒绝调用</Button></div>
    </div>}
  </article>
}
export function ToolActivity({ state, send, busy }: { state: ChatState; send: (command: ChatCommand) => void; busy: boolean }) {
  const active = state.active.find((run) => run.sessionId === state.session?.id)
  const calls = state.toolCalls.filter((call) => call.runId === active?.runId)
  return calls.length ? <section aria-label="当前工具执行">{calls.map((call) => <ToolCard key={`${call.runId}:${call.callId}`} {...{ call, state, send, busy }} />)}</section> : null
}
export function ToolsEditor({ state, send, busy, close }: { state: ChatState; send: (command: ChatCommand) => void; busy: boolean; close: () => void }) {
  const session = state.session!
  const entity = state.entities.find((item) => item.id === session.entityId)!
  const active = state.active.some((run) => run.sessionId === session.id)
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
    <details className="my-4"><summary>工具历史的上下文参与与位置</summary><p className="hint">仅完整调用组可参与。原始记录只读，停用或移除模块不删除历史。</p>
      {state.toolGroups.map((group) => <div className="editor-card my-2" key={group.id}>
        <label className="check-label"><input type="checkbox" checked={group.enabled} disabled={busy || active} onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: event.target.checked, beforeMessageId: group.beforeMessageId })} />参与上下文 · {group.id.slice(0, 8)}</label>
        <label>放置位置<select value={group.beforeMessageId ?? ''} disabled={busy || active} onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: group.enabled, beforeMessageId: event.target.value || null })}>
          <option value="">对话结尾</option>{group.beforeMessageId && !session.messages.some((message) => message.id === group.beforeMessageId) && <option value={group.beforeMessageId}>原消息已删除，请修正</option>}
          {session.messages.filter((message) => session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id && entry.mode.kind === 'message')).map((message, i) => <option key={message.id} value={message.id}>消息 {i + 1} 之前：{message.text.slice(0, 30)}</option>)}
        </select></label><details><summary>原生调用与结果</summary><pre>{JSON.stringify(group.messages, null, 2)}</pre></details>
      </div>)}
    </details>
    <details className="mt-4"><summary>全部执行记录 · {state.toolCalls.length} 次调用</summary>{state.toolCalls.map((call) => <ToolCard key={`${call.runId}:${call.callId}`} {...{ call, state, send, busy }} />)}</details>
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
