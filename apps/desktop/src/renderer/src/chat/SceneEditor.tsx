import { entityFileLimit, shareImport, shareSummary, sceneFileSchema } from '@chatsupi/core/exchange'
import { useId, useRef, useState } from 'react'
import { sceneMember, type ChatCommand, type ChatState, type Entity, type Scene, type Session, type SceneOptions, type ModuleInstance, type MemberProfile, type HistoryAccess } from '@chatsupi/core/chat-contracts'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { SettingsSection } from '../components/ui/settings'
import { EntityAvatar } from './Appearance'
import { InitialSessions } from './InitialSessions'
import { SceneMembers, HistoryChoice } from './SceneMembers'
import { SceneAppearance, SceneMemberProfile, SceneFieldScopes, sceneCatalog, sceneFields } from './SceneConfiguration'
import { ModuleEditorTabs, type EntityEditorTab } from './ModuleEditorTabs'
import { ModuleAssembly } from './ModuleAssembly'
import { ModulePicker } from './ModuleCatalog'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { ModelOptions } from './ModelOptions'
import './scenes.css'
import './module-editor.css'

export type SceneEdit = { kind: 'new-scene' } | { kind: 'scene-settings'; scene: Scene } | { kind: 'invite'; session: Session }

export function SceneAvatar({ ids, entities, options }: { ids: string[]; entities: Entity[]; options?: SceneOptions }) {
  return <span className="scene-avatar" aria-hidden="true">{ids.slice(0, 2).map(id => {
    const entity = entities.find(e => e.id === id)
    return <EntityAvatar key={id} entity={entity ? sceneMember(entity, options) : { name: '？' }} />
  })}</span>
}

