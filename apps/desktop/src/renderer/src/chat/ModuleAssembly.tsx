import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { assemblyBindings, ModuleForm } from './ModuleForms'

type ModuleItem = { moduleId: string; name: string; configVersion: number; config: Record<string, unknown>; enabled: boolean }
export function ModuleAssembly<T extends ModuleItem>({ items, modules, change, identity, create, persona }: {
  items: T[]; modules: ModuleDescriptor[]; change: (items: T[]) => void; identity: (item: T) => string
  create: (module: ModuleDescriptor) => T; persona?: { name: string }
}) {
  const [search, setSearch] = useState(''), [open, setOpen] = useState<string[]>([])
  const bindings = assemblyBindings(items.map((item) => ({ ...item, id: identity(item) })), modules, persona)
  const update = (id: string, patch: Partial<ModuleItem>) => change(items.map((item) => identity(item) === id ? { ...item, ...patch } : item))
  const move = (index: number, offset: number) => { const next = [...items]; [next[index], next[index + offset]] = [next[index + offset], next[index]]; change(next) }
  const available = modules.filter((module) => `${module.name} ${module.description} ${module.moduleId}`.toLowerCase().includes(search.toLowerCase()))
  return <>
    <h3 className="font-semibold">已装配模块 · {items.length}</h3>
    {!items.length && <p className="hint">尚无模块，从下方目录添加。空白实体仍可以直接聊天。</p>}
    {items.map((item, index) => {
      const id = identity(item), descriptor = modules.find((module) => module.moduleId === item.moduleId)
      const compatible = descriptor && descriptor.configVersion === item.configVersion
      return <section data-testid="module-instance" key={id} className="editor-card">
        <div className="flex items-center gap-2"><button className="text-button min-w-0 flex-1 break-all text-left" aria-expanded={open.includes(id)} aria-label={`配置${item.name}`} onClick={() => setOpen(open.includes(id) ? open.filter((value) => value !== id) : [...open, id])}>
          {item.name} · {descriptor?.name ?? item.moduleId} · {item.enabled ? '默认启用' : '默认停用'}
        </button>
          <button className="icon-button" aria-label="上移实例" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
          <button className="icon-button" aria-label="下移实例" disabled={index === items.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
          <button className="icon-button" aria-label="移除实例" onClick={() => change(items.filter((value) => identity(value) !== id))}><Trash2 size={16} /></button>
        </div>
        {!compatible && <p className="error-box">{descriptor ? '模块配置版本不兼容' : '模块不可用'}，原始配置已保留，请修正或移除此条目后保存。</p>}
        {open.includes(id) && <div className="mt-3"><label>实例名称<input maxLength={120} value={item.name} onChange={(event) => update(id, { name: event.target.value })} /></label>
          {compatible ? <ModuleForm descriptor={descriptor} config={item.config} change={(config) => update(id, { config })} bindings={bindings} enabled={item.enabled} /> : <pre>{JSON.stringify(item.config, null, 2)}</pre>}
          <label className="check-label mt-3"><input type="checkbox" checked={item.enabled} onChange={(event) => update(id, { enabled: event.target.checked })} />默认启用</label>
        </div>}
      </section>
    })}
    <section aria-label="模块目录" className="editor-card">
      <label>搜索模块<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称、说明或模块 ID" /></label>
      {(['content', 'tools'] as const).map((category) => <div key={category} className="mt-4"><h3 className="text-sm font-semibold">{category === 'content' ? '内容模块' : '工具模块'}</h3>
        {available.filter((module) => module.category === category).map((module) => {
          const count = items.filter((item) => item.moduleId === module.moduleId).length
          return <div key={module.moduleId} data-testid="module-catalog-item" className="flex items-center gap-3 border-b border-purple-100 py-3"><div className="min-w-0 flex-1"><strong className="text-sm">{module.name}</strong><p className="hint">{module.description}</p><p className="hint">{module.repeatable ? '可重复装配' : '最多一份'} · 已添加 {count} · v{module.version}</p></div>
            <Button className="secondary-button" aria-label={`添加${module.name}`} disabled={items.length >= 64 || (!module.repeatable && count > 0)} onClick={() => {
              const item = create(module); change([...items, item]); setOpen([...open, identity(item)])
            }}><Plus size={15} />{count && module.repeatable ? '再添加' : '添加'}</Button></div>
        })}</div>)}
      {!available.length && <p className="hint mt-3">没有匹配的模块。</p>}
    </section>
    <p className="hint">名称模板预览使用此处模块与默认全局用户人设，实际请求以会话选择及覆盖为准。最多装配 64 个模块实例。</p>
  </>
}
