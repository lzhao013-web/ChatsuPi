import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ChevronDown, ChevronRight, ListTree, ChartNoAxesColumn, Pencil } from 'lucide-react'
import type { InputSource, InputSourceKind } from '@chatsupi/core/chat-contracts'
import { categoryLabels, compareDraft, inputSections, readingRows, sumTokens, type InputCategory, type ReadyPreview, type SavedUsage } from './context-reader'

const number = new Intl.NumberFormat('zh-CN')
const signed = new Intl.NumberFormat('zh-CN', { signDisplay: 'exceptZero' })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

function roleLabel(source: InputSource) {
  if (source.transport === 'embedded') return '随工具说明发送'
  if (source.toolDefinition) return '工具定义'
  if (source.kind === 'tools') return '调用与结果'
  if (source.role === 'system') return '系统'
  const role = source.role === 'assistant' ? '助手' : '用户'
  return source.kind === 'reference' && !source.transport ? `以${role}角色插入` : role
}

function SourceRow({ source, open, onToggle, locate, edit, share }: {
  source: InputSource; open: boolean; onToggle: () => void; locate: (id: string) => void
  edit?: (id: string) => void; share?: number
}) {
  const { id, title, tokens, content, triggerId } = source
  const excerpt = source.kind === 'tools' ? source.origin : content.slice(0, 180)
  return <details className="input-source" data-source={source.kind} data-entry-id={id} open={open}>
    <summary onClick={event => { event.preventDefault(); onToggle() }}>
      <span className="input-source-heading">
        <strong>{title}</strong><small>{roleLabel(source)}</small>
      </span>
      <span className="input-source-estimate">
        {source.transport === 'embedded' ? '计入工具' : <>≈ {number.format(tokens)}<span className="sr-only"> Token</span></>}
        <ChevronRight size={14} aria-hidden="true" />
      </span>
      {!open && <span className="input-source-excerpt">{excerpt}</span>}
      {share !== undefined && <span className="input-source-share" aria-label={`占此类 ${percent.format(share)}`}>
        <i style={{ width: `${share * 100}%` }} />
      </span>}
    </summary>
    {open && <div className="input-source-content">
      <div className="input-source-meta">
        <p><strong>来源</strong>{source.origin}</p>
        <p><strong>请求位置</strong>{source.position}</p>
        {source.activation && <p><strong>生效原因</strong>{source.activation}</p>}
      </div>
      <pre tabIndex={0}>{content}</pre>
      {source.templateText !== undefined && <details className="chat-sub-disclosure"><summary>查看模板原文</summary><pre tabIndex={0}>{source.templateText}</pre></details>}
      {(triggerId || edit || share !== undefined) && <div className="input-source-actions">
        {triggerId && <button type="button" className="text-button" onClick={() => locate(triggerId)}>定位触发消息</button>}
        {share !== undefined && <button type="button" className="text-button" onClick={() => locate(id)}>在输入顺序中查看</button>}
        {edit && <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => edit(id)}>
          <Pencil size={13} aria-hidden="true" />编辑
        </button>}
      </div>}
    </div>}
  </details>
}

function DraftChanges({ changes, locate }: { changes: NonNullable<ReturnType<typeof compareDraft>>; locate: (id: string) => void }) {
  return <section className="input-changes" aria-label="输入变化">
    <p>已保存约 {number.format(changes.saved)} Token，含草稿约 {number.format(changes.saved + changes.total)} Token。</p>
    {changes.added.map(source => <button key={source.id} type="button" onClick={() => locate(source.id)}>
      <span>新增</span><strong>{source.title}</strong><span>{source.transport === 'embedded' ? '计入工具' : signed.format(source.tokens)}</span><ArrowDownToLine size={14} aria-hidden="true" />
    </button>)}
    {changes.removed.map(source => <div key={source.id}>
      <span>未计入</span><strong>{source.title} · {source.reason}</strong><span>{signed.format(-source.tokens)}</span>
    </div>)}
    {changes.remainder !== 0 && <div><span>其他</span><strong>已有来源和合并计数的变化</strong><span>{signed.format(changes.remainder)}</span></div>}
  </section>
}

