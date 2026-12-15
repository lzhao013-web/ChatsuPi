import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, Code, Info, ListChecks } from 'lucide-react'
import type { ChatCommand, ChatInputPreview, ChatInputPreviewQuery, SessionChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { BudgetHint, contextWindowSources } from './ContextUsage'
import { CompressionDialog } from './CompressionDialog'
import { ContextInputReader } from './ContextInputReader'
import { ContextBatchDialog } from './ContextBatchDialog'
import { inputCategories, type InputCategory, type ReadyPreview } from './context-reader'
import './context-preview.css'

const number = new Intl.NumberFormat('zh-CN')
const ratio = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const roleLabels = { system: '系统指令（合并后）', user: '用户消息', assistant: '助手消息', toolResult: '工具结果' }
const scopes = { draft: '含待发送消息', saved: '仅含已保存的上下文', replacement: '不含末尾旧回复和草稿', continuation: '保留末尾正文继续生成，不含草稿' }

function Capacity({ data, categories }: { data: ReadyPreview; categories: InputCategory[] }) {
  const capacity = data.window.contextWindow
  const filled = capacity === null ? null : data.total / capacity
  const scale = Math.max(capacity ?? 0, data.total)
  const status = filled === null ? '' : filled > 1 ? '超出上限' : filled === 1 ? '已达上限' : filled >= .9 ? '接近上限' : ''
  const tone = data.budget?.level ?? 'normal'
  return <section className="input-preview-capacity" aria-label="上下文窗口占用" data-level={tone}>
    <div className="input-preview-line">
      <p>{data.processing?.length ? '主模型 · 处理前输入估算' : '首个请求 · 输入估算'}</p>
      <span><Info size={13} aria-hidden="true" />{scopes[data.scope]}</span>
    </div>
    <div className="input-preview-values">
      <p><strong>约 {number.format(data.total)}</strong> Token</p>
      <div><strong>{capacity === null ? '窗口大小未知' : `${number.format(capacity)} Token 窗口`}</strong><small>{data.modelName}</small></div>
    </div>
    {scale > 0 && <div className="input-preview-rail" aria-hidden="true">
      {categories.map(group => <span data-source={group.kind} key={group.kind} style={{ width: `${group.tokens / scale * 100}%` }} />)}
    </div>}
    <div className="input-preview-line input-preview-caption">
      {filled === null ? <span>窗口未知，色带仅显示输入构成。</span> : <strong>占窗口约 {ratio.format(filled)}{status && `，${status}`}</strong>}
      {filled !== null && filled < 1 && <span><i className="input-preview-hatch" aria-hidden="true" />未被本次输入占用</span>}
      {filled !== null && filled > 1 && <span>色带按本次输入的来源比例显示</span>}
    </div>
    <BudgetHint budget={data.budget} />
    {data.automatic && <p className="hint">已达到自动压缩阈值。这里显示压缩前的输入，生成时才会处理符合条件的旧历史。</p>}
  </section>
}

function Inspection({ data }: { data: ReadyPreview }) {
  const [inspectionOpen, setInspectionOpen] = useState(false)
  const definitions = data.sources.filter(source => source.toolDefinition)
  return <>
    {data.excluded.length > 0 && <details className="input-preview-disclosure">
      <summary><Info size={16} aria-hidden="true" />未计入的来源（{data.excluded.length}）<ChevronDown size={14} aria-hidden="true" /></summary>
      <ul>{data.excluded.map(item => <li key={item.id}><strong>{item.title}</strong><span>{item.reason}</span></li>)}</ul>
    </details>}
    <details className="input-preview-disclosure" onToggle={event => setInspectionOpen(event.currentTarget.open)}>
      <summary><Code size={16} aria-hidden="true" />查看模型输入<ChevronDown size={14} aria-hidden="true" /></summary>
      {inspectionOpen && <>
        <p className="hint">逻辑输入 · 实际字段见「历史请求」。</p>
        <ol className="input-preview-messages" data-testid="compiled-input">
          {data.messages.map((message, index) => <li key={index}><strong>{roleLabels[message.role]}</strong><pre tabIndex={0}>{message.content}</pre></li>)}
        </ol>
        {definitions.length > 0 && <><h4>工具定义</h4>{definitions.map(tool => <details className="inspector-disclosure" key={tool.id}><summary>{tool.title}</summary><pre tabIndex={0}>{tool.content}</pre></details>)}</>}
        <p className="hint mt-2">窗口来源：{contextWindowSources[data.window.source]}。分词和协议封装可能使实际输入量与估算不同。</p>
      </>}
    </details>
  </>
}

export function ContextPreviewDialog({ state, modelChooses, query: intent, tokenRevision, onClose, editSource, busy, save }: {
  state: SessionChatState; modelChooses: boolean; query: ChatInputPreviewQuery; tokenRevision: number
  onClose: () => void; editSource: (id: string) => void; busy: boolean; save: (command: ChatCommand) => Promise<void>
}) {
  const { scene } = state.session
  const revision = state.global.revision
  const [speaker, setSpeaker] = useState(scene?.nextSpeakerId)
  const [organizing, setOrganizing] = useState(false)
  const [compressing, setCompressing] = useState(false)
  const selectable = !!scene && (intent.type === 'send' || intent.type === 'generate')
  const query = useMemo(() => selectable ? { ...intent, speakerId: speaker } : intent, [intent, selectable, speaker])
  const [result, setResult] = useState<{ query: ChatInputPreviewQuery; revision: number; data: ChatInputPreview } | null>(null)
  useEffect(() => {
    let current = true
    const settle = (data: ChatInputPreview) => { if (current) setResult({ query, revision, data }) }
    void window.chatsupiChat.previewInput(query).then(settle, (cause: unknown) => settle({ ok: false, error: cause instanceof Error ? cause.message : '无法读取当前上下文' }))
    return () => { current = false }
  }, [query, revision, tokenRevision])
  const data = result?.query === query && result.revision === revision ? result.data : null
  const categories = data?.ok ? inputCategories(data.sources) : []
  const currentMember = data?.ok && data.speakerId === state.session.entityId
  const items = state.preview.ok ? state.preview.value.items : state.preview.items
  const editableIds = new Set(currentMember ? items.filter(item => item.source.kind !== 'tool' && !item.archiveId).map(item => item.entryId) : [])
  const canOrganize = currentMember || (data && !data.ok && (!scene || (selectable && speaker === state.session.entityId)))
  if (compressing) return <CompressionDialog key={`${state.session.id}:${state.session.entityId}`} state={state} busy={busy} save={save} fromPreview onClose={() => setCompressing(false)} />
  if (organizing) return <ContextBatchDialog key={state.session.id} state={state} data={data} busy={busy} save={save} back={() => setOrganizing(false)} />
  return <Dialog title="上下文预览" className="input-preview-dialog" closeOnBackdrop closeLabel="关闭上下文预览" onClose={onClose}
    headerContent={canOrganize && <Button type="button" variant="secondary" className="ml-auto" disabled={busy} onClick={() => setOrganizing(true)}><ListChecks size={16} aria-hidden="true" />批量整理</Button>}
    footer={<div className="input-preview-footer">
    <p className="hint">预留仅供参考，不限制实际输出或工具调用。</p>
    <div className="app-dialog-actions">{canOrganize && <Button type="button" variant="secondary" disabled={busy} onClick={() => setCompressing(true)}>上下文压缩</Button>}<Button type="button" variant="secondary" onClick={onClose}>关闭</Button></div>
  </div>}>
    {selectable && <label className="mb-3 block">发言视角<select value={speaker} onChange={event => setSpeaker(event.target.value)}>{scene.memberIds.map(id => <option key={id} value={id}>{scene.names[id]}</option>)}</select></label>}
    {selectable && modelChooses && !scene.speakerPinned && <p className="hint mb-3">此处只预览所选成员的输入。发送或生成时才由模型选人。</p>}
    {!data ? <p className="hint" role="status">正在估算本次请求的输入…</p> : data.ok ? <>
      {!!data.processing?.length && <details className="input-preview-disclosure"><summary>运行时生成 · {data.processing.length} 个处理步骤</summary><p className="hint">以下输入和估算是处理前的版本。预览不调用处理模型。</p><ol>{data.processing.map((line, i) => <li key={i}>{line}</li>)}</ol></details>}
      {scene && !selectable && <p className="hint mb-3">发言视角：{scene.names[data.speakerId]}</p>}
      {scene && !currentMember && <p className="hint mb-3">当前成员为「{state.currentEntity.name}」，其他成员的预览只读，不与当前成员的输入对比。</p>}
      <Capacity data={data} categories={categories} />
      <ContextInputReader data={data} categories={categories} saved={currentMember ? state.contextUsage : undefined} editableIds={editableIds} editSource={editSource} />
      <Inspection data={data} />
    </> : <p className="error-box" role="alert"><strong>估算不可用。</strong>{data.error}</p>}
  </Dialog>
}
