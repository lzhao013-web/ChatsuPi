import { useState } from 'react'
import type { ToolApproval, ToolApprovalOption, ToolCallView } from '@chatsupi/core/chat-contracts'
import { AssetImage } from './Appearance'

export function DrawingProposal({ preview, approval, call, edits }: {
  preview: NonNullable<ToolApproval['preview']>; approval: ToolApproval; call: ToolCallView; edits: Record<string, string> | null
}) {
  const [details, setDetails] = useState(false)
  const prompt = edits?.['提示词']
  return <>
    <p className="drawing-scene">{prompt !== undefined && prompt !== call.proposedText?.['提示词'] ? prompt : preview.scene}</p>
    {!!preview.references.length && <ol className="picture-details-refs" aria-label="发送给绘图服务的参考图" data-image-gallery>
      {preview.references.map(({ id, name }, i) => {
        const label = `图 ${i + 1} · ${name}`
        return <li key={i} className="flex items-center gap-2 min-w-0">
          <AssetImage zoomable id={id} alt={label} className="picture-details-ref" />
          <span className="tool-approval-notice" title={label}>{label}</span>
        </li>
      })}
    </ol>}
    <p className="tool-approval-notice">{preview.target} · {preview.frame} · 可能产生费用</p>
    <p className="tool-approval-notice">{preview.modelAcceptsImages ? `聊天模型会收到成图预览 · ${approval.connection}` : '聊天模型只收到文字，不发送成图预览。'}</p>
    <details className="tool-approval-params" onToggle={e => setDetails(e.currentTarget.open)}>
      <summary>服务与请求详情</summary>
      {details && <div className="tool-details">
        <p className="tool-approval-notice">{call.scope}</p>
        <p className="tool-approval-notice">聊天连接：{approval.connection}</p>
        <h5>角色提交的原始参数</h5><pre className="tool-data-surface" tabIndex={0}>{JSON.stringify(call.args, null, 2)}</pre>
      </div>}
    </details>
  </>
}

export function DrawingScope({ options, selected, choose, disabled }: {
  options: ToolApprovalOption[]; selected?: ToolApprovalOption; choose: (value?: ToolApprovalOption) => void; disabled?: boolean
}) {
  const key = (option: ToolApprovalOption) => `${option.duration}:${option.range}`
  return <label className="tool-approval-notice">授权范围
    <select aria-label="授权范围" disabled={disabled} value={selected ? key(selected) : 'once'} onChange={e => choose(options.find(o => key(o) === e.target.value))}>
      <option value="once">仅这次</option>
      {options.map(option => <option key={key(option)} value={key(option)}>{option.label}</option>)}
    </select>
  </label>
}

export function drawingOutcome(calls: ToolCallView[]) {
  if (calls.length < 2 || !calls.every(c => c.name === 'generate_image')) return
  const labels = { succeeded: '成功', failed: '失败', denied: '已拒绝', cancelled: '已取消', unknown: '结果未知，需核实' }
  const counts: string[] = []
  for (const [status, label] of Object.entries(labels)) {
    const count = calls.filter(c => c.status === status).length
    if (count) counts.push(`${count} 张${label}`)
  }
  return counts.length > 1 ? counts.join(' · ') : undefined
}