export function SceneEditor({ editor, state, save, deleteScene, close }: {
  editor: SceneEdit; state: ChatState; save: (command: ChatCommand) => Promise<void>; deleteScene: (scene: Scene) => Promise<boolean>; close: () => void
}) {
  const scene = editor.kind === 'scene-settings' ? editor.scene : null
  const session = editor.kind === 'invite' ? editor.session : null
  const initial = scene?.memberIds ?? (session ? [session.entityId] : [])
  const [ids, setIds] = useState(initial)
  const [batch, setBatch] = useState<string[]>()
  const [name, setName] = useState(scene?.name ?? '')
  const [background, setBackground] = useState(scene?.background ?? '')
  const [options, setOptions] = useState<SceneOptions>(scene?.options ?? {})
  const [history, setHistory] = useState<HistoryAccess>('all')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [tab, setTab] = useState<EntityEditorTab>('basic')
  const [memberId, setMemberId] = useState<string>()
  const [manage, setManage] = useState<SettingsPage>()
  const [editing, setEditing] = useState(false)
  const [catalog, setCatalog] = useState(false)
  const [selected, select] = useState<string | null>(null)
  const { ask, discard, confirmDialog } = useConfirm()
  const editorId = useId()
  const member = state.entities.find(e => e.id === memberId)
  const profile = member && options.members?.[member.id]
  const patch = (p: SceneOptions) => setOptions(current => ({ ...current, ...p }))
  const updateMember = (next: MemberProfile) => patch({ members: { ...options.members, [member!.id]: next } })
  const instances = (member ? profile?.instances : options.instances) ?? []
  const installed = (member ? scene?.options?.members?.[member.id]?.instances : scene?.options?.instances) ?? []
  const modules = member ? state.modules : sceneCatalog(state.modules)
  const owner = member ? sceneMember(member, options) : { name, appearance: options.appearance, imageLibrary: options.imageLibrary }
  const change = (items: ModuleInstance[]) => {
    if (member) updateMember({ ...profile, instances: items })
    else patch({ instances: items, memberFields: options.memberFields?.filter(id => sceneFields(state, items).some(f => f.id === id)) })
  }
  const dirty = !!batch?.length || JSON.stringify(initial) !== JSON.stringify(ids) || name !== (scene?.name ?? '') || background !== (scene?.background ?? '') || JSON.stringify(options) !== JSON.stringify(scene?.options ?? {})
  const cancel = async () => {
    if (busy) return
    if (!dirty || await discard('关闭后不会保留本次修改。')) close()
  }
  const sceneInput = useRef<HTMLInputElement>(null)
  const importScene = async (file: File) => {
    setBusy(true); setError('')
    try {
      if (file.size > entityFileLimit) throw new Error('场景文件不能超过 128 MiB。')
      let json: unknown
      try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())) }
      catch { throw new Error('无法读取场景，请选择 UTF-8 编码的 JSON 文件。') }
      const parsed = sceneFileSchema.safeParse(json)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new Error(issue.code === 'custom' ? issue.message : '请选择 ChatsuPi 导出的场景文件（版本 1）。')
      }
      const { name, members, background, initialSessions } = parsed.data.content
      const { missing, warning, onlyBooksMissing } = shareImport(parsed.data.content, state.modules, state.global)
      const summary = shareSummary(parsed.data.content)
      const confirmLabel = onlyBooksMissing ? '跳过缺失的世界书并导入' : warning ? '跳过缺失项并导入' : '确认导入'
      if (!await ask({ title: '导入场景', tone: 'primary', confirmLabel,
        description: `将创建「${name || '未命名场景'}」和${initialSessions?.length ? `全部初始会话（${initialSessions.map(s => s.title).join('、')}）` : '一个空白会话'}，使用本机默认模型。${summary ? `随附 ${summary}。` : ''}不会覆盖本机已有的实体或资源。`,
        impact: '新建 ' + members.length + ' 位场景专属成员，按以下顺序发言：', impactListLabel: '场景成员',
        impactItems: members.map(m => m.profile?.name || m.name),
        impactFooter: background ? '公共背景：' + background.slice(0, 160) + (background.length > 160 ? '…' : '') : undefined,
        warning: warning + (dirty ? '导入成功后会放弃当前未保存的场景草稿。' : ''),
      })) return
      await save({ type: 'scene.import', file: parsed.data, confirmedMissingBookIds: [...missing.worldBooks] })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导入场景失败') }
    finally { setBusy(false) }
  }
  const submit = async () => {
    setError('')
    const next = { ...options, members: options.members && Object.fromEntries(Object.entries(options.members).filter(([id]) => ids.includes(id))) }
    const owned = (o?: SceneOptions) => [...o?.instances ?? [], ...Object.values(o?.members ?? {}).flatMap(m => m.instances ?? [])]
    const removed = owned(scene?.options).filter(i => !owned(next).some(n => n.instanceId === i.instanceId))
    if (removed.length && !await ask({ title: '移除场景内的模块？', description: `将移除：${removed.map(i => i.name).join('、')}。对应的动态记忆、状态和授权也会清除。原实体不受影响。`, confirmLabel: '移除并保存', destructiveIcon: true })) return
    setBusy(true)
    try {
      if (session) await save({ type: 'session.members', sessionId: session.id, version: session.version, memberIds: ids, history })
      else if (scene) await save({ type: 'scene.save', id: scene.id, revision: scene.revision, name, background, memberIds: ids, options: next })
      else await save({ type: 'scene.create', memberIds: ids, name, background, options: next })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '未能保存场景') }
    finally { setBusy(false) }
  }
  const remove = async (scene: Scene) => {
    setBusy(true); setError('')
    try { if (await deleteScene(scene)) close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景未删除') }
    finally { setBusy(false) }
  }
  const title = scene ? '场景设置' : session ? '邀请成员' : '新建多人会话'
  const submitButton = <Button disabled={busy || !!batch || ids.length < (session ? 2 : 1)} onClick={() => void submit()}>{session ? '邀请加入' : scene ? '保存场景' : '开始聊天'}</Button>
  if (session) return <><Dialog title={title} className="scene-editor" onClose={() => void cancel()} footer={<>
    {error && <p className="error-box" role="alert">{error}</p>}
    <div className="app-dialog-actions"><Button variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>{submitButton}</div>
  </>}><fieldset disabled={busy}><SettingsSection title="成员与发言顺序">
    <SceneMembers state={state} ids={ids} change={setIds} requiredId={session.entityId} />
    {ids.length > 1 && <HistoryChoice value={history} change={setHistory} />}
  </SettingsSection></fieldset></Dialog>{confirmDialog}</>
  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} returnLabel="返回场景设置" close={() => setManage(undefined)} />
  const back = catalog ? { label: '返回模块装配', action: () => setCatalog(false) }
    : editing ? { label: '返回成员设置', action: () => setEditing(false) }
    : member ? { label: '返回场景设置', action: () => setMemberId(undefined) } : undefined
  const panelProps = (id: EntityEditorTab) => ({ id: `${editorId}-${id}`, role: 'tabpanel', 'aria-labelledby': `${editorId}-${id}-tab`, hidden: tab !== id })
  return <><Dialog bare title={catalog ? '添加模块' : member ? `${member.name} · ${editing ? '独立装配' : '成员设置'}` : title} className="module-editor-dialog scene-configuration"
    {...(back ? { back } : { onClose: () => void cancel() })}
    headerContent={!back && <fieldset className="module-editor-top" disabled={busy}><ModuleEditorTabs entity initial={!!scene} editorId={editorId} label="场景设置内容" tab={tab} change={setTab} /></fieldset>}>
    <fieldset className="module-editor-form" disabled={busy}>
      {!back && <>
        <section {...panelProps('basic')} className="module-editor-basic module-editor-tab-panel">
          <SettingsSection title={scene ? '默认成员与发言顺序' : '成员与发言顺序'}>
            <p className="hint">默认阵容用于新会话。移出名册会清除成员在此场景的独立设置，不会让成员离开已有会话。</p>
            <SceneMembers state={state} sceneId={scene?.id} batch={batch} setBatch={setBatch} ids={ids} change={setIds} edit={setMemberId} options={options} assign={(targets, group) => {
              const members = { ...options.members }
              for (const id of targets) members[id] = { ...members[id], group: group || undefined }
              patch({ members })
            }} />
          </SettingsSection>
          <SettingsSection><details className="settings-disclosure" open={scene ? true : undefined}>
            <summary>场景名称与公共背景</summary><div className="grid gap-3 py-3">
              <label>场景名称<input value={name} maxLength={120} placeholder="留空则显示成员名称" onChange={event => setName(event.target.value)} /></label>
              <label>公共背景<textarea rows={3} value={background} placeholder="所有成员都知道什么？" onChange={event => setBackground(event.target.value)} /></label>
            </div></details>
            <div className="settings-field-grid"><label>新会话默认模型<select value={options.modelProfileId ?? ''} onChange={e => patch({ modelProfileId: e.target.value || undefined })}>
              <option value="">跟随全局默认</option><ModelOptions config={state.global} /></select></label>
              <HistoryChoice value={options.history ?? 'all'} change={history => patch({ history })} />
            </div>
          </SettingsSection>
        </section>
        {scene && <section {...panelProps('initial')} className="module-editor-basic module-editor-tab-panel">
          {tab === 'initial' && <InitialSessions ownerId={scene.id} state={state} save={save} close={close} dirty={dirty} />}
        </section>}
        <section {...panelProps('appearance')} className="module-editor-basic module-editor-tab-panel entity-appearance-page">
          {tab === 'appearance' && <SceneAppearance options={options} change={patch} global={state.global} />}
        </section>
      </>}
      {member && !editing && <section className="module-editor-basic"><SceneMemberProfile entity={member} state={state} options={options} change={updateMember} edit={() => setEditing(true)} /></section>}
      {catalog ? <ModulePicker scene={!editing} items={instances} modules={modules} hideExperimentalModules={state.global.hideExperimentalModules} add={(m, start) => {
        const instanceId = crypto.randomUUID()
        change([...instances, { instanceId, moduleId: m.moduleId, configVersion: m.configVersion, name: start?.name ?? m.name, enabled: true, config: structuredClone(start?.config ?? m.defaultConfig) }])
        select(instanceId); setCatalog(false)
      }} /> : (editing || !member) && <section className="module-editor-main" {...(!editing && panelProps('modules'))}>
        {!editing && <SceneFieldScopes state={state} options={options} change={patch} />}
        <ModuleAssembly key={memberId ?? 'scene'} mode="entity" sceneMemberFields={editing ? undefined : options.memberFields ?? []} items={instances} change={change} contentOwner={{ name: owner.name, appearance: owner.appearance, imageLibrary: owner.imageLibrary }}
          selectedId={instances.some(i => i.instanceId === selected) ? selected : instances[0]?.instanceId ?? null} select={select} modules={modules} installedIds={installed.map(i => i.instanceId)} identity={i => i.instanceId}
          openCatalog={() => setCatalog(true)} global={state.global} books={state.global.worldBooks} persona={state.global.personas.find(p => p.id === state.global.defaultUserPersonaId)}
          manageStatusPanels={() => setManage('module:status-panel')} manageBooks={() => setManage('module:world-books')} manageVoices={() => setManage('module:character-speech')}
          storeCharacter={(profile, done) => { void save({ type: 'character-profile.add', profile }).then(done).catch((e: Error) => setError(e.message)) }} />
      </section>}
      {!catalog && <footer className="module-editor-footer">
        {error && <p role="alert" className="error-box">{error}</p>}
        <div className="module-editor-footer-bar">
          {back ? <><span className="hint">返回保留草稿，保存场景后一并生效。</span><Button onClick={back.action}>完成</Button></> : <>
            {!scene && !batch && <>
              <input hidden ref={sceneInput} type="file" accept=".json,application/json" aria-label="场景 JSON 文件" onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void importScene(file)
              }} />
              <Button variant="secondary" onClick={() => sceneInput.current?.click()}>从文件导入场景</Button>
            </>}
            {batch ? <span className="hint">请在基本信息中应用或取消分组操作。</span> : scene && <button type="button" className="text-button danger-button" onClick={() => void remove(scene)}>删除场景</button>}
            <div className="module-editor-footer-group"><Button variant="secondary" onClick={() => void cancel()}>取消</Button>{submitButton}</div>
          </>}
        </div>
      </footer>}
    </fieldset>
  </Dialog>{confirmDialog}</>
}
