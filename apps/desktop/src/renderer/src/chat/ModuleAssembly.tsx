import { useState } from 'react'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { ModuleCatalog } from './ModuleCatalog'
import { assemblyBindings, ModuleForm, ModuleItemForm } from './ModuleForms'

export function ModuleOrderActions({ index, count, name, move }: {
  index: number; count: number; name: string; move: (offset: number) => void
}) {
  return <>
    <button type="button" className="icon-button" aria-label="上移实例" title={`上移${name}`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp size={16} aria-hidden="true" /></button>
    <button type="button" className="icon-button" aria-label="下移实例" title={`下移${name}`} disabled={index === count - 1} onClick={() => move(1)}><ArrowDown size={16} aria-hidden="true" /></button>
  </>
}

export function moveModule<T>(items: T[], index: number, offset: number): T[] {
  const next = [...items]
  ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
  return next
}

export function incompatibleModuleMessage(descriptor?: ModuleDescriptor): string {
  return `${descriptor ? '模块配置版本不兼容' : '模块不可用'}，原始配置已保留，请修正或移除此条目后保存。`
}

type ModuleItem = { moduleId: string; name: string; configVersion: number; config: Record<string, unknown>; enabled: boolean }
export function ModuleAssembly<T extends ModuleItem>({ items, modules, change, identity, create, persona }: {
  items: T[]; modules: ModuleDescriptor[]; change: (items: T[]) => void; identity: (item: T) => string
  create: (module: ModuleDescriptor) => T; persona?: { name: string }
}) {
  const [open, setOpen] = useState<string[]>([])
  const bindings = assemblyBindings(items.map((item) => ({ ...item, id: identity(item) })), modules, persona)
  const update = (id: string, patch: Partial<ModuleItem>) => change(items.map((item) => identity(item) === id ? { ...item, ...patch } : item))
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
          <ModuleOrderActions index={index} count={items.length} name={item.name} move={(offset) => change(moveModule(items, index, offset))} />
          <button type="button" className="icon-button" aria-label="移除实例" onClick={() => change(items.filter((value) => identity(value) !== id))}><Trash2 size={16} aria-hidden="true" /></button>
        </div>
        {!compatible && <p className="error-box">{incompatibleModuleMessage(descriptor)}</p>}
        {open.includes(id) && <div className="mt-3"><ModuleItemForm item={item} change={(patch) => update(id, patch)}>
          {compatible ? <ModuleForm descriptor={descriptor} config={item.config} change={(config) => update(id, { config })} bindings={bindings} enabled={item.enabled} /> : <pre>{JSON.stringify(item.config, null, 2)}</pre>}
        </ModuleItemForm></div>}
      </section>
    })}
    <ModuleCatalog items={items} modules={modules} add={(module) => {
      const item = create(module); change([...items, item]); setOpen([...open, identity(item)])
    }} />
    <p className="hint">名称模板预览使用此处模块与默认全局用户人设，实际请求以会话选择及覆盖为准。</p>
  </>
}
