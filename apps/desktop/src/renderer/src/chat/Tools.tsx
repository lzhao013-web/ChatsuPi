import { useState } from 'react'
import { AlertTriangle, ExternalLink, ShieldAlert, ShieldCheck, ShieldOff, Trash2, Wrench } from 'lucide-react'
import { toolGroupIndex, type ChatCommand, type SessionChatState, type ToolGroupIndex } from '@chatsupi/core/chat-contracts'
import { ModuleParticipation } from './ModuleParticipation'
import { moduleSources, moduleOwner, type SettingsTarget } from './settings-targets'
import { ToolMessages } from './ToolDetails'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { AttemptTrace, ToolCard, executionOwner } from './ExecutionTrace'
import type { SettingsPage } from './GlobalSettings'
import './inspector-dialogs.css'

type ToolsTab = 'tools' | 'history' | 'executions'

function summarizeToolGroup(group: ToolGroupIndex, labels: Map<string, string>): string {
  const counts = new Map<string, number>()
  for (const name of group.names) {
    const label = labels.get(name) ?? name
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  if (!counts.size) return `工具调用记录 · ${group.id.slice(0, 8)}`
  return [...counts.entries()].map(([label, count]) => count > 1 ? `${label} ×${count}` : label).join(' · ')
}

export function ToolsEditor({ state, send, busy, close, openSettings, openSessionSettings, openGlobalSettings }: {
  state: SessionChatState; send: (command: ChatCommand) => void; busy: boolean; close: () => void
  openSettings: (target: SettingsTarget) => void; openSessionSettings: () => void; openGlobalSettings: (page: SettingsPage) => void
}) {
  const { session, currentEntity: entity } = state
  const scene = state.scenes.find(scene => scene.id === session.scene?.id)
  const sources = moduleSources(state, scene)
  const active = state.active.some((run) => run.sessionId === session.id)
  const { ask, confirmDialog } = useConfirm()
  const ordinary = session.messages.filter((message) => session.context.entries.some((entry) => entry.source.kind === 'message' && entry.source.messageId === message.id && entry.mode.kind === 'message'))
  const invalidPosition = (beforeMessageId: string | null) => beforeMessageId !== null && !ordinary.some((message) => message.id === beforeMessageId)
  const historyExcluded = session.settings.toolHistoryMode === 'none'
  const history = state.toolGroups.filter(group => !group.otherVersion)
  const hasBlockingInvalidHistory = !historyExcluded && history.some((group) => group.enabled && invalidPosition(group.beforeMessageId))
  const [tab, setTab] = useState<ToolsTab>(() => hasBlockingInvalidHistory ? 'history' : 'tools')

  const labels = new Map(state.tools.map(tool => [tool.name, tool.label]))
  for (const call of state.toolCalls) if (call.tool?.label) labels.set(call.name, call.tool.label)
  const pendingApprovals = state.toolCalls.filter((call) => !!call.approval && state.active.some((run) => run.runId === call.runId))
  const toolInstances = entity.instances.filter((instance) => state.modules.find((module) => module.moduleId === instance.moduleId)?.hasTools)
  const effectiveTools = state.tools.filter((tool) => tool.enabled && !tool.issue)
  const executionRuns = [...state.executions.filter((run) => state.toolCalls.some((call) => call.runId === run.id))].reverse()
  const hasCallIssue = state.toolCalls.some((call) => call.status === 'unknown' || call.status === 'failed')
  const hasSessionGrants = state.toolGrants.some(grant => grant.duration === 'session')
  const describeGrant = (grant: SessionChatState['toolGrants'][number]) => {
    const owner = state.entities.find(member => member.id === grant.actorId)
    const profile = scene?.options?.members?.[grant.actorId]
    const shared = scene?.options?.instances?.find(item => item.instanceId === grant.instanceId)
    const instance = shared ?? (profile?.instances ?? owner?.instances)?.find(item => item.instanceId === grant.instanceId)
    const tool = state.tools.find(t => t.key === grant.toolKey || t.operationKeys?.includes(grant.toolKey))
    const status = grant.duration === 'run' ? '本轮' : grant.connectionKey !== state.toolConnectionKey ? '其他连接'
      : grant.actorId !== entity.id ? '其他成员' : !tool ? '配置已变更或停用' : tool.issue || !tool.enabled ? '当前不可用' : '按范围生效'
    const actor = profile?.name || owner?.name || session.scene?.names[grant.actorId]
    const instanceName = !instance ? '已移除的模块实例' : !scene ? instance.name
      : [actor, shared ? '场景公共' : profile?.instances ? '成员独立' : '原实体', instance.name].filter(Boolean).join(' · ')
    return { status, instanceName }
  }

  const removeGroup = async (groupId: string) => {
    if (!await ask({
      title: '删除工具历史？',
      description: '确定删除这条工具历史吗？',
      impact: '它将不再参与未来请求，原始执行记录和过去的请求快照仍保留，不会撤销工具已发生的操作。',
      warning: '此操作无法撤销。',
      confirmLabel: '删除工具历史',
      destructiveIcon: true,
    })) return
    send({ type: 'tool.group.delete', sessionId: session.id, version: session.version, groupId })
  }

  return <><Dialog title="会话工具与记录" className="inspector-dialog tools-dialog" closeLabel="关闭会话工具与记录" onClose={close}
    footer={<div className="inspector-dialog-footer">
      <span className="hint">{effectiveTools.length} 个有效工具 · {state.toolGrants.length} 项授权与拒绝规则</span>
      <Button type="button" variant="secondary" onClick={close}>关闭</Button>
    </div>}>
    <div className="ui-segments inspector-tabs" role="tablist" aria-label="工具与记录视图">
      <button type="button" role="tab" aria-selected={tab === 'tools'} onClick={() => setTab('tools')}>
        <span>工具与授权</span>
        {pendingApprovals.length > 0
          ? <span className="ui-pill is-warning">待授权 {pendingApprovals.length}</span>
          : state.toolGrants.length > 0 && <span className="inspector-tab-count">{state.toolGrants.length}</span>}
      </button>
      <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
        <span>工具历史的上下文参与与位置</span>
        {hasBlockingInvalidHistory
          ? <span className="ui-pill is-danger">位置失效</span>
          : <span className="inspector-tab-count">{history.length}</span>}
      </button>
      <button type="button" role="tab" aria-selected={tab === 'executions'} onClick={() => setTab('executions')}>
        <span>{`全部执行记录 · ${state.toolCalls.length} 次调用`}</span>
        {hasCallIssue && <span className="ui-pill is-danger">需关注</span>}
      </button>
    </div>

    {tab === 'tools' && <div className="inspector-stack" role="tabpanel" aria-label="工具与授权">
      {state.global.autoApproveAllTools && <p className="warning-box">全局已开启「自动通过所有工具授权」。撤销下方规则不会关闭自动批准。<Button type="button" variant="quiet" onClick={() => openGlobalSettings('experimental')}>管理实验性设置</Button></p>}
      <p className="hint">{scene ? '公共模块在场景设置中添加。成员模块可独立装配或跟随原实体。' : '模块在对应实体的“⋯ → 实体设置”中添加。'}这里的启停只影响本会话后续运行。本轮规则在回复结束时清除。</p>

      {pendingApprovals.length > 0 && <section className="inspector-alert-section" aria-label="等待授权的工具请求">
        <div className="inspector-section-head">
          <h3 className="flex items-center gap-1.5"><ShieldAlert size={15} aria-hidden="true" />等待授权的工具请求</h3>
          <span className="ui-pill is-warning">{pendingApprovals.length} 项待确认</span>
        </div>
        <div className="inspector-stack">
          {pendingApprovals.map((call) => <ToolCard key={`${call.runId}:${call.callId}`} {...{ call, state, send, busy }} />)}
        </div>
      </section>}

      <section className="inspector-section" aria-label="授权与拒绝规则">
        <div className="inspector-section-head">
          <div className="flex items-center gap-2">
            <h3 className="flex items-center gap-1.5"><ShieldCheck size={15} aria-hidden="true" />授权与拒绝规则</h3>
            <span className="ui-pill">{state.toolGrants.length} 项</span>
          </div>
          <Button type="button" variant="danger-soft" size="sm" disabled={busy || (!active && !hasSessionGrants)} onClick={() => send({ type: 'tool.revoke', sessionId: session.id })}>
            <ShieldOff size={13} aria-hidden="true" />撤销会话全部授权并停止
          </Button>
        </div>
        <p className="tool-approval-notice">单项撤销只影响后续调用。全部撤销会停止当前运行，但保留跨会话授权。撤销不会排除已参与上下文的工具历史。</p>
        {state.toolGrants.length === 0 ? <p className="inspector-empty">没有授权或拒绝规则。</p>
          : <ul className="tool-grant-list">
            {state.toolGrants.map((grant) => {
              const info = describeGrant(grant)
              return <li key={grant.id} className="tool-grant-row" data-testid="tool-grant">
                <div className="tool-grant-info">
                  <div className="tool-grant-title">
                    <strong>{grant.toolLabel}</strong>
                    <span className={`ui-pill ${grant.effect === 'deny' ? 'is-danger' : 'is-accent'}`}>{grant.duration === 'entity' ? '跨会话' : grant.duration === 'session' ? '本会话' : '本轮'}{grant.effect === 'deny' ? '拒绝' : '允许'}</span>
                    <span className={`ui-pill ${info.status === '按范围生效' ? '' : 'is-muted'}`}>{info.instanceName}</span>
                  </div>
                  <p className="tool-grant-scope" title={grant.scope}>范围：{grant.scope}</p>
                  <span className="tool-approval-notice">{info.status} · {grant.connection} · {new Date(grant.createdAt).toLocaleString()}</span>
                </div>
                <Button type="button" variant="danger-quiet" size="sm" className="tool-grant-revoke" disabled={busy}
                  aria-label={`撤销${grant.effect === 'deny' ? '拒绝规则' : '授权'}：${grant.toolLabel}（${grant.scope}）`}
                  onClick={() => send({ type: 'tool.revoke', sessionId: session.id, grantId: grant.id })}>撤销此项</Button>
              </li>
            })}
          </ul>}
      </section>

      <section className="inspector-section" aria-label="工具模块与能力">
        <div className="inspector-section-head">
          <h3 className="flex items-center gap-1.5"><Wrench size={15} aria-hidden="true" />工具模块与能力</h3>
        </div>
        <p className="tools-effective-summary">有效工具：{effectiveTools.map((tool) => tool.label).join('、') || '无'}</p>
        {toolInstances.length === 0 && <p className="inspector-empty">{scene ? '当前成员没有可用的工具模块，请检查场景和成员装配。' : '当前实体尚未装配工具模块，可在「实体设置」中添加。'}</p>}
        {state.tools.filter((tool) => tool.shared).map((tool) => <div key={tool.key} className={`tool-toggle-row ${tool.enabled ? '' : 'is-disabled'}`}>
          <label className="check-label tool-toggle-check">
            <input type="checkbox" className="settings-switch" disabled={busy} checked={tool.enabled} onChange={(event) => send({ type: 'tool.state', sessionId: session.id, version: session.version, key: tool.key, enabled: event.target.checked })} />
            <strong>启用统一{tool.label}工具</strong>
          </label>
          <span className={`ui-pill ${tool.enabled ? 'is-success' : 'is-muted'}`}>{tool.enabled ? '已启用' : '已停用'}</span>
        </div>)}
        {toolInstances.map((instance) => {
          const descriptor = state.modules.find((module) => module.moduleId === instance.moduleId)
          const included = session.context.includedInstances.includes(instance.instanceId)
          const instanceTools = state.tools.filter((tool) => tool.instanceId === instance.instanceId)
          const source = sources.get(instance.instanceId)
          const uniqueIssues = [...new Set([state.moduleIssues[instance.instanceId], ...instanceTools.map(tool => tool.issue)].filter(Boolean))]
          return <section key={instance.instanceId} className={`tool-module-card ${included ? '' : 'is-unincluded'}`}>
            <div className="tool-module-header">
              <div className="tool-module-title">
                <strong>{instance.name}</strong>
                <span className="ui-pill">{descriptor?.name ?? instance.moduleId}</span>
                {!included && <span className="ui-pill is-muted">未纳入</span>}
              </div>
              <ModuleParticipation session={session} instance={instance} source={sources.get(instance.instanceId)} send={send}
                disabled={busy} issue={state.moduleIssues[instance.instanceId]} />
            </div>

            {included && uniqueIssues.length > 0 && <div className="tool-issue-banner" role="status">
              <div className="tool-issue-copy">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{uniqueIssues.join('；')}</span>
              </div>
              {source && (state.moduleIssues[instance.instanceId] || instanceTools.some(t => t.issue && !t.issueAction)) && <Button type="button" variant="secondary" size="sm" onClick={() => openSettings(source)}>配置{moduleOwner(source)}模块</Button>}
              {descriptor?.globalSettings && instanceTools.some((tool) => tool.issueAction === 'module-settings') && <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => openGlobalSettings(`module:${descriptor.moduleId}`)}>
                  前往{descriptor.globalSettings.label}设置<ExternalLink size={12} aria-hidden="true" />
                </Button>}
              {instanceTools.some((tool) => tool.issueAction === 'session-settings') && <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={openSessionSettings}>
                  前往会话设置<ExternalLink size={12} aria-hidden="true" />
                </Button>}
            </div>}

            {!included ? <p className="hint">此实例尚未纳入当前会话；纳入后可按需启用工具并单独控制授权。</p>
              : descriptor?.fields.some(f => f.kind === 'data-table') ? <p className="hint">使用统一的数据表工具。请在模块设置中按视图和操作开放模型权限。</p>
              : state.memoryBooks.some((book) => book.instanceId === instance.instanceId) ? <p className="hint">通过统一记忆工具访问。可在上下文侧栏查看条目并限制本会话写入。</p> : instanceTools.length === 0 ? <p className="hint">当前实例未提供可调用工具（本会话或模块默认已停用，或模块内所有工具均关闭）。</p>
                : <div className="tool-toggle-list">
                  {instanceTools.map((tool) => {
                    const Heading = tool.moduleManaged ? 'div' : 'label'
                    return <div key={tool.key} className={`tool-toggle-row ${tool.issue ? 'has-issue' : !tool.enabled ? 'is-disabled' : ''}`}>
                      <Heading className="check-label tool-toggle-check">
                        {!tool.moduleManaged && <input type="checkbox" className="settings-switch" checked={tool.enabled} disabled={busy} onChange={(event) => send({ type: 'tool.state', sessionId: session.id, version: session.version, key: tool.key, enabled: event.target.checked })} />}
                        <span className="tool-toggle-copy">
                          <strong>{tool.label}</strong>
                          {tool.issue && <span className="tool-toggle-issue"> · 未配置：{tool.issue}</span>}
                        </span>
                      </Heading>
                      <span className={`ui-pill ${tool.issue ? 'is-warning' : tool.enabled ? 'is-success' : 'is-muted'}`}>
                        {tool.issue ? '未就绪' : tool.moduleManaged ? '随模块启用' : tool.enabled ? '已启用' : '已停用'}
                      </span>
                      {tool.description && <p className="tool-toggle-desc">{tool.description}</p>}
                    </div>
                  })}
                </div>}
          </section>
        })}
      </section>
    </div>}

    {tab === 'history' && <div className="inspector-stack" role="tabpanel" aria-label="工具历史的上下文参与与位置">
      <p className="hint">工具历史跟随当前采用的回复版本。切换版本后，可调整相应批次的参与状态和位置。删除工具历史不会撤销已执行的操作，原始执行记录和过去的请求快照仍保留。</p>
      {historyExcluded && <div className="flex flex-wrap items-center gap-2">
        <span className="hint">本会话不发送历史工具调用。逐条选择仍会保存。</span>
        <button type="button" className="text-button" onClick={openSessionSettings}>打开会话设置</button>
      </div>}
      {!history.length && <p className="inspector-empty">暂无工具上下文历史。</p>}
      {history.map(toolGroupIndex).map((group) => {
        const invalid = invalidPosition(group.beforeMessageId)
        const included = group.enabled && !historyExcluded
        const owner = state.executions.find((run) => run.id === group.runId)
        return <article className={`inspector-card ${invalid && included ? 'has-issue' : !included ? 'is-excluded' : ''}`} key={group.id} data-testid="tool-history" data-group-id={group.id}>
          <div className="inspector-card-head">
            <label className="check-label">
              <input type="checkbox" checked={group.enabled} disabled={busy || active || (!group.enabled && invalid)}
                onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: event.target.checked, beforeMessageId: group.beforeMessageId })} />
              <span className="font-medium">参与上下文 · {summarizeToolGroup(group, labels)}</span>
            </label>
            <div className="flex items-center gap-2">
              <span className={`ui-pill ${invalid && included ? 'is-danger' : included ? 'is-success' : 'is-muted'}`}>
                {invalid && included ? '位置失效' : included ? '已参与' : '已排除'}
              </span>
              <Button type="button" variant="danger-soft" size="sm" disabled={busy || active} onClick={() => void removeGroup(group.id)}>
                <Trash2 size={13} aria-hidden="true" />删除这条工具历史
              </Button>
            </div>
          </div>
          {owner && <p className="hint mt-1">{executionOwner(owner, state)}</p>}
          {invalid && <p className={included ? 'error-box mt-2' : 'hint mt-2'}>{included ? '此历史阻止发送：' : '此历史已排除：'}原定位消息已删除或移入系统区。可删除此历史，或重新定位后参与上下文。</p>}
          <label className="mt-3">上下文插入位置（不改变调用归属）<select value={group.beforeMessageId ?? ''} disabled={busy || active} onChange={(event) => send({ type: 'tool.group', sessionId: session.id, version: session.version, groupId: group.id, enabled: group.enabled, beforeMessageId: event.target.value || null })}>
            <option value="">对话结尾</option>{invalid && <option value={group.beforeMessageId!}>原位置失效，请修正</option>}
            {ordinary.map((message, i) => <option key={message.id} value={message.id}>消息 {i + 1} 之前：{message.text.slice(0, 30)}</option>)}
          </select></label>
          <ToolMessages sessionId={session.id} group={group} />
        </article>
      })}
    </div>}

    {tab === 'executions' && <div className="inspector-stack" role="tabpanel" aria-label="全部执行记录">
      <p className="hint">按最近到最早展示全部工具执行轨迹。执行记录只读保留，不随编辑消息或删除上下文历史而改写。</p>
      {executionRuns.length === 0 && <p className="inspector-empty">本会话尚无工具执行记录。</p>}
      {executionRuns.map((run) => {
        const adopted = session.messages.some((message) => message.author === 'model' && message.runId === run.id)
        return <section className={`inspector-card ${adopted ? 'is-adopted' : ''}`} key={run.id}>
          <div className="inspector-card-head mb-2">
            <strong>{executionOwner(run, state)}</strong>
          </div>
          <AttemptTrace {...{ run, state, send, busy }} adopted={adopted} />
        </section>
      })}
    </div>}
  </Dialog>{confirmDialog}</>
}
