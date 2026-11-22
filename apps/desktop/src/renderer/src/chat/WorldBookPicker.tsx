import { useState } from 'react'
import { BookOpen, Pin, Search } from 'lucide-react'
import type { WorldBook } from '@chatsupi/core/world-books'
import './world-books.css'

export function WorldBookPicker({ label, books, ids, change }: {
  label: string; books: WorldBook[]; ids: string[]; change: (ids: string[]) => void
}) {
  const [query, setQuery] = useState('')
  const byId = new Map(books.map((book, index) => [book.id, { book, index }]))
  const selection = new Set(ids)
  const ordered = [...ids, ...books.filter((book) => !selection.has(book.id)).map((book) => book.id)]
  const names = new Map<string, number>()
  for (const book of books) names.set(book.name, (names.get(book.name) ?? 0) + 1)
  const normalized = query.trim().toLowerCase()
  const visible = normalized
    ? ordered.filter((id) => {
      const found = byId.get(id)
      const text = found ? found.book.name : `已缺失的世界书 ${id.slice(0, 8)}`
      return text.toLowerCase().includes(normalized)
    })
    : ordered
  const hasMissing = ids.some((id) => !byId.has(id))
  const showSearch = ordered.length >= 6

  return <fieldset aria-label={label} className="wb-picker">
    <legend className="sr-only">{label}</legend>
    <div className="wb-picker-head">
      <span className="wb-picker-title">{label}</span>
      {ordered.length > 0 && <div className="wb-picker-meta">
        <span className="wb-pill is-mono">{hasMissing ? `已选 ${ids.length} 本` : `已选 ${ids.length} / ${books.length} 本`}</span>
        {ids.length > 0 && <button type="button" className="text-button wb-picker-clear" onClick={() => change([])}>清空</button>}
      </div>}
    </div>
    {showSearch && <label className="wb-picker-search">
      <Search size={13} aria-hidden="true" />
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="筛选世界书名称…"
        aria-label={`筛选${label}`}
      />
    </label>}
    {ordered.length === 0 ? <div className="wb-empty-state">
      <BookOpen size={14} aria-hidden="true" />
      <span>书库为空，可以先导入酒馆世界书。</span>
    </div> : visible.length === 0 ? <div className="wb-empty-state">
      <span>没有匹配「{query.trim()}」的世界书。</span>
      <button type="button" className="text-button" onClick={() => setQuery('')}>清除筛选</button>
    </div> : <div className="wb-picker-list">
      {visible.map((id) => {
        const checked = selection.has(id)
        const found = byId.get(id)
        const duplicate = found && (names.get(found.book.name) ?? 0) > 1 ? `库中第 ${found.index + 1} 本` : null
        const constantCount = found ? found.book.entries.filter((entry) => entry.enabled && entry.constant && !entry.importInfo?.pending).length : 0
        const pendingCount = found ? found.book.entries.filter((entry) => entry.importInfo?.pending).length : 0
        const title = found ? found.book.name : `已缺失的世界书（${id.slice(0, 8)}）`
        return <label key={id} className={`wb-picker-row ${checked ? 'is-selected' : ''} ${!found ? 'is-missing' : ''}`}>
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => change(event.target.checked ? [...ids, id] : ids.filter((selected) => selected !== id))}
          />
          <span className="wb-picker-row-main">
            <span className="wb-picker-name" title={title}>{title}</span>
            {duplicate && <span className="wb-pill is-muted">{duplicate}</span>}
          </span>
          <span className="wb-picker-badges">
            {found ? <>
              <span className="wb-pill is-mono">{found.book.entries.length} 条</span>
              {constantCount > 0 && <span className="wb-pill is-constant-subtle is-mono"><Pin size={10} aria-hidden="true" />{constantCount}</span>}
              {pendingCount > 0 && <span className="wb-pill is-warning is-mono">{pendingCount} 待处理</span>}
            </> : <span className="wb-pill is-danger">已缺失</span>}
          </span>
        </label>
      })}
    </div>}
  </fieldset>
}
