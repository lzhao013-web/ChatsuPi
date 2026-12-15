import { InitialSessions } from './InitialSessions'
import { SettingsSection } from '../components/ui/settings'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatState, Entity, ModuleInstance } from '@chatsupi/core/chat-contracts'
import { moduleRemovalImpact } from '@chatsupi/core/configuration-impact'
import { resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ModuleStart, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ImagePicker } from './Appearance'
import { EntityAppearanceEditor } from './EntityAppearanceEditor'
import { ReplyDisplayField } from './ReplyDisplayField'
import type { StoreCharacter } from './CharacterSource'
import { ModuleAssembly } from './ModuleAssembly'
import { GlobalSettings } from './GlobalSettings'
import { ModulePicker } from './ModuleCatalog'
import { ModuleEditorTabs, type EntityEditorTab } from './ModuleEditorTabs'
import './module-editor.css'

type View = EntityEditorTab | 'catalog' | 'save-preset'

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
  const missingAssetName = imageLibrary.some(item => !item.name.trim())
  const [appearance, setAppearance] = useState(entity.appearance ?? { avatar: null, cover: null })
  const [presetName, setPresetName] = useState(entity.name)
  const [presetDescription, setPresetDescription] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const returnFocus = useRef<HTMLButtonElement | 'save-preset' | null>(null)
  const savePresetTrigger = useRef<HTMLButtonElement>(null)
  const presetReturnTab = useRef<EntityEditorTab>('modules')
  const nameInput = useRef<HTMLInputElement>(null)
  const presetNameInput = useRef<HTMLInputElement>(null)
  const focusNameOnOpen = useRef(false)
  const [validateName, setValidateName] = useState(false)
  const editorId = useId()
  const nameErrorId = `${editorId}-name-error`
  const { ask, discard, confirmDialog } = useConfirm()

  const appearanceChanged = JSON.stringify(appearance) !== JSON.stringify(entity.appearance ?? { avatar: null, cover: null })
  const dirty = libraryChanged || replyDisplayMode !== savedDisplayMode || name !== entity.name || JSON.stringify(instances) !== JSON.stringify(entity.instances) || appearanceChanged
  const addedModules = instances.some(item => !entity.instances.some(saved => saved.instanceId === item.instanceId))
  const removedModules = entity.instances.some(saved => !instances.some(item => item.instanceId === saved.instanceId))
  const impact = removedModules ? '保存前将列出移除模块的影响。' : addedModules ? '已有会话需手动纳入新增模块。' : '修改默认值，保留会话中的单独设置。'
  const disabled = busy
  const nameInvalid = validateName && !name.trim()
  const editing = view !== 'catalog' && view !== 'save-preset'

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
  const openSavePreset = (tab: EntityEditorTab) => {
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
    if (!dirty || await discard('关闭后不会保留实体设置中的修改。')) close()
  }

  const submit = async () => {
    if (!name.trim()) {
      setValidateName(true)
      if (view === 'basic') nameInput.current?.focus()
      else { focusNameOnOpen.current = true; setView('basic') }
      return
    }
    const { removed, affected } = moduleRemovalImpact(entity, instances, state.sessions)
    if (removed.length && !await ask({
      title: '确认移除模块实例？',
      description: `将移除：${removed.map((item) => item.name).join('、')}。`,
      impact: affected.length ? `将清理该实例在以下 ${affected.length} 个会话中的引用、覆盖与工具授权：` : '此实体当前没有关联会话。',
      ...(removed.some((item) => state.modules.find((module) => module.moduleId === item.moduleId)?.memoryBook) ? { warning: '这些记忆本的动态条目（包括跨会话共享条目）将被删除，重新装配不会恢复。' } : {}),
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

  const leaveSavePreset = async () => {
    if (!busy && ((presetName === entity.name && !presetDescription) || await discard('返回实体设置后不会保留这份预设草稿。'))) backFromSavePreset()
  }

  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} returnLabel="返回实体设置" close={() => setManage(null)} />

  const title = view === 'catalog' ? '添加模块'
    : view === 'save-preset' ? `另存为预设：${entity.name}`
      : `${entity.name} · 实体设置`

  return <>
    <Dialog title={title} bare className={`module-editor-dialog${view === 'save-preset' ? ' module-editor-compact' : ''}`} descriptionId={editing ? `${editorId}-scope` : undefined}
      headerContent={editing && <fieldset className="module-editor-top" disabled={busy}><ModuleEditorTabs entity initial editorId={editorId} label="实体设置内容" tab={view} change={setView} nameErrorId={nameInvalid ? nameErrorId : undefined} /></fieldset>}
      {...(view === 'catalog' ? { back: { label: '返回模块装配', action: backToModules } }
        : view === 'save-preset' ? { back: { label: '返回实体设置', action: () => void leaveSavePreset() } }
          : { onClose: () => void cancel() })}>
      <fieldset disabled={disabled} className="module-editor-form">
        {editing && <p id={`${editorId}-scope`} className="sr-only">修改默认值不会改写已有会话的覆盖与排序。新增模块须在已有会话中手动纳入。</p>}
        <div className="module-editor-main" role="tabpanel" id={`${editorId}-modules`} aria-labelledby={`${editorId}-modules-tab`} hidden={view !== 'modules'}>
          <ModuleAssembly contentOwner={{ name, appearance, imageLibrary }} storeCharacter={storeCharacter} global={state.global} items={instances} installedIds={entity.instances.map((instance) => instance.instanceId)} identity={(item) => item.instanceId} modules={state.modules} selectedId={selectedId} select={setSelectedId}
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
            <ImagePicker label="实体头像" shape="avatar" value={appearance.avatar} change={avatar => setAppearance({ ...appearance, avatar })} />
          </SettingsSection>
        </section>
        <section className="module-editor-basic module-editor-tab-panel entity-appearance-page" role="tabpanel" id={`${editorId}-appearance`} aria-labelledby={`${editorId}-appearance-tab`} hidden={view !== 'appearance'}>
          {view === 'appearance' && <EntityAppearanceEditor value={appearance} saved={entity.appearance} globalAppearance={state.global.appearance}
            change={setAppearance} assets={imageLibrary} changeAssets={setLibrary} />}
        </section>
        <section className="module-editor-basic module-editor-tab-panel" role="tabpanel" id={`${editorId}-initial`} aria-labelledby={`${editorId}-initial-tab`} hidden={view !== 'initial'}>
          {view === 'initial' && <InitialSessions ownerId={entity.id} state={state} save={save} close={close} dirty={dirty} />}
        </section>
        {view === 'save-preset' && <section className="module-editor-basic" aria-label="另存为预设">
          <p className="hint mb-4">只复制已保存的模块组合与配置，不包含头像、其他外观设置、图片素材、会话设置、消息、上下文覆盖或工具授权。</p>
          <SettingsSection className="module-editor-identity">
            <label>另存预设名称<input ref={presetNameInput} maxLength={120} value={presetName} onChange={(event) => setPresetName(event.target.value)} /></label>
            <label>预设说明（可选）<textarea maxLength={2000} placeholder="简要说明此预设的适用场景" value={presetDescription} onChange={(event) => setPresetDescription(event.target.value)} /></label>
          </SettingsSection>
        </section>}
        {view !== 'catalog' && <footer className="module-editor-footer">
          {editing && missingAssetName && <p role="alert" className="error-box">请在「外观 → 图片素材」中填写空缺的素材名称。</p>}
          {error && <p role="alert" className="error-box">{error}</p>}
          {editing && notice && <p role="status" className="settings-notice">{notice}</p>}
          <div className="module-editor-footer-bar">
            {view === 'save-preset' ? <>
                <Button type="button" variant="secondary" onClick={() => void leaveSavePreset()}>取消</Button>
                <Button type="button" disabled={dirty || !presetName.trim()} onClick={() => void savePreset()}>{busy ? '正在另存…' : '确认另存预设'}</Button>
              </> : <>
                <div className="module-editor-footer-group">
                  <Button ref={savePresetTrigger} type="button" variant="quiet" disabled={dirty} title={dirty ? '另存为预设前请先保存实体' : '将已保存的模块配置另存为全局预设'} onClick={() => openSavePreset(view)}>另存为预设</Button>
                  {dirty && <span className="hint module-change" role="status">{impact}</span>}
                </div>
                <div className="module-editor-footer-group">
                  <Button type="button" variant="secondary" onClick={() => void cancel()}>取消</Button>
                  <Button type="button" disabled={missingAssetName} onClick={() => void submit()}>{busy ? '正在保存…' : '保存实体'}</Button>
                </div>
              </>}
          </div>
        </footer>}
      </fieldset>
    </Dialog>
    {confirmDialog}
  </>
}
