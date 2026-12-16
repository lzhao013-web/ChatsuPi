import { useId, useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Pin, Plus, Search, X } from 'lucide-react'
import { defaultWorldBookEntry, worldBookImportLimit, type WorldBookEntry } from '@chatsupi/core/world-books'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { ResourceRemove } from '../../components/ui/settings'
import type { ModuleSettingsProps } from './module-settings-props'
import { WorldBookEntryEditor, type EntrySections } from './WorldBookEntryEditor'
import { positions, reviewWorldBookEntry, WorldBookPendingEntries } from './WorldBookImportReview'
import { BookActions, WorldBookSwitcher } from './WorldBookSwitcher'
import '../world-books.css'

type ImportReport = { filename: string; message: string; bookId?: string; pending: number; failed?: boolean }
const statusLabels = { all: '全部', pending: '待处理', constant: '常驻', disabled: '停用' }
type EntryStatusFilter = keyof typeof statusLabels
interface BookView {
  filter: string; status: EntryStatusFilter; page: number; entryId: string; sections: EntrySections
  showPending: boolean; showBookSettings: boolean
}
const initialView: BookView = { filter: '', status: 'all', page: 0, entryId: '', sections: {}, showPending: false, showBookSettings: false }
const pageSize = 30

function entrySummary(row: WorldBookEntry) {
  if (row.constant) return positions[row.position]
  const primary = row.keys.map(key => key.trim()).filter(Boolean)
  return primary.length ? primary.join('、') : `未填关键词 · ${positions[row.position]}`
}

