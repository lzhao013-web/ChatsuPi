import { tableIdentity } from '@chatsupi/core/data-table'
import { appearanceImageIds } from '@chatsupi/core/appearance'
import { entityFileLimit, shareImport, shareSummary, sceneFileSchema } from '@chatsupi/core/exchange'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { sceneMember, type ChatCommand, type ChatState, type Entity, type Scene, type Session, type SceneOptions, type ModuleInstance, type MemberProfile, type HistoryAccess } from '@chatsupi/core/chat-contracts'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { SettingsSection } from '../components/ui/settings'
import { EntityAvatar } from './Appearance'
import { InitialSessions } from './InitialSessions'
import { SceneMembers, HistoryChoice } from './SceneMembers'
import { SceneAppearance, SceneMemberProfile, sceneCatalog } from './SceneConfiguration'
import { SettingsActions, SettingsPane, useSettingsDraft } from '../components/ui/settings-dialog'
import { scenePages, type ScenePage, type NewSceneTarget, type SceneTarget } from './settings-targets'
import type { ScopeActions } from './SettingsWorkspace'
import { sceneLabel } from './entity-library'
import { ModuleAssembly } from './ModuleAssembly'
import { ModulePicker } from './ModuleCatalog'
import type { SettingsPage } from './global-pages'
import { ModelOptions } from './ModelOptions'
import './scenes.css'
import './module-editor.css'

type SceneEdit = NewSceneTarget | SceneTarget
type Save = (command: ChatCommand) => Promise<void>

export function InviteMembers({ session, state, save, close }: { session: Session; state: ChatState; save: Save; close: () => void }) {
  const [ids, setIds] = useState([session.entityId])
  const [history, setHistory] = useState<HistoryAccess>('all')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { discard, confirmDialog } = useConfirm()
  const cancel = async () => { if (!busy && (ids.length === 1 || await discard('关闭后不会保留本次修改。'))) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'session.members', sessionId: session.id, version: session.version, memberIds: ids, history }); close() }
    catch (e) { setError(e instanceof Error ? e.message : '邀请失败') } finally { setBusy(false) }
  }
  return <><Dialog title="邀请成员" className="scene-editor" onClose={() => void cancel()} footer={<>
    {error && <p className="error-box" role="alert">{error}</p>}
    <div className="app-dialog-actions"><Button variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
      <Button disabled={busy || ids.length < 2} onClick={() => void submit()}>邀请加入</Button></div>
  </>}><fieldset disabled={busy}><SettingsSection title="成员与发言顺序">
    <SceneMembers state={state} ids={ids} change={setIds} requiredId={session.entityId} />
    {ids.length > 1 && <HistoryChoice value={history} change={setHistory} />}
  </SettingsSection></fieldset></Dialog>{confirmDialog}</>
}

export function SceneAvatar({ ids, entities, options }: { ids: string[]; entities: Entity[]; options?: SceneOptions }) {
  return <span className="scene-avatar" aria-hidden="true">{ids.slice(0, 2).map(id => {
    const entity = entities.find(e => e.id === id)
    return <EntityAvatar key={id} entity={entity ? sceneMember(entity, options) : { name: '？' }} />
  })}</span>
}

export async function importSceneFile(file: File | Uint8Array, state: ChatState, ask: ReturnType<typeof useConfirm>['ask'], save: Save,
  { dirty, modelProfileId }: { dirty?: boolean; modelProfileId?: string } = {}) {
  if ((file instanceof File ? file.size : file.byteLength) > entityFileLimit) throw new Error('场景文件不能超过 128 MiB。')
  let json: unknown
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file instanceof File ? await file.arrayBuffer() : file)) }
  catch { throw new Error('无法读取场景，请选择 UTF-8 编码的 JSON 文件。') }
  const parsed = sceneFileSchema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(issue.code === 'custom' ? issue.message : '请选择 ChatsuPi 导出的场景文件（版本 1）。')
  }
  const { name, members, background, initialSessions } = parsed.data.content
  const { missing, warning, onlyBooksMissing } = shareImport(parsed.data.content, state.modules, state.global)
  const summary = shareSummary(parsed.data.content)
  const model = modelProfileId ? '刚选择的模型' : '本机默认模型'
  const confirmLabel = onlyBooksMissing ? '跳过缺失的世界书并导入' : warning ? '跳过缺失项并导入' : '确认导入'
  if (!await ask({ title: '导入场景', tone: 'primary', confirmLabel,
    description: `将创建「${name || '未命名场景'}」和${initialSessions?.length ? `全部初始会话（${initialSessions.map(s => s.title).join('、')}）` : '一个空白会话'}，使用${model}。${summary ? `随附 ${summary}。` : ''}不会覆盖本机已有的实体或资源。`,
    impact: '新建 ' + members.length + ' 位场景专属成员，按以下顺序发言：', impactListLabel: '场景成员',
    impactItems: members.map(m => m.profile?.name || m.name),
    impactFooter: background ? '公共背景：' + background.slice(0, 160) + (background.length > 160 ? '…' : '') : undefined,
    warning: warning + (dirty ? '导入成功后会放弃当前未保存的场景草稿。' : ''),
  })) return false
  await save({ type: 'scene.import', file: parsed.data, modelProfileId, confirmedMissingBookIds: [...missing.worldBooks] })
  return true
}

