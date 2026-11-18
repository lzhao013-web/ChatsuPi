import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'

export function searchModules(modules: ModuleDescriptor[], query: string): ModuleDescriptor[] {
  const words = query.toLowerCase().trim().split(/\s+/)
  return modules.filter(({ name, description, moduleId }) => {
    const text = `${name} ${description} ${moduleId}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

export function ModuleCatalog({ items, modules, add }: {
  items: { moduleId: string }[]; modules: ModuleDescriptor[]; add: (module: ModuleDescriptor) => void
}) {
  const [search, setSearch] = useState('')
  const available = searchModules(modules, search)
  return <section aria-label="模块目录" className="editor-card">
    <label>搜索模块<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称、说明或模块 ID" /></label>
    {(['content', 'tools'] as const).map((category) => <div key={category} className="mt-4"><h3 className="text-sm font-semibold">{category === 'content' ? '内容模块' : '工具模块'}</h3>
      {available.filter((module) => module.category === category).map((module) => {
        const count = items.filter((item) => item.moduleId === module.moduleId).length
        return <div key={module.moduleId} data-testid="module-catalog-item" className="flex items-center gap-3 border-b border-border py-3"><div className="min-w-0 flex-1"><strong className="text-sm">{module.name}</strong><p className="hint">{module.description}</p><p className="hint">{module.repeatable ? '可重复装配' : '最多一份'} · 已添加 {count} · v{module.version}</p></div>
          <Button type="button" className="secondary-button" aria-label={`添加${module.name}`} disabled={!module.repeatable && count > 0} onClick={() => add(module)}><Plus size={15} aria-hidden="true" />{count && module.repeatable ? '再添加' : '添加'}</Button></div>
      })}</div>)}
    {!available.length && <p className="hint mt-3">没有匹配的模块。</p>}
  </section>
}
