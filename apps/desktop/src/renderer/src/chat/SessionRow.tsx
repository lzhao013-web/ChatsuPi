import { useState } from 'react'
import { Copy, MessageSquare, Pencil, Settings2, Sparkles, Trash2 } from 'lucide-react'
import type { ChatState, SessionSummary, ActiveRun } from '@chatsupi/core/chat-contracts'
import { openNativeContextMenu } from '../lib/context-menu'
import { phaseLabels, SessionRunIndicator } from './GenerationStatus'
import { SessionTitleLabel, SessionTitleStatus } from './SessionTitleMotion'
import { ActionMenu } from './EntityActions'
import type { useChat } from './useChat'
import type { Editor } from './WorkspaceDialogs'

export interface SessionActions {
  state: ChatState
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'execute' | 'setError' | 'phases'>
  activeBySession: Map<string, ActiveRun>
  choose: (id: string) => void
  setEditor: (editor: Editor) => void
}

export function SessionRow({ summary, state, actions, activeBySession, choose, setEditor, detailed }: SessionActions & {
  summary: SessionSummary; detailed?: boolean
}) {
  const { busy, execute, setError, phases } = actions
  const [requesting, request] = useState(false)
  const { id, title, version } = summary
  const generating = state.generatingTitles.includes(id)
  const run = activeBySession.get(id)
  const phase = run && (run.awaitingApproval ? 'approval' : phases[run.runId] ?? run.phase)
  const current = state.session?.id === id
  const settings = () => setEditor({ kind: 'session-settings', sessionId: id })
  const items = [
    { id: 'settings', label: '会话设置', icon: Settings2, action: settings },
    { id: 'rename', label: '重命名会话', icon: Pencil, action: () => setEditor({ kind: 'session-title', session: summary }) },
    { id: 'generate-title', label: '重新生成标题', icon: Sparkles, disabled: requesting || generating, action: async () => {
      request(true)
      try { await execute({ type: 'session.generate-title', sessionId: id }) }
      catch (cause) { setError(cause instanceof Error ? cause.message : '会话标题未更改。') }
      finally { request(false) }
    } },
    { id: 'copy', label: '复制会话', icon: Copy, disabled: !!run, action: async () => {
      try { await execute({ type: 'session.fork', sessionId: id, version, messageId: null }) }
      catch (cause) { setError(cause instanceof Error ? cause.message : '复制会话失败。') }
    } },
    { id: 'delete', label: '删除会话', icon: Trash2, danger: true, disabled: !!run, action: () => setEditor({ kind: 'delete', target: { kind: 'session', session: summary } }) },
  ]
  return <div className={`session-row ${current ? 'selected' : ''}`} onContextMenu={event => {
    void openNativeContextMenu(event, [
      { id: 'open', label: '打开会话' },
      ...items.map(item => ({ id: item.id, label: item.label, disabled: busy || item.disabled, danger: item.danger })),
    ], { open: () => choose(id), ...Object.fromEntries(items.map(item => [item.id, item.action])) }, { allowOnEditable: true })
  }}>
    <button className="session-link" title={title} aria-description={phase && phaseLabels[phase]} aria-current={current ? 'page' : undefined} onClick={() => choose(id)}>
      {detailed && <MessageSquare size={15} className="shrink-0" />}
      {state.initialSessions.some(s => s.sourceId === id) && <span className="ui-pill shrink-0" title="已保存独立起点，后续聊天不会自动分享">初始</span>}
      <SessionTitleLabel title={title} generating={generating} />
      {phase && <SessionRunIndicator phase={phase} />}
      {detailed && <small className="ml-auto truncate" aria-hidden="true">{summary.kind === 'group' ? `${summary.memberIds.length} 人` : state.global.models.find(model => model.id === summary.modelProfileId)?.name ?? '未选择模型'}</small>}
    </button>
    {generating && <SessionTitleStatus />}
    {detailed && <button type="button" className="icon-button" aria-label={`会话设置：${title}`} title="会话设置" onClick={settings}><Settings2 size={15} /></button>}
    <ActionMenu label="会话" name={title} busy={busy}>{activate => items.map(({ id, label, icon: Icon, action, disabled, danger }) =>
      <button type="button" key={id} role="menuitem" className={danger ? 'danger-button' : undefined} disabled={disabled} onClick={() => activate(action)}>
        <Icon size={14} aria-hidden="true" />{label}
      </button>)}
    </ActionMenu>
  </div>
}
