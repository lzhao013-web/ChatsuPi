import { ResourceEditor, ResourceItem } from '../../components/ui/settings'
import { useEffect, useId, useRef, useState } from 'react'
import {
  AlertTriangle, ArrowRight, BookOpen, CheckCircle2, ChevronDown, KeyRound,
  Pin, Plus, Search, Trash2, Upload, X,
} from 'lucide-react'
import { defaultWorldBookEntry, keywordLogics, worldBookImportLimit, worldBookPositions, type WorldBookEntry } from '@chatsupi/core/world-books'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './ModuleSettings'
import { logics, positions, reviewWorldBookEntry, WorldBookImportReview, WorldBookPendingEntries } from './WorldBookImportReview'
import '../world-books.css'

const words = (text: string) => text.split('\n')
type ImportReport = { filename: string; message: string; bookId?: string; pending: number; failed?: boolean }
type EntryStatusFilter = 'all' | 'pending' | 'constant' | 'disabled'

export function WorldBookSettings({ config, change, act }: ModuleSettingsProps) {
  const books = config.worldBooks ?? []
  const [bookId, selectBook] = useState(books[0]?.id ?? '')
  const [entryId, selectEntry] = useState(books[0]?.entries[0]?.id ?? '')
  const [filter, setFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<EntryStatusFilter>('all')
  const [report, setReport] = useState<ImportReport[]>([])
  const [showPending, setShowPending] = useState(false)
  const [focusTarget, setFocusTarget] = useState<'editor' | 'pending' | null>(null)
  const fileInput = useRef<HTMLInputElement>(null), titleInput = useRef<HTMLInputElement>(null)
  const pendingToggle = useRef<HTMLButtonElement>(null)
  const bookNameId = useId(), titleId = useId(), contentId = useId(), activationLabelId = useId()
  const { ask, confirmDialog } = useConfirm()

  const book = books.find((item) => item.id === bookId)
  const entry = book?.entries.find((item) => item.id === entryId)
  const pendingEntries = book?.entries.filter((row) => row.importInfo?.pending) ?? []
  const constantEntries = book?.entries.filter((row) => !row.importInfo?.pending && row.enabled && row.constant) ?? []
  const disabledEntries = book?.entries.filter((row) => !row.enabled) ?? []
  const review = entry?.importInfo?.pending ? reviewWorldBookEntry(entry) : null

  useEffect(() => {
    if (!focusTarget) return
    const target = focusTarget === 'editor' ? titleInput : pendingToggle
    target.current?.focus()
    setFocusTarget(null)
  }, [focusTarget])

  const openBook = (id: string, pending = false, sourceBooks = books) => {
    const target = sourceBooks.find((item) => item.id === id)
    selectBook(id)
    selectEntry(pending ? '' : (target?.entries[0]?.id ?? ''))
    setFilter('')
    setStatusFilter('all')
    setShowPending(pending)
  }

  const updateEntries = (update: (entry: WorldBookEntry) => WorldBookEntry) => {
    if (book) change({ ...config, worldBooks: books.map((item) => item.id !== book.id ? item : {
      ...book, entries: book.entries.map(update),
    }) })
  }
  const replace = (patch: Partial<WorldBookEntry>) => updateEntries((row) => row.id === entryId ? { ...row, ...patch } : row)
  const adopt = (ids: string[]) => {
    const selected = new Set(ids)
    updateEntries((row) => {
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
      const nextBooks = [...books, ...additions]
      change({ ...config, worldBooks: nextBooks })
      const firstPending = additions.find((item) => item.entries.some((row) => row.importInfo?.pending))
      openBook((firstPending ?? additions[0]).id, !!firstPending, nextBooks)
    }
  })

  const createBook = () => {
    const id = crypto.randomUUID()
    const nextBooks = [...books, { id, name: '新世界书', entries: [] }]
    change({ ...config, worldBooks: nextBooks })
    openBook(id, false, nextBooks)
  }

  const addEntry = () => {
    if (!book) return
    const id = crypto.randomUUID()
    change({ ...config, worldBooks: books.map((item) => item.id === book.id ? { ...book, entries: [...book.entries, { ...defaultWorldBookEntry, id }] } : item) })
    selectEntry(id)
    setFilter('')
    setStatusFilter('all')
    setFocusTarget('editor')
  }

  const deleteBook = async () => {
    if (!book) return
    if (await ask({
      title: '删除世界书？',
      description: `保存后删除「${book.name || '未命名世界书'}」。如果还有实体、预设或会话引用此书，保存会提示先解绑。`,
      confirmLabel: '删除世界书',
      destructiveIcon: true,
    })) {
      const nextBooks = books.filter((item) => item.id !== book.id)
      change({ ...config, worldBooks: nextBooks })
      openBook(nextBooks[0]?.id ?? '', false, nextBooks)
    }
  }

  const deleteEntry = async () => {
    if (!book || !entry) return
    if (await ask({
      title: '删除世界书条目？',
      description: `保存后从书库移除「${entry.name || '未命名条目'}」，已保存的请求记录不受影响。`,
      confirmLabel: '删除条目',
      destructiveIcon: true,
    })) {
      const remaining = book.entries.filter((row) => row.id !== entry.id)
      change({ ...config, worldBooks: books.map((item) => item.id === book.id ? { ...book, entries: remaining } : item) })
      selectEntry(remaining[0]?.id ?? '')
    }
  }

  const displayName = (name: string) => name || '未命名世界书'
  const activeStatusFilter = statusFilter === 'pending' && pendingEntries.length === 0
    ? 'all'
    : statusFilter === 'constant' && constantEntries.length === 0
      ? 'all'
      : statusFilter === 'disabled' && disabledEntries.length === 0
        ? 'all'
        : statusFilter

  const normalizedFilter = filter.trim().toLowerCase()
  const visibleEntries = (book?.entries ?? []).filter((row) => {
    if (activeStatusFilter === 'pending' && !row.importInfo?.pending) return false
    if (activeStatusFilter === 'constant' && !(!row.importInfo?.pending && row.enabled && row.constant)) return false
    if (activeStatusFilter === 'disabled' && row.enabled) return false
    if (!normalizedFilter) return true
    return [row.name, ...row.keys, ...row.secondaryKeys].some((text) => text.toLowerCase().includes(normalizedFilter))
  })
  const showStatusFilters = !!book && (pendingEntries.length > 0 || constantEntries.length > 0 || disabledEntries.length > 0)
  const bookNames = new Map<string, number>()
  for (const item of books) bookNames.set(item.name, (bookNames.get(item.name) ?? 0) + 1)

  const entrySummary = (row: WorldBookEntry) => {
    if (row.constant) return positions[row.position]
    const primary = row.keys.map((key) => key.trim()).filter(Boolean)
    return primary.length > 0 ? primary.join('、') : `未填关键词 · ${positions[row.position]}`
  }

  const reportHasAttention = report.some((item) => item.failed || item.pending > 0)

  return <section className="wb-library" aria-label="世界书库">
    <input ref={fileInput} hidden type="file" multiple accept=".json,application/json" aria-label="酒馆世界书文件" onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) importFiles(files)
    }} />

    {report.length > 0 && <div className={`wb-import-report-card ${reportHasAttention ? 'is-warning' : 'is-clean'}`}>
      <div className="wb-import-report-head">
        <span>{reportHasAttention ? <AlertTriangle size={14} aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}导入结果</span>
        <button type="button" className="icon-button wb-import-report-close" aria-label="关闭导入结果" onClick={() => setReport([])}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <ul className="wb-import-report" aria-label="导入结果">
        {report.map(({ filename, message, bookId: id, pending, failed }, index) => {
          const hasPendingNow = !!id && books.some((item) => item.id === id && item.entries.some((row) => row.importInfo?.pending))
          return <li key={index} className={failed ? 'is-failed' : pending > 0 ? 'is-pending' : 'is-ok'}>
            <span role="status" className="wb-import-report-text"><strong>{filename}</strong>：{message}</span>
            {hasPendingNow && <Button
              type="button" variant="quiet" className="wb-import-report-action" aria-label={`查看 ${filename} 的待处理条目`}
              onClick={() => {
                if (bookId === id) setShowPending(true)
                else openBook(id, true)
                setFocusTarget('pending')
              }}>查看待处理<ArrowRight size={12} aria-hidden="true" /></Button>}
          </li>
        })}
      </ul>
    </div>}

    {books.length === 0 ? <div className="wb-library-empty">
      <div className="wb-library-empty-icon" aria-hidden="true"><BookOpen size={24} /></div>
      <h4>还没有世界书</h4>
      <p>导入 SillyTavern 独立世界书 JSON（支持多选，单文件最大 16 MiB），或手工新建一本世界书，供多个实体与会话按关键词复用。</p>
      <div className="wb-library-empty-actions">
        <Button type="button" onClick={() => fileInput.current?.click()}><Upload size={14} aria-hidden="true" />导入酒馆 JSON</Button>
        <Button type="button" variant="secondary" onClick={createBook}><Plus size={14} aria-hidden="true" />新建世界书</Button>
      </div>
    </div> : <>
      <div className="wb-lib-topbar">
        <div className="wb-lib-book-select-wrap">
          <BookOpen size={15} className="wb-lib-book-select-icon" aria-hidden="true" />
          <select aria-label="编辑世界书" className="wb-lib-book-select" value={bookId} onChange={(event) => openBook(event.target.value)}>
            <option value="">选择世界书</option>
            {books.map((item, index) => {
              const pending = item.entries.filter((row) => row.importInfo?.pending).length
              return <option key={item.id} value={item.id}>
                {displayName(item.name)}{(bookNames.get(item.name) ?? 0) > 1 ? `（库中第 ${index + 1} 本）` : ''}{pending > 0 ? ` · 待处理 ${pending}` : ''}
              </option>
            })}
          </select>
          <span className="ui-pill is-mono">共 {books.length} 本</span>
        </div>
        <div className="wb-lib-topbar-actions">
          <Button type="button" variant="secondary" className="wb-compact-btn" onClick={() => fileInput.current?.click()}>
            <Upload size={14} aria-hidden="true" />导入酒馆 JSON
          </Button>
          <Button type="button" variant="secondary" className="wb-compact-btn" onClick={createBook}>
            <Plus size={14} aria-hidden="true" />新建世界书
          </Button>
        </div>
      </div>

      {book ? <>
        <div className="wb-book-card">
          <div className="wb-book-card-main">
            <div className="wb-book-name-field">
              <label htmlFor={bookNameId}>书名</label>
              <input id={bookNameId} maxLength={120} value={book.name} placeholder="输入世界书名称"
                onChange={(event) => change({ ...config, worldBooks: books.map((item) => item.id === book.id ? { ...book, name: event.target.value } : item) })} />
            </div>
            <div className="wb-book-stats" aria-label="本书统计">
              <span className="ui-pill is-mono">共 {book.entries.length} 条</span>
              {constantEntries.length > 0 && <span className="ui-pill is-constant-subtle is-mono"><Pin size={10} aria-hidden="true" />{constantEntries.length} 常驻</span>}
              {disabledEntries.length > 0 && <span className="ui-pill is-muted is-mono">{disabledEntries.length} 已停用</span>}
              {pendingEntries.length > 0 && <span className="ui-pill is-warning is-mono"><AlertTriangle size={10} aria-hidden="true" />{pendingEntries.length} 待处理</span>}
            </div>
          </div>
          <div className="wb-book-card-actions">
            <Button type="button" variant="secondary" className="wb-compact-btn" onClick={addEntry}>
              <Plus size={14} aria-hidden="true" />添加条目
            </Button>
            {(pendingEntries.length > 0 || showPending) && <Button
              type="button" variant="secondary" ref={pendingToggle}
              className={`wb-compact-btn wb-pending-toggle ${pendingEntries.length > 0 ? 'has-pending' : ''}`}
              aria-expanded={showPending} onClick={() => setShowPending(!showPending)}>
              <AlertTriangle size={13} aria-hidden="true" />
              待处理条目（{pendingEntries.length}）
              <ChevronDown size={13} className="wb-pending-chevron" aria-hidden="true" />
            </Button>}
            <button type="button" className="text-button danger-button wb-book-delete" onClick={() => void deleteBook()}>
              <Trash2 size={13} aria-hidden="true" />删除世界书
            </button>
          </div>
        </div>

        {showPending && <WorldBookPendingEntries key={book.id} entries={pendingEntries} adopt={adopt} edit={(id) => {
          selectEntry(id); setFocusTarget('editor')
        }} />}

        <ResourceEditor label="世界书条目列表" tools={<>
            <div className="wb-entry-sidebar-head">
              <h4>条目列表</h4>
              <span className="ui-pill is-mono">{visibleEntries.length}/{book.entries.length}</span>
            </div>
            {book.entries.length > 0 && <label className="ui-search">
              <Search size={14} aria-hidden="true" />
              <input type="search" aria-label="筛选条目" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选标题或关键词…" />
            </label>}
            {showStatusFilters && <div className="wb-entry-filters" role="group" aria-label="按条目状态筛选">
              <button type="button" className={`wb-filter-chip ${activeStatusFilter === 'all' ? 'is-active' : ''}`} aria-pressed={activeStatusFilter === 'all'} onClick={() => setStatusFilter('all')}>全部 {book.entries.length}</button>
              {pendingEntries.length > 0 && <button type="button" className={`wb-filter-chip ${activeStatusFilter === 'pending' ? 'is-active' : ''}`} aria-pressed={activeStatusFilter === 'pending'} onClick={() => setStatusFilter('pending')}>待处理 {pendingEntries.length}</button>}
              {constantEntries.length > 0 && <button type="button" className={`wb-filter-chip ${activeStatusFilter === 'constant' ? 'is-active' : ''}`} aria-pressed={activeStatusFilter === 'constant'} onClick={() => setStatusFilter('constant')}>常驻 {constantEntries.length}</button>}
              {disabledEntries.length > 0 && <button type="button" className={`wb-filter-chip ${activeStatusFilter === 'disabled' ? 'is-active' : ''}`} aria-pressed={activeStatusFilter === 'disabled'} onClick={() => setStatusFilter('disabled')}>停用 {disabledEntries.length}</button>}
            </div>}
            </>} items={book.entries.length === 0 ? <div className="wb-empty-state wb-entry-list-empty">
              <span>这本书还没有条目。</span>
            </div> : visibleEntries.length === 0 ? <div className="wb-empty-state wb-entry-list-empty">
              <span>没有匹配的条目。</span>
              <button type="button" className="text-button" onClick={() => { setFilter(''); setStatusFilter('all') }}>清除筛选</button>
            </div> : visibleEntries.map((row) => {
                const selected = row.id === entryId
                return <ResourceItem
                  key={row.id}
                  type="button"
                  className={`wb-entry-nav-item ${selected ? 'is-selected' : ''} ${!row.enabled ? 'is-disabled' : ''}`}
                  aria-pressed={selected}
                  onClick={() => selectEntry(row.id)}
                >
                  <span className="wb-entry-nav-top">
                    <strong className="wb-entry-nav-title" title={row.name || '未命名条目'}>{row.name || '未命名条目'}</strong>
                    <span className="wb-entry-nav-badges">
                      {row.importInfo?.pending ? <span className="ui-pill is-warning">待处理</span>
                        : !row.enabled ? <span className="ui-pill is-muted">停用</span>
                          : row.constant ? <span className="ui-pill is-constant-subtle"><Pin size={9} aria-hidden="true" />常驻</span>
                            : <span className="ui-pill is-success">关键词</span>}
                    </span>
                  </span>
                  <span className="wb-entry-nav-meta">
                    <span className="truncate">{entrySummary(row)}</span>
                    {row.importInfo?.pending && !row.enabled && <span className="wb-entry-nav-dim">已停用</span>}
                  </span>
                </ResourceItem>
              })}>

          <div className="wb-entry-editor-column">
            {entry ? <section className="wb-entry-editor" aria-label="条目编辑" key={entry.id}>
              <div className="wb-editor-card">
                <div className="wb-editor-title-row">
                  <div className="wb-editor-title-field">
                    <label htmlFor={titleId}>条目标题</label>
                    <input id={titleId} ref={titleInput} maxLength={120} value={entry.name} placeholder="输入条目标题或备注"
                      onChange={(event) => replace({ name: event.target.value })} />
                  </div>
                  <label className={`check-label wb-enable-toggle ${entry.enabled ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={entry.enabled} onChange={(event) => replace({ enabled: event.target.checked })} />
                    <span>启用条目</span>
                  </label>
                </div>

                {review && <div className="wb-review wb-editor-review">
                  <p className="hint">这条资料暂不参与生成。采用后不再执行下列不兼容的酒馆规则。</p>
                  <WorldBookImportReview entry={entry} review={review} />
                  <div className="wb-review-actions">
                    <Button type="button" variant="secondary" disabled={review.blockers.length > 0} onClick={() => adopt([entry.id])}>采用当前设置</Button>
                    {showPending && <Button type="button" variant="quiet" onClick={() => pendingToggle.current?.focus()}>返回待处理列表</Button>}
                  </div>
                </div>}

                <div className="settings-textarea-field">
                  <div className="settings-textarea-head">
                    <label htmlFor={contentId}>正文</label>
                    <span className="hint">{entry.content.length} 字</span>
                  </div>
                  <textarea id={contentId} rows={6} value={entry.content} placeholder="条目触发后将注入到模型上下文中的世界设定或参考资料"
                    onChange={(event) => replace({ content: event.target.value })} />
                </div>

                <label className="check-label wb-inline-check">
                  <input type="checkbox" checked={entry.template} onChange={(event) => replace({ template: event.target.checked })} />
                  <span>展开宏（名称、随机、会话变量等，<code className="context-var-code">{`{{char}}`}</code> / <code className="context-var-code">{`{{user}}`}</code>）</span>
                </label>
              </div>

              <div className="wb-editor-card">
                <div className="wb-editor-card-head">
                  <h4>触发规则</h4>
                  <span className={`ui-pill ${entry.constant ? 'is-constant-subtle' : 'is-success'}`}>
                    {entry.constant ? <><Pin size={10} aria-hidden="true" />蓝灯 · 常驻</> : <><KeyRound size={10} aria-hidden="true" />绿灯 · 关键词</>}
                  </span>
                </div>
                <div className="wb-mode-field">
                  <span className="wb-field-label" id={activationLabelId}>激活方式</span>
                  <div className="wb-activation-switch" role="radiogroup" aria-labelledby={activationLabelId} onKeyDown={(event) => {
                    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
                    const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')]
                    const index = radios.indexOf(event.target as HTMLButtonElement)
                    if (index < 0 || !radios.length) return
                    event.preventDefault()
                    const next = radios[(index + 1) % radios.length]
                    next.focus()
                    replace({ constant: next.dataset.activation === 'constant' })
                  }}>
                    <button type="button" role="radio" aria-checked={!entry.constant} data-activation="keywords" tabIndex={!entry.constant ? 0 : -1}
                      className={`wb-mode-option ${!entry.constant ? 'is-active' : ''}`} onClick={() => replace({ constant: false })}>
                      <KeyRound size={13} aria-hidden="true" />关键词（绿灯）
                    </button>
                    <button type="button" role="radio" aria-checked={entry.constant} data-activation="constant" tabIndex={entry.constant ? 0 : -1}
                      className={`wb-mode-option ${entry.constant ? 'is-active' : ''}`} onClick={() => replace({ constant: true })}>
                      <Pin size={13} aria-hidden="true" />常驻（蓝灯）
                    </button>
                  </div>
                </div>
                {entry.constant ? <p className="wb-inline-hint">
                  <Pin size={13} aria-hidden="true" />
                  <span>常驻条目不检查关键词，只要条目已启用且正文非空就会参与生成。</span>
                </p> : <>
                  <div className="settings-field-grid">
                    <label>主关键词（每行一个）
                      <textarea rows={3} value={entry.keys.join('\n')} placeholder={'每行一个触发词\n例如：灰港'} onChange={(event) => replace({ keys: words(event.target.value) })} />
                    </label>
                    <label>副关键词（每行一个）
                      <textarea rows={3} value={entry.secondaryKeys.join('\n')} placeholder="可选的组合校验词" onChange={(event) => replace({ secondaryKeys: words(event.target.value) })} />
                    </label>
                    <label>副关键词条件
                      <select className="settings-choice" value={entry.logic} onChange={(event) => replace({ logic: event.target.value as WorldBookEntry['logic'] })}>
                        {keywordLogics.map((logic) => <option key={logic} value={logic}>{logics[logic]}</option>)}
                      </select>
                    </label>
                    <label>扫描消息条数
                      <input type="number" step="1" min="0" value={entry.scanDepth ?? ''} placeholder="跟随实体（填 0 关闭扫描）" onChange={(event) => {
                        if (!event.target.value) replace({ scanDepth: null })
                        else if (Number.isSafeInteger(event.target.valueAsNumber) && event.target.valueAsNumber >= 0) replace({ scanDepth: event.target.valueAsNumber })
                      }} />
                    </label>
                  </div>
                  <div className="wb-check-row">
                    <label className="check-label"><input type="checkbox" checked={entry.caseSensitive} onChange={(event) => replace({ caseSensitive: event.target.checked })} />区分大小写</label>
                    <label className="check-label"><input type="checkbox" checked={entry.wholeWords} onChange={(event) => replace({ wholeWords: event.target.checked })} />整词匹配</label>
                  </div>
                </>}
              </div>

              <div className="wb-editor-card">
                <div className="wb-editor-card-head">
                  <h4>注入位置与顺序</h4>
                </div>
                <div className={`wb-placement-grid ${entry.position === 'depth-user' || entry.position === 'depth-assistant' ? 'has-depth' : ''}`}>
                  <label>注入位置
                    <select className="settings-choice" value={entry.position} onChange={(event) => replace({ position: event.target.value as WorldBookEntry['position'] })}>
                      {worldBookPositions.map((position) => <option key={position} value={position}>{positions[position]}</option>)}
                    </select>
                  </label>
                  <label>插入顺序
                    <input type="number" step="1" value={entry.order} onChange={(event) => {
                      if (Number.isSafeInteger(event.target.valueAsNumber)) replace({ order: event.target.valueAsNumber })
                    }} />
                  </label>
                  {(entry.position === 'depth-user' || entry.position === 'depth-assistant') && <label>插入深度
                    <input type="number" step="1" min="0" value={entry.depth} onChange={(event) => {
                      if (Number.isSafeInteger(event.target.valueAsNumber) && event.target.valueAsNumber >= 0) replace({ depth: event.target.valueAsNumber })
                    }} />
                  </label>}
                </div>
              </div>

              <div className="wb-editor-footer">
                {entry.importInfo && <details className="wb-import-source">
                  <summary>查看原始导入设置</summary>
                  {!entry.importInfo.pending && entry.importInfo.warnings.length > 0 && <ul className="hint wb-import-source-warnings">
                    {entry.importInfo.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>}
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">{entry.importInfo.source}</pre>
                </details>}
                <button type="button" className="text-button danger-button wb-entry-delete" onClick={() => void deleteEntry()}>
                  <Trash2 size={13} aria-hidden="true" />删除条目
                </button>
              </div>
            </section> : <div className="wb-editor-empty">
              <BookOpen size={20} aria-hidden="true" />
              <h4>{book.entries.length ? '选择一条世界书条目' : '这本书还没有条目'}</h4>
              <p>{book.entries.length ? '从左侧条目列表点击任意一条即可编辑正文、触发关键词与注入位置。' : '点击上方「添加条目」创建第一条资料。'}</p>
            </div>}
          </div>
        </ResourceEditor>
      </> : <div className="wb-editor-empty">
        <BookOpen size={20} aria-hidden="true" />
        <h4>选择一本世界书</h4>
        <p>从上方列表选择一本世界书查看或维护条目，或点击「导入酒馆 JSON」「新建世界书」。</p>
      </div>}
    </>}
    {confirmDialog}
  </section>
}
