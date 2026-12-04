import { Fragment, useEffect, useId, useMemo, useState, type CSSProperties } from 'react'
import { ChevronDown, ChevronRight, Code, Info, Pencil } from 'lucide-react'
import type { ChatInputPreview, ChatInputPreviewQuery, SceneSession, InputSource, InputSourceKind } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { contextWindowSources } from './ContextUsage'
import './context-preview.css'

const number = new Intl.NumberFormat('zh-CN')
const ratio = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const labels = { history: '对话消息', reference: '历史内资料', system: '系统指令', tools: '工具定义与历史', draft: '待发送消息' }
const order = ['history', 'reference', 'system', 'tools', 'draft'] as const
const roleLabels = { system: '系统指令（合并后）', user: '用户消息', assistant: '助手消息', toolResult: '工具结果' }
const scopes = { draft: '含待发送消息', saved: '仅含已保存的上下文', replacement: '不含末尾旧回复和草稿', continuation: '保留末尾正文继续生成，不含草稿' }

type Ready = Extract<ChatInputPreview, { ok: true }>

function Details({ data, editSource }: { data: Ready; editSource?: (id: string) => void }) {
  const [selected, setSelected] = useState<InputSourceKind | null>(null)
  const [openEntry, setOpenEntry] = useState<string | null>(null)
  const [inspectionOpen, setInspectionOpen] = useState(false)
  const [showAllSources, setShowAllSources] = useState(false)
  const sourceId = useId()
  const groups = order.map((kind) => {
    const sources = data.sources.filter((source) => source.kind === kind)
    return { kind, sources, tokens: sources.reduce((sum, source) => sum + source.tokens, 0) }
  }).filter((group) => group.sources.length > 0)
  const current = groups.find((group) => group.kind === selected) ?? groups[0]
  const initialSourceCount = 4
  const window = data.window.contextWindow
  const filled = window === null ? null : data.total / window
  const over = filled !== null && filled > 1
  const scale = window === null ? 0 : Math.max(window, data.total)
  const status = filled === null ? '' : filled > 1 ? '超出上限' : filled === 1 ? '已达上限' : filled >= .9 ? '接近上限' : ''
  const tone = filled === null ? 'normal' : filled >= 1 ? 'full' : filled >= .9 ? 'high' : 'normal'
  const definitions = data.sources.filter((source) => source.toolDefinition)
  const displaySource = (source: InputSource) => <details className="input-source" key={source.id} open={openEntry === source.id} onToggle={(event) => {
    if (event.currentTarget.open) setOpenEntry(source.id)
    else setOpenEntry((entry) => entry === source.id ? null : entry)
  }}>
    <summary><ChevronRight size={14} aria-hidden="true" /><strong>{source.title}</strong><span className="input-source-estimate">约 {number.format(source.tokens)}<span className="sr-only"> Token</span></span><small>{source.origin}</small></summary>
    {openEntry === source.id && <div className="input-source-content">
      <div className="input-source-meta">
        <p><strong>请求位置</strong>{source.position}</p>
        {source.activation && <p>{source.activation}</p>}
        {editSource && source.kind !== 'tools' && source.kind !== 'draft' && <button type="button" className="text-button input-source-edit" aria-haspopup="dialog" onClick={() => editSource(source.id)}>
          <Pencil size={12} aria-hidden="true" />编辑
        </button>}
      </div>
      <pre tabIndex={0}>{source.content}</pre>
    </div>}
  </details>
  return <>
    {!!data.processing?.length && <details className="input-preview-disclosure"><summary>运行时生成 · {data.processing.length} 个处理步骤</summary><p className="hint">以下输入和估算是处理前的版本。预览不调用处理模型。</p><ol>{data.processing.map((line, i) => <li key={i}>{line}</li>)}</ol></details>}
    <section className="input-preview-capacity" aria-label="上下文窗口占用" data-level={tone}>
      <div className="input-preview-line"><p>{data.processing?.length ? '主模型 · 处理前输入估算' : '首个请求 · 输入估算'}</p><span><Info size={13} aria-hidden="true" />{scopes[data.scope]}</span></div>
      <div className="input-preview-values">
        <p><strong>约 {number.format(data.total)}</strong> Token</p>
        <div><strong>{window === null ? '窗口大小未知' : `${number.format(window)} Token 窗口`}</strong><small>{data.modelName}</small></div>
      </div>
      {filled === null ? <p className="hint mt-2">模型窗口未知，暂不显示占用比例。</p> : <figure className="input-preview-figure">
        <div className="input-preview-rail" aria-hidden="true">
          {groups.map((group) => <span data-source={group.kind} key={group.kind} style={{ width: `${group.tokens / scale * 100}%` }} />)}
        </div>
        {!over && <div className="input-preview-axis" aria-hidden="true">{[0, .25, .5, .75, 1].map((value) => <span key={value}>{number.format(Math.round(window! * value))}</span>)}</div>}
        <figcaption className="input-preview-line"><strong>占窗口约 {ratio.format(filled)}{status && `，${status}`}</strong>
          {filled < 1 ? <span><i className="input-preview-hatch" aria-hidden="true" />未被本次输入占用</span> : over ? <span>色带按本次输入的来源比例显示</span> : null}
        </figcaption>
      </figure>}
    </section>
    <section className="input-preview-sources" aria-label="上下文来源">
      <div className="input-preview-line"><h3>空间用在哪儿</h3>{current && <span>点选分类查看来源</span>}</div>
      {current ? <div className="input-preview-grid" style={{ '--groups': groups.length } as CSSProperties}>
        {groups.map((group, index) => <Fragment key={group.kind}>
          <button type="button" className="input-preview-category" data-source={group.kind} style={{ gridRow: index + 1 }}
            aria-pressed={group.kind === current.kind} aria-controls={sourceId} onClick={() => { if (group.kind !== current.kind) { setSelected(group.kind); setOpenEntry(null); setShowAllSources(false) } }}>
            <i aria-hidden="true" /><span>{labels[group.kind]}</span><strong>{number.format(group.tokens)}<span className="sr-only"> Token（估算）</span></strong><ChevronRight size={14} aria-hidden="true" />
          </button>
          {group.kind === current.kind && <section className="input-preview-detail" id={sourceId} aria-label={`${labels[current.kind]}明细`}>
            <div className="input-preview-line" role="status"><h4>{labels[current.kind]}</h4><span>{current.sources.length} 项{data.total > 0 && ` · 占输入约 ${ratio.format(current.tokens / data.total)}`}</span></div>
            {(showAllSources ? current.sources : current.sources.slice(0, initialSourceCount)).map(displaySource)}
            {current.sources.length > initialSourceCount && <button type="button" className="text-button input-preview-show-sources" aria-expanded={showAllSources} onClick={() => {
              if (showAllSources) setOpenEntry(null)
              setShowAllSources(!showAllSources)
            }}>{showAllSources ? '收起其余来源' : `展开其余 ${current.sources.length - initialSourceCount} 项`}</button>}
          </section>}
        </Fragment>)}
      </div> : <p className="hint mt-2">没有可计入的输入内容。</p>}
    </section>
    {data.excluded.length > 0 && <details className="input-preview-disclosure">
      <summary><Info size={16} aria-hidden="true" />未计入的来源（{data.excluded.length}）<ChevronDown size={14} aria-hidden="true" /></summary>
      <ul>{data.excluded.map((item) => <li key={item.id}><strong>{item.title}</strong><span>{item.reason}</span></li>)}</ul>
    </details>}
    <details className="input-preview-disclosure" onToggle={(event) => setInspectionOpen(event.currentTarget.open)}>
      <summary><Code size={16} aria-hidden="true" />查看模型输入<ChevronDown size={14} aria-hidden="true" /></summary>
      {inspectionOpen && <>
        <p className="hint">逻辑输入 · 实际字段见「历史请求」。</p>
        <ol className="input-preview-messages" data-testid="compiled-input">
          {data.messages.map((message, index) => <li key={index}><strong>{roleLabels[message.role]}</strong><pre tabIndex={0}>{message.content}</pre></li>)}
        </ol>
        {definitions.length > 0 && <><h4>工具定义</h4>{definitions.map((tool) => <details className="inspector-disclosure" key={tool.id}><summary>{tool.title}</summary><pre tabIndex={0}>{tool.content}</pre></details>)}</>}
        <p className="hint mt-2">窗口来源：{contextWindowSources[data.window.source]}。分词和协议封装可能使实际输入量与估算不同。</p>
      </>}
    </details>
  </>
}

