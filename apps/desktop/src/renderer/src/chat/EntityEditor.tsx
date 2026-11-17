import { useState } from 'react'
import type { ChatCommand, ChatState, Entity, ModuleInstance } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { ModuleAssembly } from './ModuleAssembly'
import { EntityAppearanceEditor } from './Appearance'

export function EntityEditor({ entity, state, save, close }: {
  entity: Entity; state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [name, setName] = useState(entity.name)
  const [instances, setInstances] = useState<ModuleInstance[]>(structuredClone(entity.instances))
  const [appearance, setAppearance] = useState(entity.appearance ?? { avatar: null, cover: null })
  const [importing, setImporting] = useState(false)
  const [presetName, setPresetName] = useState<string | null>(null)
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const appearanceChanged = JSON.stringify(appearance) !== JSON.stringify(entity.appearance ?? { avatar: null, cover: null })
  const dirty = name !== entity.name || JSON.stringify(instances) !== JSON.stringify(entity.instances) || appearanceChanged
  const cancel = () => { if (!busy && !importing && (!dirty || confirm('尚有未保存的实体修改，确认放弃？'))) close() }
  const submit = async () => {
    const removed = entity.instances.filter((item) => !instances.some((next) => next.instanceId === item.instanceId))
    const affected = state.sessions.filter((session) => session.entityId === entity.id)
    if (removed.length && !confirm(`将移除 ${removed.map((item) => item.name).join('、')}。检查该实体的 ${affected.length} 个会话（${affected.map((item) => item.title).join('、') || '无'}），清理对应实例的引用与覆盖，保留消息和历史请求。确认？`)) return
    setBusy(true); setError('')
    try {
      await save({ type: 'entity.save', id: entity.id, revision: entity.revision, name, instances, ...(appearanceChanged ? { appearance } : {}),
        confirmedRemovedIds: removed.map((item) => item.instanceId), confirmedSessionIds: affected.map((item) => item.id) })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  const savePreset = async () => {
    if (!presetName?.trim()) return
    setBusy(true); setError('')
    try { await save({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name: presetName, description: '' }); setNotice('已另存为全局预设，可在“预设库”中编辑。'); setPresetName(null) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '另存失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={`${entity.name} · 实体设置`} className="entity-settings-dialog" onClose={cancel}>
    <p className="hint mb-4">修改实体默认配置。已有会话的显式覆盖与排序不变，新增实例须在旧会话中手动纳入。</p>
    {error && <p role="alert" className="error-box">{error}</p>}{notice && <p role="status">{notice}</p>}
    <fieldset disabled={busy || importing} className="entity-editor-content">
      <section className="entity-settings-section" aria-label="名称与外观">
        <h3>名称与外观</h3>
        <label>实体名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <EntityAppearanceEditor value={appearance} change={setAppearance} importing={setImporting} />
      </section>
      <section className="entity-settings-section" aria-label="模块装配">
      <ModuleAssembly items={instances} change={setInstances} modules={state.modules} identity={(item) => item.instanceId}
        persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)}
        create={(module) => ({ instanceId: crypto.randomUUID(), moduleId: module.moduleId, name: module.name, configVersion: module.configVersion, enabled: true, config: structuredClone(module.defaultConfig) })} />
      </section>
      <section aria-label="另存为预设" className="grid gap-3">
      <h3 className="text-sm font-semibold">另存为预设</h3>
      <p className="hint">复用已保存的实体配置，不包含会话设置、消息或授权。</p>
      <div><Button className="secondary-button" disabled={dirty} onClick={() => setPresetName(entity.name)}>已保存实体另存为预设</Button></div>
      {dirty && <p className="hint">另存为预设前请先保存实体。</p>}
      {presetName !== null && <section className="editor-card"><label>另存预设名称<input maxLength={120} value={presetName} onChange={(event) => setPresetName(event.target.value)} /></label><p className="hint my-3">只复制已保存的实体配置，不包含会话数据或授权。</p><Button disabled={dirty || !presetName.trim()} onClick={() => void savePreset()}>确认另存预设</Button></section>}
      </section>
      <div className="entity-editor-actions"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存实体</Button></div>
    </fieldset>
  </Dialog>
}
