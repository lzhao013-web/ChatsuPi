import { useId, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, ChevronDown, Search, Upload } from 'lucide-react'
import type { WorldBook } from '@chatsupi/core/world-books'
import { ResourceAction, ResourceAdd } from '../../components/ui/settings'

const title = (book: WorldBook) => book.name.trim() || '未命名世界书'

export function BookActions({ create, importFiles }: { create: () => void; importFiles: () => void }) {
  return <div className="wb-book-actions">
    <ResourceAdd onClick={create}>新建世界书</ResourceAdd>
    <ResourceAction icon={<Upload size={14} aria-hidden="true" />} onClick={importFiles}>导入酒馆 JSON</ResourceAction>
  </div>
}

export function WorldBookSwitcher({ books, current, recent, select, create, importFiles }: {
  books: WorldBook[]; current: WorldBook; recent: string[]; select: (id: string) => void; create: () => void; importFiles: () => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const close = () => {
    panel.current!.hidePopover()
    trigger.current!.focus({ preventScroll: true })
  }
  const names = useMemo(() => {
    const counts = new Map<string, number>()
    for (const book of books) counts.set(title(book), (counts.get(title(book)) ?? 0) + 1)
    return books.map((book, index) => ({
      book, duplicate: counts.get(title(book))! > 1 ? `库中第 ${index + 1} 本` : '',
    }))
  }, [books])
  const currentLabel = [title(current), names[books.indexOf(current)].duplicate].filter(Boolean).join(' · ')
  const search = query.trim().toLocaleLowerCase()
  const options = useMemo(() => open ? names.map(({ book, duplicate }) => ({
    book, duplicate, searchText: `${title(book)} ${duplicate}`.toLocaleLowerCase(),
    pending: book.entries.filter(entry => entry.importInfo?.pending).length,
  })) : [], [names, open])
  const lastUsed = !search && books.length > 5 ? recent : []
  const recentBooks = options.filter(({ book }) => lastUsed.includes(book.id))
    .sort((a, b) => lastUsed.indexOf(a.book.id) - lastUsed.indexOf(b.book.id))
  const visible = options.filter(({ book, searchText }) => !lastUsed.includes(book.id) && searchText.includes(search))
  const first = recentBooks[0] ?? visible[0]
  const row = ({ book, duplicate, pending }: typeof options[number]) => {
    return <button key={book.id} type="button" tabIndex={book === first.book ? 0 : -1}
      aria-current={book === current || undefined} onClick={() => { close(); select(book.id) }}>
      <span className="wb-book-label"><span className="truncate" title={title(book)}>{title(book)}</span>
        {duplicate && <small>{duplicate}</small>}</span>
      {!!pending && <span className="ui-pill is-warning">{pending} 待处理</span>}
      <small>{book.entries.length} 条</small>
      {book === current && <Check size={15} aria-hidden="true" />}
    </button>
  }
  return <>
    <button type="button" ref={trigger} className="wb-book-trigger" popoverTarget={id} aria-controls={id} aria-expanded={open}
      aria-haspopup="dialog" aria-label={`切换世界书：${currentLabel}`} title={currentLabel}>
      <BookOpen size={16} aria-hidden="true" /><span className="truncate">{currentLabel}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={id} ref={panel} role="dialog" aria-label="选择世界书" className="wb-book-popover" popover="auto"
      onToggle={event => {
        const opened = event.newState === 'open'
        setOpen(opened)
        if (opened) event.currentTarget.querySelector('input')!.focus({ preventScroll: true })
        else setQuery('')
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) event.currentTarget.hidePopover()
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); close(); return }
        const fromSearch = event.target instanceof HTMLInputElement
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && !(fromSearch && event.key === 'Enter')) return
        event.preventDefault()
        const buttons = [...results.current!.querySelectorAll('button')]
        if (!buttons.length) return
        if (event.key === 'Enter') { buttons[0].click(); return }
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'ArrowDown') buttons[(index + 1) % buttons.length].focus()
        else if (index === 0) event.currentTarget.querySelector('input')!.focus()
        else buttons[index < 0 ? buttons.length - 1 : index - 1].focus()
      }}>
      <label className="ui-search"><Search size={15} aria-hidden="true" />
        <input type="search" aria-label="搜索世界书" placeholder="搜索世界书…" value={query} onChange={event => {
          results.current!.scrollTop = 0
          setQuery(event.target.value)
        }} />
      </label>
      <div ref={results} className="wb-book-results" role="group" aria-label="世界书搜索结果" aria-description="用上下方向键选择，按回车切换">
        {!!recentBooks.length && <div role="group" aria-label="最近使用"><h4>最近使用</h4>{recentBooks.map(row)}</div>}
        <h4>{search ? '搜索结果' : lastUsed.length ? '其他世界书' : '全部世界书'} · {visible.length}</h4>
        {visible.map(row)}
        {!visible.length && <p className="hint">没有匹配的世界书</p>}
      </div>
      <BookActions create={() => { close(); create() }} importFiles={() => { close(); importFiles() }} />
    </div>
  </>
}