export function ContextPreviewDialog({ scene, modelChooses, query: intent, revision, tokenRevision, onClose, editSource }: { scene?:SceneSession; modelChooses?: boolean; query: ChatInputPreviewQuery; revision: number; tokenRevision: number; onClose: () => void; editSource: (id: string) => void }) {
  const [speaker,setSpeaker]=useState(scene?.nextSpeakerId)
  const selectable=scene && (intent.type==='send' || intent.type==='generate')
  const query=useMemo(()=>selectable ? {...intent,speakerId:speaker} : intent,[intent,selectable,speaker])
  const [result, setResult] = useState<{ query: ChatInputPreviewQuery; revision: number; data: ChatInputPreview } | null>(null)
  useEffect(() => {
    let current = true
    const settle = (data: ChatInputPreview) => { if (current) setResult({ query, revision, data }) }
    void window.chatsupiChat.previewInput(query).then(settle, (cause: unknown) => settle({ ok: false, error: cause instanceof Error ? cause.message : '无法读取当前上下文' }))
    return () => { current = false }
  }, [query, revision, tokenRevision])
  const data = result?.query === query && result.revision === revision ? result.data : null
  return <Dialog title="上下文预览" className="input-preview-dialog" closeOnBackdrop closeLabel="关闭上下文预览" onClose={onClose} footer={<div className="input-preview-footer">
    <p className="hint">发送前估算，不是接口用量。不含输出和后续工具调用。</p><Button type="button" variant="secondary" onClick={onClose}>关闭</Button>
  </div>}>
    {selectable && <label className="mb-3 block">发言视角<select value={speaker} onChange={e=>setSpeaker(e.target.value)}>{scene.memberIds.map(id=><option key={id} value={id}>{scene.names[id]}</option>)}</select></label>}
    {selectable && modelChooses && !scene.speakerPinned && <p className="hint mb-3">此处只预览所选成员的输入。发送或生成时才由模型选人。</p>}
    {!data ? <p className="hint" role="status">正在估算本次请求的输入…</p> : data.ok ? <Details data={data} editSource={speaker===scene?.nextSpeakerId ? editSource : undefined} /> : <p className="error-box" role="alert"><strong>估算不可用。</strong>{data.error}</p>}
  </Dialog>
}
