import type { SessionChatState } from '@chatsupi/core/chat-contracts'

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
export const number = (n: number) => n.toLocaleString('zh-CN')

export function CompressionUsage({ state, toolCost }: { state: SessionChatState; toolCost: number }) {
  const { preview, contextUsage } = state
  const { estimatedInputTokens: total, contextWindow: capacity, tokensBySource } = contextUsage
  if (!preview.ok) return <p role="alert" className="error-box">{preview.error}</p>
  if (total === null) return <p className="hint" role="status">{contextUsage.pendingId ? '正在估算已保存的输入…' : '输入估算不可用'}</p>
  const history = preview.value.items.reduce((sum, item) => item.mode.kind === 'message' || item.archiveId ? sum + (tokensBySource[item.entryId] ?? 0) : sum, 0)
  const categories = preview.value.outputCarrier ? [{ kind: 'system', label: '正文传输与其他', tokens: total }] : [
    { kind: 'history', label: '对话消息', tokens: history },
    { kind: 'tools', label: '工具记录', tokens: toolCost },
    { kind: 'system', label: '系统提示与其他', tokens: total - history - toolCost },
  ]
  const scale = Math.max(capacity ?? 0, total)
  return <section className="input-preview-capacity" aria-label="已保存的上下文占用" data-level={capacity && total >= capacity ? 'full' : 'normal'}>
    <div className="input-preview-values">
      <p><strong>{capacity ? percent.format(total / capacity) : `≈ ${number(total)}`}</strong> {capacity ? '已用' : 'Token'}</p>
      <span className="hint">{capacity ? `约 ${number(total)} / ${number(capacity)} Token` : '模型窗口未知'}</span>
    </div>
    {scale > 0 && <div className="input-preview-rail" aria-hidden="true">
      {categories.map(group => <span data-source={group.kind} key={group.kind} style={{ width: `${group.tokens / scale * 100}%` }} />)}
    </div>}
    <div className="input-preview-legend">{categories.map(group => <span key={group.kind} data-source={group.kind}>
      <i aria-hidden="true" />{group.label} <strong>{number(group.tokens)}</strong>
    </span>)}</div>
    {(!capacity || total > capacity) && <p className="hint">色带按输入构成显示。</p>}
  </section>
}

export function CompressionDelta({ before, usage }: { before: number | null; usage: SessionChatState['contextUsage'] }) {
  const { estimatedInputTokens: after, contextWindow: capacity } = usage
  if (before === null || after === null) return null
  const difference = before - after
  const range = capacity && percent.format(before / capacity) !== percent.format(after / capacity)
    ? `${percent.format(before / capacity)} → ${percent.format(after / capacity)}`
    : `${number(before)} → ${number(after)} Token`
  return <p className="settings-description">占用约 {range} · {difference === 0 ? '估算用量不变' : `${difference > 0 ? '节省' : '增加'}约 ${number(Math.abs(difference))} Token`}</p>
}
