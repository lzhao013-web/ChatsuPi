import { appearanceImageIds } from '@chatsupi/core/appearance'
import { InitialSessions } from './InitialSessions'
import { SettingsSection } from '../components/ui/settings'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatState, Entity } from '@chatsupi/core/chat-contracts'
import { moduleRemovalImpact } from '@chatsupi/core/configuration-impact'
import { resolveReplyDisplayMode } from '@chatsupi/core/configuration'
import type { ModuleStart, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { SettingsPane, SettingsActions, useSettingsDraft } from '../components/ui/settings-dialog'
import { EntityAvatar, ImagePicker } from './Appearance'
import { EntityAppearanceEditor } from './EntityAppearanceEditor'
import { ReplyDisplayField } from './ReplyDisplayField'
import type { StoreCharacter } from './CharacterSource'
import { ModuleAssembly } from './ModuleAssembly'
import type { ScopeActions } from './SettingsWorkspace'
import type { SettingsPage } from './global-pages'
import { ModulePicker } from './ModuleCatalog'
import { ownerPages, type EntityTarget } from './settings-targets'
import './module-editor.css'

export function EntityEditor({ entity, state, save, scope, target, remove }: {
  entity: Entity; scope: ScopeActions; target: EntityTarget; remove?: () => void
  state: ChatState; save: (command: ChatCommand) => Promise<void>
}) {
  const { editorId, navigate, close } = scope
  const { focus, instanceId } = target
  const [tool, setTool] = useState<'catalog' | 'save-preset'>()
  const view = tool ?? target.page ?? 'basic'
  const setManage = (initialPage: SettingsPage) => navigate({ kind: 'global', initialPage }, true)
  const [selectedId, setSelectedId] = useState<string | null>(instanceId ?? null)
  useLayoutEffect(() => { if (instanceId) setSelectedId(instanceId) }, [instanceId])
  const { value, update, reset } = useSettingsDraft(entity)
  const { name, instances, imageLibrary = [], appearance = { avatar: null, cover: null } } = value
  const savedDisplayMode = resolveReplyDisplayMode(entity.replyDisplayMode)
  const replyDisplayMode = resolveReplyDisplayMode(value.replyDisplayMode)
  const libraryChanged = JSON.stringify(imageLibrary) !== JSON.stringify(entity.imageLibrary ?? [])
  const missingAssetName = imageLibrary.some(item => !item.name.trim())
  const [presetName, setPresetName] = useState(entity.name)
  const [presetDescription, setPresetDescription] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const restorePresetFocus = useRef(false)
  const savePresetTrigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const presetNameInput = useRef<HTMLInputElement>(null)
  const focusNameOnOpen = useRef(false)
  const [validateName, setValidateName] = useState(false)
  const nameErrorId = `${editorId}-name-error`
  const { ask, discard, confirmDialog } = useConfirm()

  const appearanceChanged = JSON.stringify(appearance) !== JSON.stringify(entity.appearance ?? { avatar: null, cover: null })
  const modified = [
    ...(name !== entity.name || replyDisplayMode !== savedDisplayMode || appearance.avatar !== (entity.appearance?.avatar ?? null)) ? ['basic'] : [],
    ...(libraryChanged || appearanceChanged && JSON.stringify({ ...appearance, avatar: null }) !== JSON.stringify({ cover: null, ...entity.appearance, avatar: null })) ? ['appearance'] : [],
    ...(JSON.stringify(instances) !== JSON.stringify(entity.instances)) ? ['modules'] : [],
  ]
  const dirty = modified.length > 0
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
      } else if (restorePresetFocus.current) {
        restorePresetFocus.current = false
        savePresetTrigger.current?.focus({ preventScroll: true })
      }
    }
  }, [view, editing])

  const openCatalog = () => {
    setError('')
    setTool('catalog')
  }
  const openSavePreset = () => {
    restorePresetFocus.current = true
    setError(''); setNotice('')
    setPresetName(entity.name)
    setPresetDescription('')
    setTool('save-preset')
  }
  const backToModules = () => { setError(''); setTool(undefined) }
  const backFromSavePreset = () => { setError(''); setTool(undefined) }

  const addModule = (module: ModuleDescriptor, start?: ModuleStart) => {
    const instanceId = crypto.randomUUID()
    update({ instances: [...instances, {
      instanceId, moduleId: module.moduleId, name: start?.name ?? module.name, configVersion: module.configVersion,
      enabled: true, config: structuredClone(start?.config ?? module.defaultConfig),
    }] })
    setSelectedId(instanceId)
    backToModules()
  }

  const submit = async (finish: boolean) => {
    if (disabled || missingAssetName) return
    if (!dirty) { if (finish) scope.finish(); return }
    if (!name.trim()) {
      setValidateName(true)
      if (view === 'basic') nameInput.current?.focus()
      else { focusNameOnOpen.current = true; navigate({ kind: 'entity', entity, page: 'basic' }) }
      return
    }
    const { removed, affected } = moduleRemovalImpact(entity, instances, state.sessions)
    if (removed.length && !await ask({
      title: '确认移除模块实例？',
      description: `将移除：${removed.map((item) => item.name).join('、')}。`,
      impact: affected.length ? `将清理该实例在以下 ${affected.length} 个会话中的引用、覆盖与工具授权：` : '此实体当前没有关联会话。',
      warning: [
        removed.some(item => state.modules.find(m => m.moduleId === item.moduleId)?.memoryBook) && '这些记忆本的动态条目（包括跨会话共享条目）将被删除，重新装配不会恢复。',
        removed.some(item => state.modules.find(m => m.moduleId === item.moduleId)?.fields.some(f => f.kind === 'data-table')) && '数据表的全部记录和版本变更将被删除，重新装配不会恢复。需要保留时请先在「管理记录」中复制。',
      ].filter(Boolean).join('') || undefined,
      impactListLabel: '受影响会话',
      impactItems: affected.map((item) => item.title),
      impactFooter: affected.length ? '会话内的消息、执行记录和历史请求仍保留。' : undefined,
      confirmLabel: '确认移除并保存',
      destructiveIcon: true,
    })) return
    setBusy(true); setError('')
    try {
      await save({
        type: 'entity.save', id: entity.id, revision: value.revision, name, instances,
        ...(libraryChanged ? { imageLibrary } : {}),
        ...(appearanceChanged ? { appearance } : {}),
        ...(replyDisplayMode !== savedDisplayMode ? { replyDisplayMode } : {}),
        confirmedRemovedIds: removed.map((item) => item.instanceId),
        confirmedSessionIds: affected.map((item) => item.id),
      })
      reset()
      if (finish) scope.finish()
      else setNotice('实体设置已保存')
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

  const category = ownerPages.find(p => p.id === view)?.label
  const title = view === 'catalog' ? '添加模块'
    : view === 'save-preset' ? `另存为预设：${entity.name}`
      : `${entity.name} · 实体设置`

  return <>
    <SettingsPane title={title} busy={busy} category={category ?? title} descriptionId={editing ? `${editorId}-scope` : undefined}
      draftImages={appearanceChanged || libraryChanged ? [...appearanceImageIds(appearance), ...imageLibrary.map(i => i.id)] : undefined}
      modified={modified} issue={nameInvalid ? 'basic' : undefined} fullWidth={!editing}
      back={view === 'catalog' ? '返回模块装配' : view === 'save-preset' ? '返回实体设置' : undefined}
      onBack={view === 'catalog' ? backToModules : view === 'save-preset' ? () => void leaveSavePreset() : undefined}
      onSave={() => { if (editing && dirty) void submit(false); else if (view === 'save-preset') void savePreset() }}
      heading={editing ? <><EntityAvatar entity={{ name, appearance }} /><div className="settings-page-summary"><h3>{category}</h3><p>{entity.name} · 用于单聊和跟随此实体的场景，保留会话覆盖</p></div></> : <h3>{title}</h3>}
    >
      <fieldset disabled={disabled} className="module-editor-form">
        {editing && <p id={`${editorId}-scope`} className="sr-only">修改默认值不会改写已有会话的覆盖与排序。新增模块须在已有会话中手动纳入。</p>}
        <div className="module-editor-main" role="tabpanel" id={`${editorId}-modules`} aria-labelledby={`${editorId}-modules-tab`} hidden={view !== 'modules'}>
          <ModuleAssembly contentOwner={{ name, appearance, imageLibrary }} storeCharacter={storeCharacter} global={state.global} items={instances} installedIds={entity.instances.map((instance) => instance.instanceId)} identity={(item) => item.instanceId} modules={state.modules} selectedId={selectedId} select={setSelectedId}
            change={instances => update({ instances })} catalogOpen={view === 'catalog'} openCatalog={openCatalog} books={state.global.worldBooks} manageBooks={() => setManage('module:world-books')} manageVoices={() => setManage('module:character-speech')} manageStatusPanels={() => setManage('module:status-panel')}
            persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)} mode="entity" />
        </div>
        {view === 'catalog' && <ModulePicker items={instances} modules={state.modules} hideExperimentalModules={state.global.hideExperimentalModules} add={addModule} />}
        <section className="module-editor-basic module-editor-tab-panel" role="tabpanel" id={`${editorId}-basic`} aria-labelledby={`${editorId}-basic-tab`} hidden={view !== 'basic'}>
          <SettingsSection className="module-editor-identity">
            <div>
              <label>实体名称<input ref={nameInput} maxLength={120} value={name} required aria-invalid={nameInvalid || undefined}
                aria-describedby={nameInvalid ? nameErrorId : undefined} onChange={(event) => update({ name: event.target.value })} /></label>
              {nameInvalid && <p id={nameErrorId} className="module-editor-name-error" role="alert">请输入实体名称。</p>}
            </div>
            <ReplyDisplayField value={replyDisplayMode} change={replyDisplayMode => update({ replyDisplayMode })} />
          </SettingsSection>
          <SettingsSection>
            <ImagePicker focus={focus === 'avatar'} label="实体头像" shape="avatar" value={appearance.avatar} change={avatar => update({ appearance: { ...appearance, avatar } })} />
          </SettingsSection>
          {remove && <div className="settings-danger-zone"><Button variant="danger-soft" disabled={dirty || scope.blocked} onClick={remove}>删除实体</Button></div>}
        </section>
        <section className="module-editor-basic module-editor-tab-panel entity-appearance-page" role="tabpanel" id={`${editorId}-appearance`} aria-labelledby={`${editorId}-appearance-tab`} hidden={view !== 'appearance'}>
          {view === 'appearance' && <EntityAppearanceEditor value={appearance} saved={entity.appearance} globalAppearance={state.global.appearance}
            change={appearance => update({ appearance })} assets={imageLibrary} changeAssets={imageLibrary => update({ imageLibrary })} />}
        </section>
        <section className="settings-content" role="tabpanel" id={`${editorId}-initial`} aria-labelledby={`${editorId}-initial-tab`} hidden={view !== 'initial'}>
          {view === 'initial' && <InitialSessions ownerId={entity.id} state={state} save={save} close={scope.exitAfterSwitch} sourceId={target.sourceId} dirty={dirty} blocked={scope.blocked} />}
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
                  <Button ref={savePresetTrigger} type="button" variant="quiet" disabled={dirty} title={dirty ? '另存为预设前请先保存实体' : '将已保存的模块配置另存为全局预设'} onClick={openSavePreset}>另存为预设</Button>
                  {dirty && <span className="hint module-change" role="status">{impact}</span>}
                </div>
                <SettingsActions label="保存实体" disabled={missingAssetName || busy} changed={dirty} submit={submit} cancel={close} />
              </>}
          </div>
        </footer>}
      </fieldset>
    </SettingsPane>
    {confirmDialog}
  </>
}
