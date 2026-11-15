import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { ChatCommand, ChatState, Entity, ModuleInstance } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

import { entityBindings, moduleForms as forms } from './ModuleForms'

export function EntityEditor({ entity, state, save, close }: {
  entity: Entity; state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [name, setName] = useState(entity.name)
  const [instances, setInstances] = useState<ModuleInstance[]>(structuredClone(entity.instances))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const bindings = entityBindings(instances)
  const dirty = name !== entity.name || JSON.stringify(instances) !== JSON.stringify(entity.instances)
  const cancel = () => { if (!dirty || confirm('尚有未保存的实体修改，确认放弃？')) close() }
  const update = (id: string, change: Partial<ModuleInstance>) => setInstances((current) => current.map((item) => item.instanceId === id ? { ...item, ...change } : item))
  const move = (index: number, offset: number) => setInstances((current) => {
    const next = [...current]; [next[index], next[index + offset]] = [next[index + offset], next[index]]; return next
  })
  const submit = async () => {
    const removed = entity.instances.filter((item) => !instances.some((next) => next.instanceId === item.instanceId))
    const affected = state.sessions.filter((session) => session.entityId === entity.id)
    if (removed.length && !confirm(`将移除 ${removed.map((item) => item.name).join('、')}。检查该实体的 ${affected.length} 个会话（${affected.map((item) => item.title).join('、') || '无'}），清理对应实例的引用与覆盖，保留消息和历史请求。确认？`)) return
    setBusy(true); setError('')
    try {
      await save({ type: 'entity.save', id: entity.id, revision: entity.revision, name, instances,
        confirmedRemovedIds: removed.map((item) => item.instanceId), confirmedSessionIds: affected.map((item) => item.id) })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title="实体与模块配置" onClose={cancel}>
    <p className="hint mb-4">修改实体默认配置。已有会话的显式覆盖与排序不变，新增实例须在旧会话中手动纳入。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label>实体名称<input value={name} onChange={(event) => setName(event.target.value)} /></label>
      {instances.map((instance, index) => {
        const Form = forms[instance.moduleId]?.Form
        return <section key={instance.instanceId} data-testid="module-instance" className="editor-card">
        <div className="mb-3 flex items-center justify-between gap-2"><strong className="text-sm">{state.modules.find((module) => module.moduleId === instance.moduleId)?.name ?? instance.moduleId}</strong>
          <div className="flex gap-1">
            <button className="icon-button" aria-label="上移实例" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
            <button className="icon-button" aria-label="下移实例" disabled={index === instances.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
            <button className="icon-button" aria-label="移除实例" onClick={() => setInstances((items) => items.filter((item) => item.instanceId !== instance.instanceId))}><Trash2 size={16} /></button>
          </div></div>
        <label>实例名称<input value={instance.name} onChange={(event) => update(instance.instanceId, { name: event.target.value })} /></label>
        {Form ? <Form config={instance.config} change={(config) => update(instance.instanceId, { config })} bindings={bindings} enabled={instance.enabled} />
          : <p className="error-box">未注册此模块的配置表单，配置仍然保留。</p>}
        <label className="check-label mt-3"><input type="checkbox" checked={instance.enabled} onChange={(event) => update(instance.instanceId, { enabled: event.target.checked })} />默认启用</label>
      </section>})}
      <div className="flex flex-wrap gap-2">{state.modules.map((module) => <Button className="secondary-button" key={module.moduleId}
        disabled={!forms[module.moduleId] || (!module.repeatable && instances.some((item) => item.moduleId === module.moduleId))}
        onClick={() => setInstances((items) => [...items, { instanceId: crypto.randomUUID(), moduleId: module.moduleId, name: module.name, enabled: true, configVersion: module.configVersion, config: forms[module.moduleId].create() }])}>
        <Plus size={15} />添加{module.name}</Button>)}</div>
      <p className="hint">角色与用户人设各最多一份，可与多份指令和资料共同装配。模板预览使用当前表单的实例名称，实际请求以会话覆盖与模板开关为准。</p>
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存实体</Button></div>
    </fieldset>
  </Dialog>
}