export function WorldBookSettings({ config, change, act }: ModuleSettingsProps) {
  const books = config.worldBooks ?? []
  const [recent, setRecent] = useState(() => books.length ? [books[0].id] : [])
  const [view, setView] = useState(initialView)
  const { entryId, filter, status, showPending, showBookSettings } = view
  const saved = useRef(new Map<string, { view: BookView; scrollTop: number }>())
  const root = useRef<HTMLElement>(null)
  const [report, setReport] = useState<ImportReport[]>([])
  const [focusTarget, setFocusTarget] = useState<'editor' | 'pending' | 'name' | 'row' | null>(null)
  const fileInput = useRef<HTMLInputElement>(null), titleInput = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null), expandedRow = useRef<HTMLLIElement>(null)
  const pendingToggle = useRef<HTMLButtonElement>(null)
  const bookSettingsId = useId(), bookNameId = useId()
  const { ask, confirmDialog } = useConfirm()
  const bookId = recent[0]
  const book = books.find(item => item.id === bookId)
  const entries = book?.entries ?? []
  const pendingEntries = entries.filter(row => row.importInfo?.pending)
  const byStatus = {
    all: entries, pending: pendingEntries,
    constant: entries.filter(row => !row.importInfo?.pending && row.enabled && row.constant),
    disabled: entries.filter(row => !row.enabled),
  }
  const search = filter.trim().toLocaleLowerCase()
  const statusMatches = status === 'all' ? null : new Set(byStatus[status])
  const visible = entries.filter(row => {
    // 修改标题、关键词或启用状态时，等用户收起条目后再移出筛选结果。
    if (row.id === entryId) return true
    if (statusMatches && !statusMatches.has(row)) return false
    return !search || [row.name, ...row.keys, ...row.secondaryKeys].some(text => text.toLocaleLowerCase().includes(search))
  })
  const pages = Math.max(1, Math.ceil(visible.length / pageSize))
  const page = Math.min(view.page, pages - 1)
  const rows = visible.slice(page * pageSize, (page + 1) * pageSize)

  useLayoutEffect(() => {
    const viewport = root.current!.closest('.settings-content')!
    viewport.scrollTop = saved.current.get(bookId)?.scrollTop ?? 0
  }, [bookId])

  useLayoutEffect(() => {
    if (!focusTarget) return
    if (focusTarget === 'row' || focusTarget === 'editor') expandedRow.current?.scrollIntoView({ block: 'nearest' })
    if (focusTarget === 'editor') titleInput.current?.focus()
    if (focusTarget === 'pending') pendingToggle.current?.focus()
    if (focusTarget === 'name') nameInput.current?.focus()
    setFocusTarget(null)
  }, [focusTarget])

  const openBook = (id: string, action?: 'pending' | 'create' | 'delete') => {
    if (id === bookId && !action) return
    if (action === 'delete') saved.current.delete(bookId)
    else if (book) saved.current.set(bookId, { view, scrollTop: root.current!.closest('.settings-content')!.scrollTop })
    const previous = recent.filter(item => item !== id && (action !== 'delete' || item !== bookId))
    setRecent(id ? [id, ...previous].slice(0, 4) : [])
    const next = saved.current.get(id)?.view ?? initialView
    if (action === 'create') {
      setView({ ...next, showBookSettings: true })
      setFocusTarget('name')
    } else setView(action === 'pending' ? { ...next, showPending: true } : next)
  }

  const updateEntries = (update: (entry: WorldBookEntry) => WorldBookEntry) => {
    change({ ...config, worldBooks: books.map(item => item.id === bookId ? { ...item, entries: item.entries.map(update) } : item) })
  }
  const replace = (patch: Partial<WorldBookEntry>) => updateEntries(row => row.id === entryId ? { ...row, ...patch } : row)
  const adopt = (ids: string[]) => {
    const selected = new Set(ids)
    updateEntries(row => {
      if (!selected.has(row.id) || !row.importInfo?.pending) return row
      const { constant } = reviewWorldBookEntry(row)
      return { ...row, constant, importInfo: { ...row.importInfo, pending: false } }
    })
  }

  const importFiles = (files: File[]) => void act(async () => {
    const additions = [], messages: ImportReport[] = []
    for (const file of files) {
      try {
        if (file.size > worldBookImportLimit) throw new Error('最大 16 MiB')
        const imported = await window.chatsupiChat.importWorldBook(file.name, await file.arrayBuffer())
        const pending = imported.entries.filter((row) => row.importInfo?.pending).length
        const converted = imported.entries.filter((row) => !row.importInfo?.pending && row.importInfo?.warnings.length).length
        additions.push(imported)
        messages.push({
          filename: file.name,
          bookId: imported.id,
          pending,
          message: `${imported.entries.length - pending - converted} 条可用，${converted} 条已转换位置，${pending} 条待处理`,
        })
      } catch (error) {
        messages.push({ filename: file.name, pending: 0, failed: true, message: error instanceof Error ? error.message : '导入失败' })
      }
    }
    setReport(messages)
    if (additions[0]) {
      change({ ...config, worldBooks: [...books, ...additions] })
      const firstPending = additions.find(item => item.entries.some(row => row.importInfo?.pending))
      openBook((firstPending ?? additions[0]).id, firstPending ? 'pending' : undefined)
    } else root.current!.closest('.settings-content')!.scrollTop = 0
  })
  const chooseFiles = () => fileInput.current!.click()
  const createBook = () => {
    const id = crypto.randomUUID()
    change({ ...config, worldBooks: [...books, { id, name: '新世界书', entries: [] }] })
    openBook(id, 'create')
  }
  const editEntry = (id: string, index: number) => {
    setView({ ...view, filter: '', status: 'all', page: Math.floor(index / pageSize), entryId: id, sections: {} })
    setFocusTarget('editor')
  }
  const addEntry = () => {
    const id = crypto.randomUUID()
    change({ ...config, worldBooks: books.map(item => item.id === bookId ? { ...item, entries: [...entries, { ...defaultWorldBookEntry, id }] } : item) })
    editEntry(id, entries.length)
  }
  const deleteBook = async () => {
    if (!book) return
    if (await ask({
      title: '删除世界书？',
      description: `保存后删除「${book.name || '未命名世界书'}」。如果还有实体、预设或会话引用此书，保存会提示先解绑。`,
      confirmLabel: '删除世界书',
      destructiveIcon: true,
    })) {
      const nextBooks = books.filter(item => item.id !== book.id)
      change({ ...config, worldBooks: nextBooks })
      openBook(recent[1] ?? nextBooks[0]?.id ?? '', 'delete')
    }
  }
  const deleteEntry = async (entry: WorldBookEntry) => {
    if (await ask({
      title: '删除世界书条目？',
      description: `保存后从书库移除「${entry.name || '未命名条目'}」，已保存的请求记录不受影响。`,
      confirmLabel: '删除条目',
      destructiveIcon: true,
    })) {
      const remaining = entries.filter(row => row.id !== entry.id)
      change({ ...config, worldBooks: books.map(item => item.id === bookId ? { ...item, entries: remaining } : item) })
      setView({ ...view, entryId: '', sections: {} })
    }
  }
  const browse = (patch: Partial<Pick<BookView, 'filter' | 'status' | 'page'>>) => {
    setView({ ...view, entryId: '', sections: {}, page: 0, ...patch })
    if (patch.page !== undefined) root.current!.querySelector('.wb-entry-tools')!.scrollIntoView({ block: 'start' })
  }
  const reportHasAttention = report.some(item => item.failed || item.pending > 0)
  return <section ref={root} className="wb-library" aria-label="世界书库">
    <input ref={fileInput} hidden type="file" multiple accept=".json,application/json" aria-label="酒馆世界书文件" onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) importFiles(files)
    }} />
    {book && <div className="wb-toolbar">
      <WorldBookSwitcher books={books} current={book} recent={recent} select={openBook} create={createBook} importFiles={chooseFiles} />
      <Button type="button" variant="quiet" className="wb-compact-btn" aria-expanded={showBookSettings}
        aria-controls={showBookSettings ? bookSettingsId : undefined} onClick={() => {
          setView({ ...view, showBookSettings: !showBookSettings })
          if (!showBookSettings) setFocusTarget('name')
        }}>书籍设置</Button>
      <Button type="button" variant="secondary" className="wb-compact-btn wb-add-entry" onClick={addEntry}>
        <Plus size={15} aria-hidden="true" />添加条目
      </Button>
    </div>}
    {report.length > 0 && <div className={`wb-import-report-card ${reportHasAttention ? 'is-warning' : 'is-clean'}`}>
      <div className="wb-import-report-head">
        <span>{reportHasAttention ? <AlertTriangle size={14} aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}导入结果</span>
        <button type="button" className="icon-button wb-import-report-close" aria-label="关闭导入结果" onClick={() => setReport([])}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <ul className="wb-import-report" aria-label="导入结果">
        {report.map(({ filename, message, bookId: id, pending, failed }, index) => {
          const hasPendingNow = !!id && books.some(item => item.id === id && item.entries.some(row => row.importInfo?.pending))
          return <li key={index} className={failed ? 'is-failed' : pending > 0 ? 'is-pending' : 'is-ok'}>
            <span role="status" className="wb-import-report-text"><strong>{filename}</strong>：{message}</span>
            {hasPendingNow && <Button
              type="button" variant="quiet" className="wb-import-report-action" aria-label={`查看 ${filename} 的待处理条目`}
              onClick={() => { openBook(id, 'pending'); setFocusTarget('pending') }}>查看待处理<ArrowRight size={12} aria-hidden="true" /></Button>}
          </li>
        })}
      </ul>
    </div>}
    {book ? <>
      {showBookSettings && <div id={bookSettingsId} className="wb-book-settings">
        <label htmlFor={bookNameId}>书名
          <input id={bookNameId} ref={nameInput} maxLength={120} value={book.name} placeholder="输入世界书名称"
            onChange={event => change({ ...config, worldBooks: books.map(item => item.id === book.id ? { ...book, name: event.target.value } : item) })} />
        </label>
        <ResourceRemove onClick={() => void deleteBook()}>删除世界书</ResourceRemove>
      </div>}
      {(pendingEntries.length > 0 || showPending) && <div>
        <Button type="button" variant="secondary" ref={pendingToggle}
          className={`wb-compact-btn wb-pending-toggle ${pendingEntries.length > 0 ? 'has-pending' : ''}`}
          aria-expanded={showPending} onClick={() => setView({ ...view, showPending: !showPending })}>
          <AlertTriangle size={13} aria-hidden="true" />待处理条目（{pendingEntries.length}）
          <ChevronDown size={13} className="wb-pending-chevron" aria-hidden="true" />
        </Button>
      </div>}
      {showPending && <WorldBookPendingEntries key={`pending:${book.id}`} entries={pendingEntries} adopt={adopt}
        edit={id => editEntry(id, entries.findIndex(row => row.id === id))} />}
      {(entries.length > 1 || filter || status !== 'all') && <div className="wb-entry-tools">
        <label className="ui-search"><Search size={14} aria-hidden="true" />
          <input type="search" aria-label="筛选条目" value={filter} onChange={event => browse({ filter: event.target.value })} placeholder="搜索标题或关键词…" />
        </label>
        <div className="wb-entry-filters" role="group" aria-label="按条目状态筛选">
          {(Object.keys(statusLabels) as EntryStatusFilter[]).map(key => (byStatus[key].length > 0 || status === key) &&
            <button type="button" key={key} className="wb-filter-chip" aria-pressed={status === key} onClick={() => browse({ status: key })}>
              {statusLabels[key]} {byStatus[key].length}
            </button>)}
        </div>
      </div>}
      {!entries.length ? <div className="wb-empty-state wb-entry-list-empty">这本书还没有条目。点击「添加条目」创建第一条资料。</div>
        : !rows.length ? <div className="wb-empty-state wb-entry-list-empty">
          <span>没有匹配的条目。</span>
          <button type="button" className="text-button" onClick={() => browse({ filter: '', status: 'all' })}>清除筛选</button>
        </div> : <ul className="wb-entries" aria-label="世界书条目" key={bookId}>
          {rows.map(row => {
            const expanded = row.id === entryId
            const summary = entrySummary(row)
            return <li key={row.id} ref={expanded ? expandedRow : undefined}>
              <button type="button" className="wb-entry-toggle" aria-expanded={expanded} onClick={() => {
                setView({ ...view, entryId: expanded ? '' : row.id, sections: {} })
                if (!expanded) setFocusTarget('row')
              }}>
                <ChevronRight size={15} aria-hidden="true" />
                <span className="wb-entry-label">
                  <strong className="truncate" title={row.name}>{row.name || '未命名条目'}</strong>
                  {summary !== row.name && <small className="truncate">{summary}</small>}
                </span>
                {row.importInfo?.pending ? <span className="ui-pill is-warning">待处理</span>
                  : row.enabled && (row.constant ? <span className="ui-pill is-constant-subtle"><Pin size={10} aria-hidden="true" />常驻</span>
                    : <span className="ui-pill is-success">关键词</span>)}
                {!row.enabled && <span className="ui-pill is-muted">停用</span>}
              </button>
              {expanded && <WorldBookEntryEditor entry={row} titleInput={titleInput} replace={replace} remove={() => void deleteEntry(row)}
                adopt={() => adopt([row.id])} returnToPending={showPending ? () => pendingToggle.current?.focus() : undefined}
                sections={view.sections} toggle={(key, open) => setView(current => ({ ...current, sections: { ...current.sections, [key]: open } }))} />}
            </li>
          })}
        </ul>}
      {pages > 1 && <nav className="wb-pagination" aria-label="条目分页">
        <button type="button" className="icon-button" aria-label="上一页" disabled={page === 0} onClick={() => browse({ page: page - 1 })}><ChevronLeft size={16} /></button>
        <span aria-live="polite">{page + 1} / {pages} 页 · 共 {visible.length} 条</span>
        <button type="button" className="icon-button" aria-label="下一页" disabled={page + 1 === pages} onClick={() => browse({ page: page + 1 })}><ChevronRight size={16} /></button>
      </nav>}
    </> : <div className="wb-library-empty">
      <div className="wb-library-empty-icon" aria-hidden="true"><BookOpen size={24} /></div>
      <h4>还没有世界书</h4>
      <p>导入 SillyTavern 独立世界书 JSON（支持多选，单文件最大 16 MiB），或手工新建一本世界书，供多个实体与会话按关键词复用。</p>
      <BookActions create={createBook} importFiles={chooseFiles} />
    </div>}
    {confirmDialog}
  </section>
}