export function ContextInputReader({ data, categories, saved, editableIds, editSource }: {
  data: ReadyPreview; categories: InputCategory[]; saved?: SavedUsage; editableIds: Set<string>; editSource: (id: string) => void
}) {
  const [category, setCategory] = useState<InputSourceKind | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [showChanges, setShowChanges] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  const reader = useRef<HTMLDivElement>(null)
  const legend = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<string | null>(null)
  const changes = compareDraft(data, saved)
  const analysis = categories.find(group => group.kind === category)
  const ranked = analysis?.sources.toSorted((a, b) => b.tokens - a.tokens) ?? []
  const largest = categories.reduce<InputCategory | undefined>((top, group) => !top || group.tokens > top.tokens ? group : top, undefined)
  const select = (kind: InputSourceKind | null) => {
    legend.current?.scrollIntoView({ block: 'nearest' })
    setCategory(kind)
    setExpanded(null)
    setShowAll(false)
    setShowChanges(false)
  }
  const locate = (id: string) => {
    setCategory(null)
    setShowChanges(false)
    setUnfolded(previous => new Set(previous).add(id))
    setExpanded(id)
    pendingFocus.current = id
  }
  useLayoutEffect(() => {
    if (!pendingFocus.current) return
    const target = reader.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(pendingFocus.current)}"] > summary`)
    pendingFocus.current = null
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  })
  const render = (source: InputSource) => <SourceRow key={source.id} source={source} open={expanded === source.id}
    onToggle={() => setExpanded(expanded === source.id ? null : source.id)} locate={locate}
    edit={editableIds.has(source.id) ? editSource : undefined}
    share={analysis && (analysis.tokens > 0 ? source.tokens / analysis.tokens : 0)} />
  const renderRow = (row: InputSource | InputSource[]) => {
    if (!Array.isArray(row)) return render(row)
    const id = row[0].id
    const visible = row.some(item => unfolded.has(item.id))
    const toggle = () => {
      const next = new Set(unfolded)
      if (visible) {
        if (row.some(item => expanded === item.id)) setExpanded(null)
        for (const item of row) next.delete(item.id)
      } else next.add(id)
      setUnfolded(next)
    }
    return <Fragment key={id}>
      <button type="button" className="input-reader-earlier" aria-expanded={visible} onClick={toggle}>
        <ChevronRight size={14} aria-hidden="true" />{visible ? '收起' : '展开'}更早的 {row.length} 条消息
        <span>≈ {number.format(sumTokens(row))} Token</span>
      </button>
      {visible && row.map(render)}
    </Fragment>
  }
  if (!largest) return <p className="hint mt-2">没有可计入的输入内容。</p>
  return <div ref={reader}>
    <div ref={legend} className="input-preview-legend" role="group" aria-label="按来源查看用量">
      {categories.map(group => <button key={group.kind} type="button" data-source={group.kind}
        aria-pressed={analysis?.kind === group.kind} onClick={() => select(group.kind)}>
        <i aria-hidden="true" />{categoryLabels[group.kind]}<strong>{number.format(group.tokens)}</strong>
      </button>)}
    </div>
    <div className="input-reader-toolbar">
      <div className="ui-segments" role="group" aria-label="预览方式">
        <button type="button" aria-pressed={!analysis} onClick={() => select(null)}><ListTree size={15} aria-hidden="true" />输入顺序</button>
        <button type="button" aria-pressed={!!analysis} onClick={() => select(analysis?.kind ?? largest.kind)}><ChartNoAxesColumn size={15} aria-hidden="true" />用量分析</button>
      </div>
      {changes && <button type="button" className="input-change-toggle" aria-expanded={showChanges} onClick={() => {
        if (!showChanges) legend.current?.scrollIntoView({ block: 'nearest' })
        setShowChanges(!showChanges)
      }}>
        较已保存 <strong>{signed.format(changes.total)} Token</strong><ChevronDown size={14} aria-hidden="true" />
      </button>}
    </div>
    {changes && showChanges && <DraftChanges changes={changes} locate={locate} />}
    {analysis ? <section className="input-reader-section" aria-label={`${categoryLabels[analysis.kind]}明细`}>
      <div className="input-preview-line"><h3>{categoryLabels[analysis.kind]} · 按用量排序</h3>
        <span>{ranked.length} 项{data.total > 0 && ` · 占输入约 ${percent.format(analysis.tokens / data.total)}`}</span>
      </div>
      {(showAll ? ranked : ranked.slice(0, 8)).map(render)}
      {ranked.length > 8 && <button type="button" className="text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
        {showAll ? '收起其余来源' : `展开其余 ${ranked.length - 8} 项`}
      </button>}
    </section> : <section aria-label="输入顺序">
      {inputSections(data.sources).map(({ title, sources }) => <section key={sources[0].id} className="input-reader-section" aria-label={title}>
        <div className="input-preview-line"><h3>{title}</h3>
          <span>{sources.length} 项 · {sources[0].transport === 'embedded' ? '计入工具定义' : `约 ${number.format(sumTokens(sources))} Token`}</span>
        </div>
        {readingRows(sources).map(renderRow)}
      </section>)}
    </section>}
  </div>
}
