import { SettingsSection, SettingSwitch } from '../components/ui/settings'
import { useId, useState } from 'react'
import { AlertTriangle, ArrowUpRight, ChevronRight, FolderOpen, X } from 'lucide-react'
import { sceneMember, type ChatCommand, type SessionChatState } from '@chatsupi/core/chat-contracts'
import { defaultAutoReplyLimit, maxAutoReplyLimit, normalizeSessionSettings, resolveReplyDisplayMode, sessionThinkingOverride, withSessionThinkingOverride, type ReplyDisplayMode } from '@chatsupi/core/configuration'
import type { VisualLook } from '@chatsupi/core/visuals'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { speechConnection, activeSpeech, speechModuleConfig } from '@chatsupi/core/speech'
import { Button, IconButton } from '../components/ui/button'
import { SessionMacroFields, sessionMacroNames, useMacroDraft } from './CustomMacros'
import { WorldBookActivitySection } from './WorldBookActivity'
import type { WorldBookPreview } from '@chatsupi/core/world-books'
import type { ScopeActions } from './SettingsWorkspace'
import { SettingsPane, SettingsActions } from '../components/ui/settings-dialog'
import { memberSettings, moduleSources, sessionPages, type SessionPage, type SessionTarget, type SettingsTarget } from './settings-targets'
import { EntityAvatar } from './Appearance'
import { SessionTitleEditor } from './SessionTitleEditor'
import { SceneMembers, HistoryChoice } from './SceneMembers'
import { ModelOptions } from './ModelOptions'
import { ReadingLayoutField, ReplyDisplayField } from './ReplyDisplayField'
import { SessionVisualFields, type useSessionVisuals } from './SessionVisuals'
import { enabledWorldBookBinding, useWorldBookSelection, WorldBookSelectionFields } from './SessionWorldBooks'
import { thinkingCapabilitySummary, thinkingDefaultSummary, thinkingLevelLabel } from './thinking'
import './settings-polish.css'

