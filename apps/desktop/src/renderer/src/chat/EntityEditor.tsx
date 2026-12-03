import { SettingsSection } from '../components/ui/settings'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatState, Entity, ModuleInstance } from '@chatsupi/core/chat-contracts'
import { resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ModuleStart, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ImageLibrary } from './IllustrationFields'
import { EntityAppearanceEditor } from './Appearance'
import { ReplyDisplayField } from './ReplyDisplayField'
import type { StoreCharacter } from './CharacterSource'
import { ModuleAssembly } from './ModuleAssembly'
import { GlobalSettings } from './GlobalSettings'
import { ModulePicker } from './ModuleCatalog'
import { ModuleEditorTabs, type ModuleEditorTab } from './ModuleEditorTabs'
import './module-editor.css'

type View = ModuleEditorTab | 'catalog' | 'save-preset'

export function EntityEditor({ entity, state, save, close }: {
  entity: Entity; state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [manage, setManage] = useState<'module:world-books' | 'module:character-speech' | 'module:status-panel' | null>(null)
  const [view, setView] = useState<View>('modules')
  const [selectedId, setSelectedId] = useState<string | null>(entity.instances[0]?.instanceId ?? null)
  const [name, setName] = useState(entity.name)
  const savedDisplayMode = resolveReplyDisplayMode(entity.replyDisplayMode)
  const [replyDisplayMode, setReplyDisplayMode] = useState(savedDisplayMode)
  const [instances, setInstances] = useState<ModuleInstance[]>(structuredClone(entity.instances))
  const [imageLibrary, setLibrary] = useState(entity.imageLibrary ?? [])
  const libraryChanged = JSON.stringify(imageLibrary) !== JSON.stringify(entity.imageLibrary ?? [])
  const [appearance, setAppearance] = useState(entity.appearance ?? { avatar: null, cover: null })
  const [presetName, setPresetName] = useState(entity.name)
  const [presetDescription, setPresetDescription] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const returnFocus = useRef<HTMLButtonElement | 'save-preset' | null>(null)
  const savePresetTrigger = useRef<HTMLButtonElement>(null)
  const presetReturnTab = useRef<ModuleEditorTab>('modules')
  const nameInput = useRef<HTMLInputElement>(null)
  const presetNameInput = useRef<HTMLInputElement>(null)
  const focusNameOnOpen = useRef(false)
  const [validateName, setValidateName] = useState(false)
  const editorId = useId()
  const nameErrorId = `${editorId}-name-error`
  const { ask, confirmDialog } = useConfirm()

  const appearanceChanged = JSON.stringify(appearance) !== JSON.stringify(entity.appearance ?? { avatar: null, cover: null })
  const dirty = libraryChanged || replyDisplayMode !== savedDisplayMode || name !== entity.name || JSON.stringify(instances) !== JSON.stringify(entity.instances) || appearanceChanged
  const disabled = busy
  const nameInvalid = validateName && !name.trim()
  const editing = view === 'basic' || view === 'modules'

  useLayoutEffect(() => {
    if (view === 'save-preset') {
      presetNameInput.current?.focus()
      presetNameInput.current?.select()
    }
    if (editing) {
      if (view === 'basic' && focusNameOnOpen.current) {
        focusNameOnOpen.current = false
        nameInput.current?.focus()
      } else {
        const target = returnFocus.current === 'save-preset' ? savePresetTrigger.current : returnFocus.current
        target?.focus({ preventScroll: true })
      }
      returnFocus.current = null
    }
  }, [view, editing])

  const openCatalog = (trigger: HTMLButtonElement) => {
    returnFocus.current = trigger
    setError('')
    setView('catalog')
  }
  const openSavePreset = (tab: ModuleEditorTab) => {
    returnFocus.current = 'save-preset'
    presetReturnTab.current = tab
    setError(''); setNotice('')
    setPresetName(entity.name)
    setPresetDescription('')
    setView('save-preset')
  }
  const backToModules = () => { setError(''); setView('modules') }
  const backFromSavePreset = () => { setError(''); setView(presetReturnTab.current) }

  const addModule = (module: ModuleDescriptor, start?: ModuleStart) => {
    const instanceId = crypto.randomUUID()
    setInstances((current) => [...current, {
      instanceId, moduleId: module.moduleId, name: start?.name ?? module.name, configVersion: module.configVersion,
      enabled: true, config: structuredClone(start?.config ?? module.defaultConfig),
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
    if (!name.trim()) {
      setValidateName(true)
      if (view === 'basic') nameInput.current?.focus()
      else { focusNameOnOpen.current = true; setView('basic') }
      return
    }
    const removed = entity.instances.filter((item) => !instances.some((next) => next.instanceId === item.instanceId))
    const affected = state.sessions.filter((session) => session.contextOwnerIds.includes(entity.id))
    if (removed.length && !await ask({
      title: '确认移除模块实例？',
      description: `将移除：${removed.map((item) => item.name).join('、')}。`,
      impact: affected.length ? `将清理该实例在以下 ${affected.length} 个会话中的引用、覆盖与工具授权：` : '此实体当前没有关联会话。',
      ...(removed.some((item) => state.modules.find((module) => module.moduleId === item.moduleId)?.fields.some((field) => field.kind === 'memory-entries')) ? { warning: '这些记忆本的动态条目（包括跨会话共享条目）将被删除，重新装配不会恢复。' } : {}),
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
        ...(libraryChanged ? { imageLibrary } : {}),
        ...(appearanceChanged ? { appearance } : {}),
        ...(replyDisplayMode !== savedDisplayMode ? { replyDisplayMode } : {}),
        confirmedRemovedIds: removed.map((item) => item.instanceId),
        confirmedSessionIds: affected.map((item) => item.id),
      })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }

  const storeCharacter: StoreCharacter = async (profile, select) => {
    setBusy(true); setError('')
    try { await save({ type: 'character-profile.add', profile }); select() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '角色设定未能存入库') }
    finally { setBusy(false) }
  }

  const savePreset = async () => {
    if (!presetName.trim()) return
    setBusy(true); setError('')
    try {
      await save({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name: presetName, description: presetDescription })
      setNotice('已另存为全局预设，可在“预设库”中编辑。')
      backFromSavePreset()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '另存失败') }
    finally { setBusy(false) }
  }

  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} close={() => setManage(null)} />

  const title = view === 'catalog' ? '添加模块'
    : view === 'save-preset' ? `另存为预设：${entity.name}`
      : `${entity.name} · 实体设置`

  return <>
    <Dialog title={title} bare className={`module-editor-dialog${view === 'save-preset' ? ' module-editor-compact' : ''}`} descriptionId={editing ? `${editorId}-scope` : undefined}
      closeLabel={view === 'catalog' ? '返回模块装配' : view === 'save-preset' ? '关闭另存窗口' : '关闭编辑器'} onClose={() => {
        if (disabled) return
        if (view === 'catalog') backToModules()
        else if (view === 'save-preset') backFromSavePreset()
        else void cancel()
      }}>
      <fieldset disabled={disabled} className="module-editor-form">
        {editing && <div className="module-editor-top">
          <p id={`${editorId}-scope`} className="hint">修改默认值不会改写已有会话的覆盖与排序。新增模块须在已有会话中手动纳入。</p>
          <ModuleEditorTabs editorId={editorId} label="实体设置内容" tab={view} change={setView} nameErrorId={nameInvalid ? nameErrorId : undefined} />
        </div>}
        <div className="module-editor-main" role="tabpanel" id={`${editorId}-modules`} aria-labelledby={`${editorId}-modules-tab`} hidden={view !== 'modules'}>
          <ModuleAssembly storeCharacter={storeCharacter} global={state.global} items={instances} installedIds={entity.instances.map((instance) => instance.instanceId)} identity={(item) => item.instanceId} modules={state.modules} selectedId={selectedId} select={setSelectedId}
            change={setInstances} openCatalog={openCatalog} books={state.global.worldBooks} manageBooks={() => setManage('module:world-books')} manageVoices={() => setManage('module:character-speech')} manageStatusPanels={() => setManage('module:status-panel')}
            persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)} mode="entity" />
        </div>
        {view === 'catalog' && <ModulePicker items={instances} modules={state.modules} hideExperimentalModules={state.global.hideExperimentalModules} add={addModule} />}
        <section className="module-editor-basic module-editor-tab-panel" role="tabpanel" id={`${editorId}-basic`} aria-labelledby={`${editorId}-basic-tab`} hidden={view !== 'basic'}>
          <SettingsSection className="module-editor-identity">
            <div>
              <label>实体名称<input ref={nameInput} maxLength={120} value={name} required aria-invalid={nameInvalid || undefined}
                aria-describedby={nameInvalid ? nameErrorId : undefined} onChange={(event) => setName(event.target.value)} /></label>
              {nameInvalid && <p id={nameErrorId} className="module-editor-name-error" role="alert">请输入实体名称。</p>}
            </div>
            <ReplyDisplayField value={replyDisplayMode} change={setReplyDisplayMode} />
          </SettingsSection>
          <SettingsSection>
            <details className="settings-disclosure">
              <summary>绘图参考素材 · {imageLibrary.length} 张</summary>
              <ImageLibrary assets={imageLibrary} change={setLibrary} />
            </details>
          </SettingsSection>
          <EntityAppearanceEditor value={appearance} saved={entity.appearance} globalAppearance={state.global.appearance}
            change={setAppearance} />
        </section>
        {view === 'save-preset' && <section className="module-editor-basic" aria-label="另存为预设">
          <p className="hint mb-4">只复制已保存的模块组合与配置，不包含头像、会话设置、消息、上下文覆盖或工具授权。</p>
          <SettingsSection className="module-editor-identity">
            <label>另存预设名称<input ref={presetNameInput} maxLength={120} value={presetName} onChange={(event) => setPresetName(event.target.value)} /></label>
            <label>预设说明（可选）<textarea maxLength={2000} placeholder="简要说明此预设的适用场景" value={presetDescription} onChange={(event) => setPresetDescription(event.target.value)} /></label>
          </SettingsSection>
        </section>}
        <footer className="module-editor-footer">
          {view !== 'catalog' && error && <p role="alert" className="error-box">{error}</p>}
          {editing && notice && <p role="status" className="settings-notice">{notice}</p>}
          <div className="module-editor-footer-bar">
            {view === 'catalog' ? <Button type="button" variant="secondary" onClick={backToModules}>取消选择</Button>
              : view === 'save-preset' ? <>
                <Button type="button" variant="quiet" onClick={backFromSavePreset}>返回实体设置</Button>
                <Button type="button" disabled={dirty || !presetName.trim()} onClick={() => void savePreset()}>{busy ? '正在另存…' : '确认另存预设'}</Button>
              </> : <>
                <div className="module-editor-footer-group">
                  <Button ref={savePresetTrigger} type="button" variant="quiet" disabled={dirty} title={dirty ? '另存为预设前请先保存实体' : '将已保存的模块配置另存为全局预设'} onClick={() => openSavePreset(view)}>另存为预设</Button>
                  {dirty && <span className="hint">保存实体后可另存</span>}
                </div>
                <div className="module-editor-footer-group">
                  <Button type="button" variant="secondary" onClick={() => void cancel()}>取消</Button>
                  <Button type="button" onClick={() => void submit()}>{busy ? '正在保存…' : '保存实体'}</Button>
                </div>
              </>}
          </div>
        </footer>
      </fieldset>
    </Dialog>
    {confirmDialog}
  </>
}