export function SceneEditor({ editor, state, save, deleteScene, scope: actions }: {
  editor: SceneEdit; state: ChatState; save: Save; deleteScene?: (scene: Scene) => Promise<boolean>; scope: ScopeActions
}) {
  const { navigate, editorId, close, finish, blocked } = actions
  const target = editor.kind === 'scene-settings' ? editor : undefined
  const scene = state.scenes.find(item => item.id === target?.scene.id) ?? target?.scene
  const initial = scene?.memberIds ?? []
  const { value, update, reset } = useSettingsDraft<Omit<Scene, 'id'>>(scene ?? { name: '', background: '', memberIds: [], revision: 0 })
  const { memberIds: ids, name, background, options = {} } = value
  const [batch, setBatch] = useState<string[]>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const tab = editor.page ?? (scene ? 'basic' : 'roster')
  const memberId = editor.memberId
  const editing = !!memberId && tab === 'modules'
  const setManage = (initialPage: SettingsPage) => navigate({ kind: 'global', initialPage }, true)
  const [catalog, setCatalog] = useState(false)
  const [selected, select] = useState<string | null>(target?.instanceId ?? null)
  const { ask, confirmDialog } = useConfirm()
  useEffect(() => { select(target?.instanceId ?? null) }, [memberId, target?.instanceId])
  const member = state.entities.find(e => e.id === memberId)
  const profile = member && options.members?.[member.id]
  const patch = (p: SceneOptions) => update({ options: { ...options, ...p } })
  const updateMember = (next: MemberProfile) => patch({ members: { ...options.members, [member!.id]: next } })
  const instances = (member ? profile?.instances : options.instances) ?? []
  const installed = (member ? scene?.options?.members?.[member.id]?.instances : scene?.options?.instances) ?? []
  const owner = member ? sceneMember(member, options) : { name, appearance: options.appearance, imageLibrary: options.imageLibrary }
  const change = (items: ModuleInstance[]) => {
    if (member) updateMember({ ...profile, instances: items })
    else patch({ instances: items })
  }
  const originals = new Map(state.entities.map(e => [e.id, e]))
  const roster = ids.flatMap(id => { const e = originals.get(id); return e ? [{ id, name: sceneMember(e, options).name }] : [] })
  const modules = member ? state.modules : sceneCatalog(state.modules, roster)
  const before = scene?.options ?? {}
  const changed = (...keys: (keyof SceneOptions)[]) => keys.some(k => JSON.stringify(options[k]) !== JSON.stringify(before[k]))
  const modified: string[] = []
  if (name !== (scene?.name ?? '') || background !== (scene?.background ?? '') || changed('history', 'modelProfileId')) modified.push('basic')
  if (batch || JSON.stringify(initial) !== JSON.stringify(ids)) modified.push('roster')
  if (changed('imageLibrary', 'appearance', 'stage')) modified.push('appearance')
  if (changed('instances', 'memberFields')) modified.push('modules')
  for (const id of ids) if (JSON.stringify(before.members?.[id]) !== JSON.stringify(options.members?.[id])) modified.push(`member-${id}`)
  const dirty = !!modified.length
  const sceneInput = useRef<HTMLInputElement>(null)
  const importOnMount = useRef(editor.kind === 'new-scene' && editor.importFile)
  useEffect(() => { if (importOnMount.current) { importOnMount.current = false; sceneInput.current?.click() } }, [])
  const importScene = async (file: File) => {
    setBusy(true); setError('')
    try {
      if (await importSceneFile(file, state, ask, save, { dirty })) finish()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导入场景失败') }
    finally { setBusy(false) }
  }
  const disabled = busy || !!batch || !ids.length || (!scene && blocked)
  const submit = async (done: boolean) => {
    if (disabled) return
    if (scene && !dirty) { if (done) finish(); return }
    setError('')
    const next = { ...options, members: options.members && Object.fromEntries(Object.entries(options.members).filter(([id]) => ids.includes(id))) }
    const owned = (o?: SceneOptions) => [...o?.instances ?? [], ...Object.values(o?.members ?? {}).flatMap(m => m.instances ?? [])]
    const removed = owned(scene?.options).filter(i => !owned(next).some(n => n.instanceId === i.instanceId))
    if (removed.length && !await ask({ title: '移除场景内的模块？', description: `将移除：${removed.map(i => i.name).join('、')}。对应的数据表记录、动态记忆、状态和授权也会清除。原实体不受影响。`, confirmLabel: '移除并保存', destructiveIcon: true })) return
    setBusy(true)
    try {
      if (scene) await save({ type: 'scene.save', id: scene.id, revision: value.revision, name, background, memberIds: ids, options: next })
      else await save({ type: 'scene.create', memberIds: ids, name, background, options: next })
      reset()
      if (done || !scene) finish()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '未能保存场景') }
    finally { setBusy(false) }
  }
  const remove = async (scene: Scene) => {
    setBusy(true); setError('')
    try { if (await deleteScene?.(scene)) actions.exitAfterSwitch() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景未删除') }
    finally { setBusy(false) }
  }
  const title = scene ? '场景设置' : '新建多人会话'
  const openMember = (id: string, assembly = false) => navigate({ ...editor, memberId: id, page: assembly ? 'modules' : 'basic' })
  const pages = scenePages
  const displayName = scene ? sceneLabel(scene, new Map(state.entities.map(e => [e.id, e.name]))) : name || '新场景'
  const category = catalog ? '添加模块' : member ? `${owner.name} · ${editing ? '独立装配' : '场景成员'}` : pages.find(p => p.id === tab)!.label
  const panelProps = (id: ScenePage) => ({ id: `${editorId}-${id}`, role: 'tabpanel', 'aria-labelledby': `${editorId}-${id}-tab`, hidden: !!member || tab !== id || catalog })
  const scope = member ? '仅在此场景生效，不改原实体' : tab === 'roster' ? '默认阵容用于新会话' : '公共设置由本场景的会话共享'
  return <><SettingsPane title={title} category={category} busy={busy} className="scene-configuration" modified={modified} items={roster}
    draftImages={dirty ? [...appearanceImageIds(options.appearance), ...options.imageLibrary?.map(i => i.id) ?? [],
      ...Object.values(options.members ?? {}).flatMap(m => [m.avatar, m.background, m.portrait, ...m.imageLibrary?.map(i => i.id) ?? []].filter((id): id is string => !!id))] : undefined}
    fullWidth={catalog} back={catalog ? '返回模块装配' : editing ? '返回成员设置' : undefined}
    onBack={catalog ? () => setCatalog(false) : editing && member ? () => openMember(member.id) : undefined}
    onSave={() => { if (!catalog && dirty) void submit(false) }}
    heading={<>
      {member && <EntityAvatar entity={owner} />}
      <div className="settings-page-summary"><h3>{category}</h3><p>{displayName} · {scope}</p></div>
      {member && !editing && <Button size="sm" variant="secondary" onClick={() => navigate({ kind: 'entity', entity: member, page: 'basic' }, true)}>编辑原实体 <ArrowUpRight size={14} /></Button>}
    </>}
  >
    <fieldset className="module-editor-form" disabled={busy}>
      <section {...panelProps('basic')} className="settings-content">
        <SettingsSection title="场景信息">
          <label>场景名称<input value={name} maxLength={120} placeholder="留空则显示成员名称" onChange={event => update({ name: event.target.value })} /></label>
          <label>公共背景<textarea rows={4} data-settings-focus={target?.focus === 'background' || undefined} value={background} placeholder="所有成员都知道什么？" onChange={event => update({ background: event.target.value })} /></label>
          <p className="hint">所有会话共用这段背景。只描述一段对话，请在会话设置中填写「本场情况」。</p>
        </SettingsSection>
        <SettingsSection title="新会话默认值">
          <div className="settings-field-grid"><label>新会话默认模型<select value={options.modelProfileId ?? ''} onChange={e => patch({ modelProfileId: e.target.value || undefined })}>
            <option value="">跟随全局默认</option><ModelOptions config={state.global} /></select></label>
            <HistoryChoice value={options.history ?? 'all'} change={history => patch({ history })} />
          </div>
        </SettingsSection>
        {scene && deleteScene && <div className="settings-danger-zone"><Button variant="danger-soft" disabled={dirty || blocked} onClick={() => void remove(scene)}>删除场景</Button></div>}
      </section>
      <section {...panelProps('roster')} className="settings-content">
        <SettingsSection title={scene ? '默认成员与发言顺序' : '成员与发言顺序'}>
          <p className="hint">默认阵容用于新会话。移出名册会清除成员在此场景的独立设置，不会让成员离开已有会话。</p>
          <SceneMembers state={state} sceneId={scene?.id} batch={batch} setBatch={setBatch} ids={ids} change={memberIds => update({ memberIds })} edit={openMember} options={options} assign={(targets, group) => {
            const members = { ...options.members }
            for (const id of targets) members[id] = { ...members[id], group: group || undefined }
            patch({ members })
          }} />
        </SettingsSection>
      </section>
      {scene && <section {...panelProps('initial')} className="settings-content">
        {tab === 'initial' && <InitialSessions ownerId={scene.id} state={state} save={save} close={actions.exitAfterSwitch} sourceId={target?.sourceId} dirty={dirty} blocked={blocked} />}
      </section>}
      <section {...panelProps('appearance')} className="module-editor-basic module-editor-tab-panel entity-appearance-page">
        {tab === 'appearance' && <SceneAppearance options={options} change={patch} global={state.global} />}
      </section>
      {member && !editing && <section key={member.id} className="settings-content"><SceneMemberProfile entity={member} state={state} options={options} focus={target?.focus} change={updateMember}
        configure={initialConnectionId => navigate({ kind: 'global', initialPage: 'models', showModelConnection: true, initialConnectionId }, true)} edit={() => openMember(member.id, true)} /></section>}
      {catalog && <ModulePicker scene={!editing} items={instances} modules={modules} hideExperimentalModules={state.global.hideExperimentalModules} add={(m, start) => {
        const instanceId = crypto.randomUUID()
        change([...instances, { instanceId, moduleId: m.moduleId, configVersion: m.configVersion, name: start?.name ?? m.name, enabled: true, config: structuredClone(start?.config ?? m.defaultConfig) }])
        select(instanceId); setCatalog(false)
      }} />}
      {(editing || !member) && <section className="module-editor-main" {...(editing ? { hidden: catalog } : panelProps('modules'))}>
        <ModuleAssembly key={memberId ?? 'scene'} mode="entity" sceneMemberFields={editing ? undefined : options.memberFields ?? []} items={instances} change={change} contentOwner={{ name: owner.name, appearance: owner.appearance, imageLibrary: owner.imageLibrary, sceneMemberId: member?.id,
            sceneTables: member && options.instances?.filter(i => i.moduleId === tableIdentity.moduleId) }}
          selectedId={selected} select={select} modules={modules} installedIds={installed.map(i => i.instanceId)} identity={i => i.instanceId}
          catalogOpen={catalog} openCatalog={() => setCatalog(true)} global={state.global} books={state.global.worldBooks} persona={state.global.personas.find(p => p.id === state.global.defaultUserPersonaId)}
          manageStatusPanels={() => setManage('module:status-panel')} manageBooks={() => setManage('module:world-books')} manageVoices={() => setManage('module:character-speech')}
          storeCharacter={(profile, done) => { void save({ type: 'character-profile.add', profile }).then(done).catch((e: Error) => setError(e.message)) }} />
      </section>}
      {!catalog && <footer className="module-editor-footer">
        {error && <p role="alert" className="error-box">{error}</p>}
        <div className="module-editor-footer-bar">
          {!scene && !batch && <>
            <input hidden ref={sceneInput} type="file" accept=".json,application/json" aria-label="场景 JSON 文件" onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void importScene(file)
            }} />
            <Button variant="secondary" disabled={blocked} onClick={() => sceneInput.current?.click()}>从文件导入场景</Button>
          </>}
          {batch && <span className="hint">请在默认阵容中应用或取消分组操作。</span>}
          <SettingsActions label={scene ? '保存场景' : '开始聊天'} disabled={disabled} changed={!!scene && dirty} submit={submit} cancel={close} />
        </div>
      </footer>}
    </fieldset>
  </SettingsPane>{confirmDialog}</>
}