export function SessionSettings({ state, sessionVisuals, save, scope, target, nextBooks, hasDraft }: {
  state: SessionChatState; sessionVisuals?: ReturnType<typeof useSessionVisuals>; target: SessionTarget; scope: ScopeActions
  save: (command: ChatCommand) => Promise<void>; nextBooks?: WorldBookPreview | null; hasDraft?: boolean
}) {
  const { editorId, navigate } = scope
  const page = target.page ?? 'basic'
  const [renaming, rename] = useState(false)
  const link = (next?: SettingsTarget) => { if (next) navigate(next, true) }
  const session = state.session
  const entity = state.currentEntity
  const [initialScene, setInitialScene] = useState(session.scene)
  const memberId = session.entityId
  const macros = useMacroDraft(session)
  const [history, setHistory] = useState(initialScene?.options?.history ?? 'all')
  const [memberIds, setMemberIds] = useState(initialScene?.memberIds ?? [])
  const [situation, setSituation] = useState(initialScene?.situation ?? '')
  const [autoReplyLimitText, setAutoReplyLimitText] = useState(() => String(session.settings.autoReplyLimit ?? defaultAutoReplyLimit))
  const autoReplyLimit = Number(autoReplyLimitText)
  const limitChanged = memberIds.length > 1 && autoReplyLimit !== (session.settings.autoReplyLimit ?? defaultAutoReplyLimit)
  const limitInvalid = memberIds.length > 1 && (!Number.isInteger(autoReplyLimit) || autoReplyLimit < 1 || autoReplyLimit > maxAutoReplyLimit)
  const sceneChanged = !!initialScene && (JSON.stringify(memberIds) !== JSON.stringify(initialScene.memberIds) || situation !== initialScene.situation)
  const [patch, setPatch] = useState<Partial<typeof session.settings>>({})
  const [busy, setBusy] = useState(false), [picking, setPicking] = useState(false), [error, setError] = useState('')
  const settings = normalizeSessionSettings({ ...session.settings, ...patch })
  const setSettings = (value: typeof settings | ((current: typeof settings) => typeof settings)) => {
    const next = normalizeSessionSettings(typeof value === 'function' ? value(settings) : value)
    const keys = new Set([...Object.keys(next), ...Object.keys(session.settings)] as (keyof typeof settings)[])
    setPatch(Object.fromEntries([...keys].filter(k => JSON.stringify(next[k]) !== JSON.stringify(session.settings[k])).map(k => [k, next[k]])))
  }
  const [tempDraft, setTempDraft] = useState<VisualLook>()
  const worldBooks = enabledWorldBookBinding(entity, state.modules, state.moduleIssues)
  const speech = entity && activeSpeech(entity, session)
  const speechService = speechConnection(state.global.speechService)
  const allowDirection = !state.global.speechService?.active || !!speechModuleConfig.safeParse(speech?.config).data?.speakers.length
  const speechMode = settings.speech?.instanceId === speech?.instanceId && settings.speech?.baseUrl === speechService?.baseUrl && (settings.speech?.provider ?? 'local') === speechService?.provider ? settings.speech?.mode : undefined
  const bookSelection = useWorldBookSelection(session, worldBooks)
  const directoryId = useId()
  const autoReplyLimitHelpId = useId()
  const run = state.active.find(item => item.sessionId === session.id)
  const active = state.sceneTurn !== null || !!run
  const changed = (...keys: (keyof typeof settings)[]) => keys.some(k => JSON.stringify(settings[k]) !== JSON.stringify(session.settings[k]))
  const layoutChanged = changed('replyDisplayMode', 'readingLayout')
  const visualChanged = changed('sceneBackgroundId', 'visualPins')
  const speechChanged = changed('speech', 'speechDirectionModelProfileId')
  const modified: string[] = []
  if (limitChanged || sceneChanged || changed('allowHandoff', 'autoHandoff', 'sceneSpeakerMode')) modified.push('members')
  if (changed('modelProfileId', 'thinkingLevels', 'userPersonaId')) modified.push('model')
  if (bookSelection.dirty || macros.changed || changed('workspaceDirectory', 'toolHistoryMode')) modified.push('context')
  const otherChanged = !!modified.length || speechChanged
  if (layoutChanged || visualChanged || speechChanged || tempDraft) modified.push('display')
  const hasChanges = modified.length > 0
  const selectedModel = state.global.models.find((item) => item.id === settings.modelProfileId)
  const selectedConnection = selectedModel ? state.global.connections.find((item) => item.id === selectedModel.connectionId) : undefined
  const missingCredential = !!selectedConnection && selectedConnection.authMode !== 'none' && !state.connectionCredentials[selectedConnection.id]
  const selectedPersona = settings.userPersonaId ? state.global.personas.find((item) => item.id === settings.userPersonaId) : undefined
  const usesWorkspace = (session.scene ? session.scene.memberIds.flatMap(id => state.memberViews?.[id]?.entity ?? []) : [entity]).some(member => member.instances.some(instance => state.modules.some(module => module.moduleId === instance.moduleId && module.usesWorkspaceDirectory)))
  const directoryChanged = (settings.workspaceDirectory ?? null) !== (session.settings.workspaceDirectory ?? null)
  const sessionGrantCount = state.toolGrants.filter(grant => grant.duration === 'session').length
  const capability = state.modelThinking[settings.modelProfileId]
  const thinkingMode = capability?.mode ?? 'levels'
  const modelDefault = selectedModel?.thinkingLevel ?? null
  const currentThinking = sessionThinkingOverride(settings)
  const showAutoOption = modelDefault !== null || currentThinking === 'auto'
  const availableLevels = capability?.supported ? capability.levels : []
  const invalidOverride = currentThinking !== undefined && currentThinking !== 'auto'
    && (!capability?.supported || !availableLevels.includes(currentThinking))
  const updateThinking = (value: string) => {
    setSettings(withSessionThinkingOverride(settings, value === '' ? undefined : value as SessionThinkingLevel))
  }
  const pickDirectory = async () => {
    if (picking || busy || active) return
    setPicking(true); setError('')
    try {
      const picked = await window.chatsupiChat.pickDirectory(settings.workspaceDirectory)
      if (picked !== null) setSettings((current) => ({ ...current, workspaceDirectory: picked }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : '选择文件夹失败') }
    finally { setPicking(false) }
  }
  const bookInvalid = bookSelection.dirty && !bookSelection.canSave
  const waiting = busy || picking
  const invalidMembers = !!session.scene && (!memberIds.length || limitInvalid)
  const booksOnly = bookSelection.dirty && !macros.changed && !sceneChanged && !limitChanged && !Object.keys(patch).length
  const disabled = waiting || invalidMembers || bookInvalid || (active && ((otherChanged && !booksOnly) || !hasChanges))
  const submit = async (finish: boolean) => {
    if (disabled) return
    if (!hasChanges) { if (finish) scope.finish(); return }
    setBusy(true); setError('')
    try {
      if (sceneChanged && (JSON.stringify(initialScene.memberIds) !== JSON.stringify(session.scene?.memberIds) || initialScene.situation !== session.scene?.situation)) throw new Error('本场成员或情况已更新，请重新打开会话设置。')
      if (macros.stale) throw new Error('发言成员已变化，请重新打开会话设置。')
      if (otherChanged && !selectedModel) throw new Error('所选模型已移除，请重新选择。')
      const target = { sessionId: session.id, version: session.version }
      if (booksOnly && bookSelection.selection) {
        await save({ type: 'module.select-resources', ...target, ...(session.scene && { memberId }), ...bookSelection.selection })
      } else if (layoutChanged && !visualChanged && !otherChanged) {
        await save({ type: 'session.display', ...target, mode: settings.replyDisplayMode ?? null, readingLayout: settings.readingLayout ?? null })
      } else if (otherChanged || visualChanged) {
        const member = bookSelection.dirty || macros.changed ? {
          id: memberId, books: bookSelection.dirty ? bookSelection.selection : undefined, customMacros: macros.changed ? macros.saved : undefined,
        } : undefined
        await save({ type: 'session.settings', ...target, settings: limitChanged ? { ...settings, autoReplyLimit } : settings, member,
          ...(sceneChanged ? { scene: { memberIds, situation, history } } : {}) })
      }
      bookSelection.reset()
      macros.reset()
      setPatch({})
      if (initialScene) setInitialScene({ ...initialScene, memberIds, situation })
      if (tempDraft !== undefined) { sessionVisuals?.replace(tempDraft); setTempDraft(undefined) }
      if (finish) scope.finish()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') } finally { setBusy(false) }
  }
  const scene = state.scenes.find(item => item.id === session.scene?.id)
  const summary = state.sessions.find(item => item.id === session.id)
  const owner = state.entities.find(item => item.id === session.entityId)
  const pages = sessionPages.filter(p => session.scene || p.id !== 'members')
  const category = pages.find(p => p.id === page)!.label
  const originals = new Map(state.entities.map(item => [item.id, item]))
  const panel = (id: SessionPage) => ({ role: 'tabpanel', className: 'settings-content', id: `${editorId}-${id}`, 'aria-labelledby': `${editorId}-${id}-tab`, hidden: page !== id })
  return <><SettingsPane title="会话设置" className="session-settings-dialog" category={category} busy={waiting}
    issue={invalidMembers ? 'members' : bookInvalid ? 'context' : undefined} modified={modified} onSave={() => { if (hasChanges) void submit(false) }}
    heading={<div className="settings-page-summary"><h3>{category}</h3><p className="truncate" title={session.title}>仅用于「{session.title}」</p></div>}>
    {active && <p className="warning-box settings-feedback">生成期间可修改对话显示，或单独调整下次使用的世界书。</p>}
    <section {...panel('basic')}>
      <SettingsSection title="会话标题" action={<button className="text-button" disabled={!summary} onClick={() => rename(true)}>重命名会话</button>}>
        <p className="wrap-anywhere">{session.title}</p>
      </SettingsSection>
      {scene ? <SettingsSection title="所属场景" action={<button className="text-button" onClick={() => link({ kind: 'scene-settings', scene })}>场景设置</button>}>
        <p className="wrap-anywhere">{scene.name || session.scene?.memberIds.map(id => session.scene!.names[id]).join('、')}</p>
        <button className="text-button justify-self-start" onClick={() => navigate({ ...target, page: 'members' })}>本场成员与情况</button>
      </SettingsSection> : owner && <SettingsSection title="单聊实体" action={<button className="text-button" onClick={() => link({ kind: 'entity', entity: owner, page: 'basic' })}>实体设置</button>}>
        <p className="wrap-anywhere">{owner.name}</p>
      </SettingsSection>}
      <p className="hint">重命名和关联设置单独保存，不会提交本页草稿。</p>
    </section>
    {session.scene && <fieldset {...panel('members')} disabled={active}>
      <SettingsSection title="成员与发言顺序"><SceneMembers options={scene?.options} roster={scene?.memberIds} state={state} sceneId={initialScene?.id} ids={memberIds} change={setMemberIds} edit={id => link(memberSettings(state, scene, id))} />
        {memberIds.some(id => !initialScene?.memberIds.includes(id)) && <HistoryChoice value={history} change={setHistory} />}
      </SettingsSection>
      {memberIds.length > 1 && <SettingsSection title="发言方式">
        <div className="settings-rows">
          <label className="setting-row">下一位发言者<select className="settings-choice" value={settings.sceneSpeakerMode ?? 'round-robin'} onChange={event => setSettings({ ...settings, sceneSpeakerMode: event.target.value === 'model' ? 'model' : undefined })}>
            <option value="round-robin">按顺序轮流</option>
            <option value="model">由模型选择</option>
          </select></label>
          <label className="setting-row">允许成员移交发言<input type="checkbox" className="settings-switch" checked={settings.allowHandoff !== false}
            onChange={event => setSettings({ ...settings, allowHandoff: event.target.checked })} /></label>
          <label className="setting-row">允许移交后自动接话<input type="checkbox" className="settings-switch" disabled={settings.allowHandoff === false} checked={settings.autoHandoff !== false}
            onChange={event => setSettings({ ...settings, autoHandoff: event.target.checked })} /></label>
          <p className="hint">移交只影响下一位，不改变成员顺序。自动接话会继续请求模型，连续移交共用下方上限。</p>
          <div>
            <label className="setting-row">每次自动接话上限<input type="number" inputMode="numeric" min={1} max={maxAutoReplyLimit} step={1} required
              value={autoReplyLimitText} onChange={event => setAutoReplyLimitText(event.target.value)}
              aria-describedby={autoReplyLimitHelpId} aria-invalid={limitInvalid || undefined} /></label>
            <p id={autoReplyLimitHelpId} className="hint mt-1" role={limitInvalid ? 'alert' : undefined}>
              {limitInvalid ? `请输入 1 到 ${maxAutoReplyLimit} 之间的整数。` : `1–${maxAutoReplyLimit} 条回复`}
            </p>
          </div>
        </div>
        {settings.sceneSpeakerMode === 'model' && <p className="hint">选人会额外请求一次会话模型，使用本场情况和近期公共对话。手动点名优先。</p>}
      </SettingsSection>}
      <div><label>本场情况<textarea data-settings-focus={target.focus === 'situation' || undefined} rows={3} value={situation} onChange={event => setSituation(event.target.value)} placeholder="例如：今晚在渡口核实水位。" aria-describedby="scene-situation-help" /></label>
        <p id="scene-situation-help" className="hint mt-1">只用于这段对话，所有在场成员都能看到。</p></div>
    </fieldset>}
    <fieldset {...panel('model')} disabled={active}>
      <SettingsSection title="会话模型" aria-label="会话模型" action={<button type="button" className="text-button settings-manage-link" onClick={() => link({ kind: 'global', initialPage: 'models', initialConnectionId: selectedConnection?.id })}>管理模型配置<ArrowUpRight size={13} aria-hidden="true" /></button>}>
        <div className="settings-rows">
          <label className="setting-row">使用模型<select data-settings-focus={target.focus === 'model' || undefined} value={settings.modelProfileId} onChange={(event) => setSettings({ ...settings, modelProfileId: event.target.value })}><ModelOptions config={state.global} /></select></label>
          <label className="setting-row">本会话思考强度<select className="settings-choice" disabled={!capability?.supported && currentThinking === undefined} value={currentThinking ?? ''} onChange={(event) => updateThinking(event.target.value)}>
            <option value="">跟随模型默认（{thinkingDefaultSummary(modelDefault, thinkingMode)}）</option>
            {showAutoOption && <option value="auto">跟随服务端默认（不发送思考参数）</option>}
            {invalidOverride && <option value={currentThinking}>{thinkingLevelLabel(currentThinking as Exclude<SessionThinkingLevel, 'auto'>, thinkingMode)}（当前模型不支持）</option>}
            {availableLevels.map((level) => <option key={level} value={level}>{thinkingLevelLabel(level, thinkingMode)}</option>)}
          </select></label>
        </div>
        {selectedConnection?.id !== state.global.models.find(m => m.id === session.settings.modelProfileId)?.connectionId && (state.toolGrants.length > 0 || state.toolGroups.some(group => !group.otherVersion)) && <p className="warning-box">切换连接后只使用目标连接的授权。参与上下文的工具历史仍可能发给新模型，可在「跨轮工具历史」中排除。</p>}
        {missingCredential && <div className="settings-inline-alert" role="status">
          <div className="settings-inline-alert-copy">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>所选模型所属连接「{selectedConnection.name}」{selectedConnection.kind === 'chatgpt-subscription' ? '尚未登录 ChatGPT，登录后才能发送请求。' : '尚未配置 API Key，配置后才能发送请求。'}</span>
          </div>
          <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => link({ kind: 'global', initialPage: 'models', showModelConnection: true, initialConnectionId: selectedConnection.id })}>去配置凭据</Button>
        </div>}
        {invalidOverride && <p className="warning-box">当前会话覆盖的思考强度不被所选模型支持，请改为跟随模型默认或选择支持的档位。</p>}
        <p className="hint">{capability ? `${thinkingCapabilitySummary(capability)}。` : ''}仅影响本会话下一次请求；启用后可在输入框下方快捷切换。</p>
      </SettingsSection>
      {scene && <SettingsSection title="在场成员的发言模型">
        {memberIds.map(id => {
          const original = originals.get(id)
          if (!original) return null
          const member = sceneMember(original, scene.options)
          const independent = scene.options?.members?.[id]?.modelProfileId
          const model = state.global.models.find(item => item.id === (independent ?? settings.modelProfileId))
          const editable = scene.memberIds.includes(id)
          return <button type="button" className="setting-row" key={id} aria-label={`修改${member.name}的发言模型`} disabled={!editable} onClick={() => link({ kind: 'scene-settings', scene, memberId: id, focus: 'model' })}>
            <span className="flex min-w-0 items-center gap-2"><EntityAvatar entity={member} /><span className="truncate">{member.name}</span></span>
            <span className="flex min-w-0 items-center gap-2"><small className="hint shrink-0">{independent ? '场景指定' : '跟随会话'}</small><span className="truncate">{model?.name}</span>{editable && <ChevronRight size={14} />}</span>
          </button>
        })}
        <p className="hint">会话模型用于选人和未单独指定模型的成员。点成员可修改其在整个场景中的发言模型。</p>
        {memberIds.some(id => !scene.memberIds.includes(id)) && <p className="hint">名册外的临时成员跟随会话模型。如需单独指定，请先在场景的默认阵容中加入该成员。</p>}
      </SettingsSection>}
      <SettingsSection title="用户人设" aria-label="会话用户人设" action={<button type="button" className="text-button settings-manage-link" onClick={() => link({ kind: 'global', initialPage: 'module:user-persona' })}>管理用户人设<ArrowUpRight size={13} aria-hidden="true" /></button>}>
        <label className="setting-row">使用用户人设<select data-settings-focus={target.focus === 'persona' || undefined} value={settings.userPersonaId ?? ''} onChange={(event) => setSettings({ ...settings, userPersonaId: event.target.value || null })}><option value="">不选择</option>{state.global.personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name || '未命名人设'}</option>)}</select></label>
        {selectedPersona && <div className="session-persona-preview">
          <p className="line-clamp-3" title={selectedPersona.description || undefined}>{selectedPersona.description.trim() || '此人设尚未填写身份与背景说明。'}</p>
        </div>}
        <p className="hint">实体需装配并启用用户人设模块才会提供对应上下文。不选择人设时，使用 <code>{'{{user}}'}</code> 的模板需要修正或关闭。</p>
      </SettingsSection>
    </fieldset>
    <section {...panel('display')}>
      <SettingsSection title="对话显示">
        <fieldset disabled={busy || picking} className="settings-rows">
          <ReadingLayoutField value={settings.readingLayout} change={readingLayout => setSettings({ ...settings, readingLayout })}
            inherit={session.scene ? '默认（标准对话）' : `跟随实体（当前：${entity.appearance?.readingLayout === 'continuous' ? '连续阅读' : '标准对话'}）`} />
          <ReplyDisplayField value={settings.replyDisplayMode} entityDefault={resolveReplyDisplayMode(entity?.replyDisplayMode)}
            change={(replyDisplayMode: ReplyDisplayMode | undefined) => setSettings({ ...settings, replyDisplayMode })} />
          <SessionVisualFields state={state} settings={settings} temp={tempDraft ?? sessionVisuals?.temp ?? {}} persistentOnly={!sessionVisuals} focusBackground={target.focus === 'background'}
            change={(next, temp) => {
              setSettings(next)
              if (sessionVisuals) setTempDraft(JSON.stringify(temp) === JSON.stringify(sessionVisuals.temp) ? undefined : temp)
            }} />
        </fieldset>
      </SettingsSection>
      <fieldset disabled={active}>
        {speech && <SettingsSection title="角色语音" aria-label="角色语音">
          <label className="setting-row">回复语音模式<select className="settings-choice" value={speechMode ?? 'manual'} onChange={(event) => {
            const mode = event.target.value
            setSettings({ ...settings, speech: (mode === 'generate' || mode === 'play') && speechService?.baseUrl
              ? { instanceId: speech.instanceId, baseUrl: speechService.baseUrl, provider: speechService.provider === 'local' ? undefined : speechService.provider, mode, ...(speechMode && settings.speech?.direct ? { direct: true } : {}) } : undefined })
          }}>
            <option value="manual">仅手动生成</option>
            <option value="generate" disabled={!speechService?.baseUrl || !speechService.model}>自动生成，手动播放</option>
            <option value="play" disabled={!speechService?.baseUrl || !speechService.model}>自动生成并播放</option>
          </select></label>
          {allowDirection && <><label className="setting-row">默认表演指导模型<select value={settings.speechDirectionModelProfileId ?? ''}
            onChange={(event) => setSettings({ ...settings, speechDirectionModelProfileId: event.target.value || undefined })}>
            <option value="">跟随会话聊天模型</option>
            {settings.speechDirectionModelProfileId && !state.global.models.some(({ id }) => id === settings.speechDirectionModelProfileId)
              && <option value={settings.speechDirectionModelProfileId} disabled>已删除的指导模型（请重选）</option>}
            <ModelOptions config={state.global} />
          </select></label>
          <p className="hint">用于本会话的表演指导，不影响聊天模型。手动合成时可以临时更换。</p>
          {speechMode && settings.speech && <SettingSwitch label={state.global.speechService?.active ? '自动匹配说话人' : '自动拟写表演指导'} checked={settings.speech.direct === true}
            description="将本次回复正文、待朗读台词和会话中启用的角色设定发给所选指导模型。不发送聊天历史或参考音频。"
            change={(enabled) => setSettings({ ...settings, speech: { ...settings.speech!, direct: enabled ? true : undefined } })} />}
          </>}
          <p className="hint">只处理新完成回复的台词，不补跑历史消息。{speechService?.baseUrl && <>自动生成会向 <code>{speechService.baseUrl}</code> 发送{speechService.provider === 'local' ? '参考音频和台词' : '所选音色 ID 和台词'}。</>}
            {settings.speech && !speechMode && ' 语音服务地址或模块已变化，自动生成已暂停。'}</p>
        </SettingsSection>}
      </fieldset>
    </section>
    <fieldset {...panel('context')}>
      <SettingsSection title="上下文" aria-label="会话上下文">
        <label className="setting-row">跨轮工具历史<select disabled={active} className="settings-choice" value={settings.toolHistoryMode ?? 'selected'}
          onChange={(event) => setSettings({ ...settings, toolHistoryMode: event.target.value === 'none' ? 'none' : undefined })}>
          <option value="selected">沿用逐条选择</option>
          <option value="none">不带历史工具调用</option>
        </select></label>
        <p className="hint">工具历史跟随采用的回复版本。此设置只控制新一轮是否收到历史调用、结果及附带思考，不影响同一轮工具反馈或执行记录。</p>
      </SettingsSection>
      {bookSelection.dirty && !bookSelection.binding && <p className="warning-box" role="alert">发言成员已变更，或选书来源已移除或停用。<button className="text-button" onClick={bookSelection.reset}>放弃本次选书</button></p>}
      {worldBooks && bookSelection.binding && <fieldset tabIndex={-1} data-settings-focus={target.focus === 'books' || undefined} disabled={waiting} className="settings-section" aria-label="会话世界书">
        <div className="settings-section-heading"><h3>世界书</h3><button type="button" className="text-button settings-manage-link" onClick={() => link({ kind: 'global', initialPage: `module:${worldBooks.moduleId}` })}>管理世界书库<ArrowUpRight size={13} aria-hidden="true" /></button></div>
        <div className="wb-activity-stack">
          {run && <WorldBookActivitySection title="本次生成使用" activity={{ ok: true, books: run.worldBooks }} live />}
          <WorldBookActivitySection title="下一次预计使用" activity={nextBooks ?? null} includesDraft={hasDraft} stale={bookSelection.dirty} />
        </div>
        <WorldBookSelectionFields binding={worldBooks} sources={moduleSources(state, scene)} books={state.global.worldBooks ?? []} selection={bookSelection} />
        <div className="flex items-center gap-3 mt-2">
          <span className="hint" role="status">{bookSelection.dirty ? '将随底部「保存会话设置」一并生效。' : '仅影响本会话的下一次生成。'}</span>
        </div>
      </fieldset>}
      <fieldset disabled={active} data-settings-focus={target.focus === 'macros' || undefined} tabIndex={-1}>
        <SettingsSection title="自定义宏">
          <SessionMacroFields session={session} names={sessionMacroNames(state.preview)} draft={macros} />
        </SettingsSection>
      </fieldset>
      <fieldset disabled={active}><SettingsSection title="工作目录" aria-label="会话工作目录">
        <div className="directory-field">
          <label className="sr-only" htmlFor={directoryId}>本会话工作目录</label>
          <div className="directory-input-row">
            <input id={directoryId} data-settings-focus={target.focus === 'directory' || undefined} placeholder="填写本机绝对目录，或点击右侧选择文件夹" value={settings.workspaceDirectory ?? ''} onChange={(event) => setSettings({ ...settings, workspaceDirectory: event.target.value || null })} />
            <Button type="button" variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => void pickDirectory()}>
              <FolderOpen size={14} aria-hidden="true" />{picking ? '选择中…' : '选择文件夹'}
            </Button>
            {settings.workspaceDirectory && <IconButton size="md" aria-label="清空工作目录" title="清空工作目录" onClick={() => setSettings({ ...settings, workspaceDirectory: null })}>
              <X size={14} aria-hidden="true" />
            </IconButton>}
          </div>
        </div>
        {directoryChanged && sessionGrantCount > 0 && <p className="warning-box">修改工作目录后保存，将撤销本会话受影响文件工具的已保存授权（当前会话共 {sessionGrantCount} 项授权）。</p>}
        <p className="hint">文件工具在此目录内访问文件，命令行从此目录启动。选择目录不等于批准执行。{!usesWorkspace && ' 当前实体还没有使用工作目录的模块。'}</p>
      </SettingsSection></fieldset>
    </fieldset>
    <footer className="app-dialog-footer">
      {error && <p role="alert" className="error-box">{error}</p>}
      <SettingsActions label="保存会话设置" disabled={disabled} changed={hasChanges} submit={submit} cancel={scope.close} />
    </footer>
  </SettingsPane>
  {renaming && summary && <SessionTitleEditor session={summary} save={save} returnLabel="返回会话设置" close={() => rename(false)} />}</>
}
