import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatState, Entity, ModuleInstance } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { EntityAppearanceEditor } from './Appearance'
import { ModuleAssembly } from './ModuleAssembly'
import { ModulePicker } from './ModuleCatalog'
import './module-editor.css'

type View = 'modules' | 'basic' | 'catalog' | 'save-preset'

export function EntityEditor({ entity, state, save, close }: {
  entity: Entity; state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [view, setView] = useState<View>('modules')
  const [selectedId, setSelectedId] = useState<string | null>(entity.instances[0]?.instanceId ?? null)
  const [name, setName] = useState(entity.name)
  const [instances, setInstances] = useState<ModuleInstance[]>(structuredClone(entity.instances))
  const [appearance, setAppearance] = useState(entity.appearance ?? { avatar: null, cover: null })
  const [importing, setImporting] = useState(false)
  const [presetName, setPresetName] = useState(entity.name)
  const [presetDescription, setPresetDescription] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const returnFocus = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const presetNameInput = useRef<HTMLInputElement>(null)
  const scopeId = useId()
  const { ask, confirmDialog } = useConfirm()

  const appearanceChanged = JSON.stringify(appearance) !== JSON.stringify(entity.appearance ?? { avatar: null, cover: null })
  const dirty = name !== entity.name || JSON.stringify(instances) !== JSON.stringify(entity.instances) || appearanceChanged
  const disabled = busy || importing
  const displayName = name.trim() || entity.name

  useLayoutEffect(() => {
    if (view === 'basic') nameInput.current?.focus()
    if (view === 'save-preset') {
      presetNameInput.current?.focus()
      presetNameInput.current?.select()
    }
    if (view === 'modules') {
      returnFocus.current?.focus({ preventScroll: true })
      returnFocus.current = null
    }
  }, [view])

  const open = (next: Exclude<View, 'modules'>, trigger: HTMLButtonElement) => {
    returnFocus.current = trigger
    setError('')
    if (next === 'save-preset') {
      setPresetName(entity.name)
      setPresetDescription('')
    }
    setView(next)
  }
  const backToModules = () => { setError(''); setView('modules') }

  const addModule = (module: ModuleDescriptor) => {
    const instanceId = crypto.randomUUID()
    setInstances((current) => [...current, {
      instanceId, moduleId: module.moduleId, name: module.name, configVersion: module.configVersion,
      enabled: true, config: structuredClone(module.defaultConfig),
    }])
    returnFocus.current = null
    setSelectedId(instanceId)
    backToModules()
  }

  const cancel = async () => {
    if (disabled) return
    if (!dirty || await ask({
      title: '放弃未保存的修改？',
      description: '实体设置尚有未保存的修改，关闭后将不会保留。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
    })) close()
  }

  const submit = async () => {
    if (!name.trim()) return
    const removed = entity.instances.filter((item) => !instances.some((next) => next.instanceId === item.instanceId))
    const affected = state.sessions.filter((session) => session.entityId === entity.id)
    if (removed.length && !await ask({
      title: '确认移除模块实例？',
      description: `将移除：${removed.map((item) => item.name).join('、')}。`,
      impact: affected.length ? `将清理该实例在以下 ${affected.length} 个会话中的引用、覆盖与工具授权：` : '此实体当前没有关联会话。',
      impactListLabel: '受影响会话',
      impactItems: affected.map((item) => item.title),
      impactFooter: affected.length ? '会话内的消息、执行记录和历史请求仍保留。' : undefined,
      confirmLabel: '确认移除并保存',
      destructiveIcon: true,
    })) return
    setBusy(true); setError('')
    try {
      await save({
        type: 'entity.save', id: entity.id, revision: entity.revision, name, instances,
        ...(appearanceChanged ? { appearance } : {}),
        confirmedRemovedIds: removed.map((item) => item.instanceId),
        confirmedSessionIds: affected.map((item) => item.id),
      })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }

  const savePreset = async () => {
    if (!presetName.trim()) return
    setBusy(true); setError('')
    try {
      await save({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name: presetName, description: presetDescription })
      setNotice('已另存为全局预设，可在“预设库”中编辑。')
      setView('modules')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '另存失败') }
    finally { setBusy(false) }
  }

  const title = view === 'catalog' ? '添加模块'
    : view === 'basic' ? `基本信息：${displayName}`
      : view === 'save-preset' ? `另存为预设：${entity.name}`
        : `${entity.name} · 实体设置`

  return <>
    <Dialog title={title} bare className="module-editor-dialog" descriptionId={view === 'modules' ? scopeId : undefined}
      closeLabel={view === 'modules' ? '关闭编辑器' : '返回模块装配'} onClose={() => {
        if (disabled) return
        if (view === 'modules') void cancel(); else backToModules()
      }}>
      <fieldset disabled={disabled} className="module-editor-form">
        <div className="module-editor-main" hidden={view !== 'modules'}>
          <div className="module-editor-scope">
            <p id={scopeId} className="hint">修改实体默认配置。已有会话的显式覆盖与排序不变，新增实例须在旧会话中手动纳入。</p>
            <Button type="button" variant="quiet" onClick={(event) => open('basic', event.currentTarget)}>基本信息</Button>
          </div>
          <ModuleAssembly items={instances} identity={(item) => item.instanceId} modules={state.modules} selectedId={selectedId} select={setSelectedId}
            change={setInstances} openCatalog={(trigger) => open('catalog', trigger)}
            persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)} mode="entity" />
        </div>
        {view === 'catalog' && <ModulePicker items={instances} modules={state.modules} add={addModule} />}
        {view === 'basic' && <section className="module-editor-basic" aria-label="名称与外观">
          <div className="module-editor-identity">
            <label>实体名称<input ref={nameInput} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
            {!name.trim() && <p className="hint">请填写实体名称后再保存。</p>}
          </div>
          <EntityAppearanceEditor value={appearance} change={setAppearance} importing={setImporting} />
        </section>}
        {view === 'save-preset' && <section className="module-editor-basic" aria-label="另存为预设">
          <p className="hint mb-4">只复制已保存的实体配置（模块组合与头像），不包含会话设置、消息、上下文覆盖或工具授权。</p>
          <div className="module-editor-identity">
            <label>另存预设名称<input ref={presetNameInput} maxLength={120} value={presetName} onChange={(event) => setPresetName(event.target.value)} /></label>
            <label>预设说明（可选）<textarea maxLength={2000} placeholder="简要说明此预设的适用场景" value={presetDescription} onChange={(event) => setPresetDescription(event.target.value)} /></label>
          </div>
        </section>}
        <footer className="module-editor-footer">
          {view !== 'catalog' && error && <p role="alert" className="error-box">{error}</p>}
          {view === 'modules' && notice && <p role="status" className="settings-notice">{notice}</p>}
          <div className="module-editor-footer-bar">
            {view === 'catalog' ? <Button type="button" variant="secondary" onClick={backToModules}>取消选择</Button>
              : view === 'save-preset' ? <>
                <Button type="button" variant="quiet" onClick={backToModules}>返回模块</Button>
                <Button type="button" disabled={dirty || !presetName.trim()} onClick={() => void savePreset()}>{busy ? '正在另存…' : '确认另存预设'}</Button>
              </> : <>
                <div className="module-editor-footer-group">
                  {view === 'basic'
                    ? <Button type="button" variant="quiet" onClick={backToModules}>返回模块</Button>
                    : <>
                      <Button type="button" variant="quiet" disabled={dirty} title={dirty ? '另存为预设前请先保存实体' : '复用已保存的实体配置另存为全局预设'} onClick={(event) => open('save-preset', event.currentTarget)}>另存为预设</Button>
                      {dirty && <span className="hint">保存实体后可另存</span>}
                    </>}
                </div>
                <div className="module-editor-footer-group">
                  <Button type="button" variant="secondary" onClick={() => void cancel()}>取消</Button>
                  <Button type="button" disabled={!name.trim()} onClick={() => void submit()}>{busy ? '正在保存…' : '保存实体'}</Button>
                </div>
              </>}
          </div>
        </footer>
      </fieldset>
    </Dialog>
    {confirmDialog}
  </>
}
