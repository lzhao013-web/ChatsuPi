import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Plus, Search } from 'lucide-react'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { searchModules } from './ModuleCatalog'

const categories = [ ['all', '全部'], ['content', '内容'], ['tools', '工具'] ] as const

export function PresetModulePicker({ items, modules, add }: {
  items: { moduleId: string }[]; modules: ModuleDescriptor[]; add: (module: ModuleDescriptor) => void
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<(typeof categories)[number][0]>('all')
  const search = useRef<HTMLInputElement>(null), results = useRef<HTMLDivElement>(null)
  const visible = searchModules(modules, query).filter((module) => category === 'all' || module.category === category)
  const counts = new Map<string, number>()
  for (const { moduleId } of items) counts.set(moduleId, (counts.get(moduleId) ?? 0) + 1)
  useLayoutEffect(() => { search.current?.focus() }, [])
  useLayoutEffect(() => { results.current!.scrollTop = 0 }, [query, category])

  return <section className="preset-module-picker" aria-label="模块目录">
    <div className="preset-picker-controls">
      <label className="preset-picker-search"><Search size={17} aria-hidden="true" />
        <input ref={search} type="search" aria-label="搜索模块" placeholder="按名称或用途搜索" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="preset-picker-filter">
        <div className="preset-picker-categories" role="group" aria-label="模块分类">
          {categories.map(([id, label]) => <button key={id} type="button" aria-pressed={category === id} onClick={() => setCategory(id)}>{label}</button>)}
        </div>
        <p className="hint" role="status">{visible.length} 个模块</p>
      </div>
    </div>
    <div ref={results} className="preset-picker-results" role="region" aria-label="模块搜索结果" tabIndex={0}>
      {visible.length === 0 && <p className="hint preset-picker-empty">没有匹配的模块。试试更短的关键词，或切换分类。</p>}
      {visible.map((module) => {
        const count = counts.get(module.moduleId) ?? 0
        const unavailable = !module.repeatable && count > 0
        return <div key={module.moduleId} data-testid="module-catalog-item" className="preset-picker-row">
          <div className="preset-picker-copy">
            <details><summary aria-label={`${module.name}详情`}><strong>{module.name}</strong><ChevronDown size={13} aria-hidden="true" /></summary>
              <p className="hint">版本 {module.version} · {module.repeatable ? '可添加多份' : '只能添加一份'}</p>
            </details>
            <p className="hint">{module.description}</p>
            {module.repeatable && count > 0 && <p className="hint preset-picker-added">已添加 {count} 份</p>}
          </div>
          <Button type="button" className="secondary-button preset-picker-add" aria-label={`添加${module.name}`} disabled={unavailable} onClick={() => add(module)}>
            {!unavailable && <Plus size={14} aria-hidden="true" />}{unavailable ? '已添加' : count ? '再添加' : '添加'}
          </Button>
        </div>
      })}
    </div>
  </section>
}
