import { Fragment, useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import type { ContentSnapshot } from '@chatsupi/core/entity-content'
import { checkLabel } from '@chatsupi/core/dice'
import { Sparkles } from 'lucide-react'
import { actionStartsReply, availableReplyActions, evaluateStatusAction, statusActionEffect, statusFieldAllowsModelAction,
  type StatusAction, type StatusActionRecord, type StatusPanel, type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'

export const formatStatusValue = (value: StatusValue) => (Array.isArray(value) ? value.join('、') : String(value)) || '—'
export const panelActionNames = { 'chat.send': '发送文字', 'chat.draft': '预填草稿', 'chat.generate': '直接生成回复', 'status.change': '切换设置' }

export interface BoundAction {
  button: ButtonHTMLAttributes<HTMLButtonElement>
  'action.label': string
  'action.kind': string
  'action.reason': string
  'action.description': string
}
export interface StatusControls {
  locked: boolean
  preview?: boolean
  editing?: boolean
  practice?: ReactNode
  replyActions?: StatusAction[]
  perform: (action: StatusAction, changes: StatusActionRecord['changes'], fromReply: boolean) => void
  notice?: ReactNode
  details?: ReactNode
}

export function sampleReplyActions(design: StatusPanel, values: StatusValues) {
  const allowed = availableReplyActions(design)
  const examples: StatusAction[] = [
    { id: 'check_detail', label: '查看详情', effect: { kind: 'chat.send', text: '请介绍这项内容的细节。' } },
  ]
  const field = design.fields.find(statusFieldAllowsModelAction)
  const next = field?.choices.find(choice => choice !== values[field.id])
  if (field && next !== undefined) examples.push({ id: 'change_preview', label: `切换${field.label}`,
    effect: { kind: 'status.change', changes: [{ field: field.id, value: next }] } })
  return examples.filter(action => allowed.some(kind => kind === statusActionEffect(action).kind))
}

export function StatusActionList({ design, values, locked, perform, actions, preview, fromReply, renderItem, sources }: {
  sources?: ContentSnapshot
  design: StatusPanel; values: StatusValues; actions: StatusAction[]; fromReply: boolean
  renderItem?: (item: BoundAction) => ReactNode
} & Pick<StatusControls, 'locked' | 'preview' | 'perform'>) {
  const id = useId()
  const group = useRef<HTMLDivElement>(null)
  const lastButton = useRef<HTMLButtonElement | null>(null)
  const compact = !preview && !fromReply && !renderItem
  const items = actions.map(action => ({ action, result: evaluateStatusAction(design.fields, values, action, fromReply, sources) }))
  const ready = compact ? items.filter(({ result }) => result.ok) : items
  const unavailable = compact ? items.filter(({ result }) => !result.ok) : []
  useLayoutEffect(() => {
    if (!lastButton.current || lastButton.current.isConnected) return
    // 执行后若按钮进入不可用组，键盘焦点仍留在本栏。
    const doc = lastButton.current.ownerDocument
    if (doc.activeElement === doc.body) group.current?.focus({ preventScroll: true })
    lastButton.current = null
  })
  const button = ({ action, result }: (typeof items)[number]) => {
    const note = `${id}-${action.id}`
    const effect = statusActionEffect(action)
    const generates = actionStartsReply(effect)
    const check = effect.kind === 'chat.send' && effect.check
    const label = check ? `${action.label} · ${checkLabel(check)}` : action.label
    const reply = generates ? preview ? '正式会话中会生成回复，试用不调用模型' : check ? '打开检定，掷骰后发送' : '执行后生成回复' : undefined
    const changes = result.ok && effect.kind === 'status.change'
      ? result.changes.map(({ field, before, value }) => `${design.fields.find(item => item.id === field)?.label ?? field}：${formatStatusValue(before)} → ${formatStatusValue(value)}`).join('、') : ''
    const summary = result.ok && (effect.kind === 'chat.send' ? `${check ? '掷骰后发送' : '发送'}：${effect.text}` : effect.kind === 'chat.draft' ? `预填：${effect.text}`
      : fromReply ? changes || panelActionNames[effect.kind] : '')
    const props = {
      type: 'button' as const, 'data-action': action.id, 'data-action-source': fromReply ? 'reply' : 'fixed',
      'data-action-kind': effect.kind, 'data-generate-reply': generates || undefined, 'aria-disabled': locked || !result.ok,
      onClick: (event: MouseEvent<HTMLButtonElement>) => {
        if (locked || !result.ok) return
        if (compact && event.currentTarget.ownerDocument.activeElement === event.currentTarget) lastButton.current = event.currentTarget
        perform(action, result.changes, fromReply)
      },
    }
    if (renderItem) {
      const reason = result.ok ? '' : result.reason
      const description = reason || summary || changes
      const hint = [reply, description].filter(Boolean).join('\n') || undefined
      return <Fragment key={action.id}>{renderItem({
        button: { ...props, 'aria-label': label, 'aria-description': hint, title: hint },
        'action.label': label, 'action.kind': effect.kind, 'action.reason': reason, 'action.description': description,
      })}</Fragment>
    }
    const description = [result.ok ? '' : note, reply ? `${note}-reply` : '', summary ? `${note}-effect` : ''].filter(Boolean).join(' ')
    return <div key={action.id} data-action-item={action.id}>
      <button {...props} className="status-action-button" title={[reply, changes].filter(Boolean).join('\n') || undefined}
        aria-describedby={description || undefined} data-highlight={compact && result.ok && ready.length === 1 || undefined}>
        {reply && <Sparkles size={12} aria-hidden="true" />}{label}</button>
      {reply && <span id={`${note}-reply`} className="sr-only">{reply}</span>}
      {summary && <small id={`${note}-effect`} className="status-action-effect">{summary}</small>}
      {!result.ok && <small id={note} className="hint">{result.reason}</small>}
    </div>
  }
  if (renderItem) return items.map(button)
  return <div className="status-action-group" ref={group} tabIndex={compact ? -1 : undefined} role="group" aria-label={fromReply ? '本轮按钮' : '面板动作'}>
    <div className="status-action-list" data-compact={compact || undefined}>
      {ready.map(button)}
      {compact && !ready.length && <span className="status-actions-empty">暂无可用动作</span>}
    </div>
    {!!unavailable.length && <details className="status-unavailable-actions" data-kind="unavailable-actions">
      <summary>暂不可用<span>{unavailable.length}</span></summary>
      <div className="status-action-list" data-compact="true">{unavailable.map(button)}</div>
    </details>}
  </div>
}
