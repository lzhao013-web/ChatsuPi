import { useId, useState } from 'react'
import { AlertTriangle, ArrowUpRight, FolderOpen, Pencil, X } from 'lucide-react'
import type { ChatCommand, SessionChatState } from '@chatsupi/core/chat-contracts'
import { defaultAutoReplyLimit, maxAutoReplyLimit, normalizeSessionSettings, sessionThinkingOverride, withSessionThinkingOverride, type SessionSettings as Settings } from '@chatsupi/core/configuration'
import type { VisualLook } from '@chatsupi/core/visuals'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { selectedSpeechPreset, speechConnection, activeSpeech, speechModuleConfig, speechModeMatches } from '@chatsupi/core/speech'
import type { WorldBookPreview } from '@chatsupi/core/world-books'
import { Button, IconButton } from '../components/ui/button'
import { SettingsSection, SettingSelect, SettingSwitch } from '../components/ui/settings'
import { SettingsPane, SettingsActions } from '../components/ui/settings-dialog'
import { SessionMacroFields, sessionMacroNames, useMacroDraft } from './CustomMacros'
import { WorldBookActivitySection } from './WorldBookActivity'
import type { ScopeActions } from './SettingsWorkspace'
import { moduleSources, sessionPages, type SessionPage, type SessionTarget, type SettingsTarget } from './settings-targets'
import { EntityAvatar } from './Appearance'
import { SessionTitleEditor } from './SessionTitleEditor'
import { SceneAvatar } from './SceneEditor'
import { SessionMembers, HistoryChoice } from './SceneMembers'
import { sceneLabel } from './entity-library'
import { ModelOptions } from './ModelOptions'
import { SessionVisualFields, type useSessionVisuals } from './SessionVisuals'
import { enabledWorldBookBinding, useWorldBookSelection, WorldBookSelectionFields } from './SessionWorldBooks'
import { thinkingDefaultSummary, thinkingLevelLabel } from './thinking'
import './settings-polish.css'

function ManageLink({ label, open }: { label: string; open: () => void }) {
  return <button type="button" className="text-button settings-manage-link" onClick={open}>{label}<ArrowUpRight size={13} aria-hidden="true" /></button>
}

function SpeechFields({ state, settings, change, disabled }: {
  state: SessionChatState; settings: Settings; change: (settings: Settings) => void; disabled: boolean
}) {
  const speech = activeSpeech(state.currentEntity, state.session)
  if (!speech) return null
  const module = speechModuleConfig.safeParse(speech.config).data
  const preset = module && selectedSpeechPreset(state.global, module.presetId)
  const service = speechConnection(preset)
  const allowDirection = service?.provider === 'local' || !!module?.speakers.length
  const speechMode = settings.speech && speechModeMatches(settings.speech, speech.instanceId, preset) ? settings.speech.mode : undefined
  const paused = !!settings.speech && !speechMode
  return <SettingsSection title="角色语音">
    <fieldset disabled={disabled} className="grid gap-3">
      <div className="settings-field-grid">
        <label>回复语音模式<select value={paused ? 'paused' : speechMode ?? 'manual'} onChange={event => {
          const mode = event.target.value
          change({ ...settings, speech: (mode === 'generate' || mode === 'play') && service?.baseUrl
            ? { instanceId: speech.instanceId, presetId: preset?.id, baseUrl: service.baseUrl, provider: service.provider === 'local' ? undefined : service.provider, mode, ...(speechMode && settings.speech?.direct ? { direct: true } : {}) } : undefined })
        }}>
          {paused && <option value="paused" disabled>自动生成已暂停</option>}
          <option value="manual">仅手动生成</option>
          <option value="generate" disabled={!service?.baseUrl || !service.model}>自动生成，手动播放</option>
          <option value="play" disabled={!service?.baseUrl || !service.model}>自动生成并播放</option>
        </select></label>
        {allowDirection && <label>默认表演指导模型<SettingSelect value={settings.speechDirectionModelProfileId ?? ''}
          onChange={event => change({ ...settings, speechDirectionModelProfileId: event.target.value || undefined })}>
          <option value="">跟随会话聊天模型</option>
          {settings.speechDirectionModelProfileId && !state.global.models.some(({ id }) => id === settings.speechDirectionModelProfileId)
            && <option value={settings.speechDirectionModelProfileId} disabled>已删除的指导模型（请重选）</option>}
          <ModelOptions config={state.global} />
        </SettingSelect></label>}
      </div>
      {allowDirection && speechMode && settings.speech && <SettingSwitch label={service?.provider === 'local' ? '自动拟写表演指导' : '自动匹配说话人'} checked={settings.speech.direct === true}
        description="将本次回复正文、待朗读台词和会话中启用的角色设定发给所选指导模型。不发送聊天历史或参考音频。"
        change={enabled => change({ ...settings, speech: { ...settings.speech!, direct: enabled ? true : undefined } })} />}
      <p className="hint wrap-anywhere">{service ? `语音预设：${preset?.name} · ${service.model}` : '请在实体的「角色语音」中选择可用的语音预设。'}</p>
      {speechMode && service && <p className="hint wrap-anywhere">只处理新回复。模型已请求语音时，哪怕你拒绝了请求，也不再自动配音。自动生成会向 <code>{service.baseUrl}</code> 发送{service.provider === 'local' ? '参考音频、逐字稿和台词' : service.provider === 'sovits' ? '服务端录音路径、参考文本和台词' : '所选音色 ID 和台词'}。{service.provider === 'minimax' && '首次使用复刻音色会收取复刻费。'}</p>}
      {paused && <p className="warning-box">语音预设、服务地址或模块已变化。恢复原配置会继续自动生成，也可以重新选择模式。</p>}
    </fieldset>
  </SettingsSection>
}

export function SessionSettings({ state, sessionVisuals, save, scope, target, nextBooks, hasDraft }: {
  state: SessionChatState; sessionVisuals?: ReturnType<typeof useSessionVisuals>; target: SessionTarget; scope: ScopeActions
  save: (command: ChatCommand) => Promise<void>; nextBooks?: WorldBookPreview | null; hasDraft?: boolean
}) {
  const { editorId, navigate } = scope
  const page = target.page ?? 'basic'
  const [renaming, rename] = useState(false)
  const link = (next: SettingsTarget) => navigate(next, true)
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
  const membersChanged = !!initialScene && JSON.stringify(memberIds) !== JSON.stringify(initialScene.memberIds)
  const situationChanged = !!initialScene && situation !== initialScene.situation
  const sceneChanged = membersChanged || situationChanged
  const [patch, setPatch] = useState<Partial<Settings>>({})
  const [busy, setBusy] = useState(false), [picking, setPicking] = useState(false), [error, setError] = useState('')
  const settings = normalizeSessionSettings({ ...session.settings, ...patch })
  const setSettings = (value: Settings) => {
    const next = normalizeSessionSettings(value)
    const keys = new Set([...Object.keys(next), ...Object.keys(session.settings)] as (keyof Settings)[])
    setPatch(Object.fromEntries([...keys].filter(k => JSON.stringify(next[k]) !== JSON.stringify(session.settings[k])).map(k => [k, next[k]])))
  }
  const [tempDraft, setTempDraft] = useState<VisualLook>()
  const worldBooks = enabledWorldBookBinding(entity, state.modules, state.moduleIssues)
  const bookSelection = useWorldBookSelection(session, worldBooks)
  const directoryId = useId(), situationHelpId = useId(), autoReplyLimitHelpId = useId()
  const run = state.active.find(item => item.sessionId === session.id)
  const active = state.sceneTurn !== null || !!run
  const changed = (...keys: (keyof Settings)[]) => keys.some(k => JSON.stringify(settings[k]) !== JSON.stringify(session.settings[k]))
  const layoutChanged = changed('replyDisplayMode', 'readingLayout')
  const visualChanged = changed('sceneBackgroundId', 'visualPins')
  const speechChanged = changed('speech', 'speechDirectionModelProfileId')
  const modified: SessionPage[] = []
  if (situationChanged || changed('modelProfileId', 'thinkingLevels', 'userPersonaId')) modified.push('basic')
  if (limitChanged || membersChanged || changed('allowHandoff', 'autoHandoff', 'sceneSpeakerMode')) modified.push('members')
  if (bookSelection.dirty || macros.changed || changed('workspaceDirectory', 'toolHistoryMode')) modified.push('context')
  if (layoutChanged || visualChanged || speechChanged || tempDraft) modified.push('display')
  const otherChanged = speechChanged || modified.some(id => id !== 'display')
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
      if (picked !== null) setSettings({ ...settings, workspaceDirectory: picked })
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
      if (otherChanged && settings.modelProfileId && !selectedModel) throw new Error('所选模型已移除，请重新选择。')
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
  const owner = scene ? sceneLabel(scene, new Map(state.entities.map(item => [item.id, item.name]))) : entity.name
  const ownerLabel = scene ? '场景' : '实体'
  const category = sessionPages(!!session.scene).find(p => p.id === page)!.label
  const panel = (id: SessionPage) => ({ role: 'tabpanel', className: 'settings-content', id: `${editorId}-${id}`, 'aria-labelledby': `${editorId}-${id}-tab`, hidden: page !== id })
  return <><SettingsPane title="会话设置" className="session-settings-dialog" category={category} busy={waiting}
    draftImages={patch.sceneBackgroundId ? [patch.sceneBackgroundId] : undefined}
    issue={invalidMembers ? 'members' : bookInvalid ? 'context' : undefined} modified={modified} onSave={() => { if (hasChanges) void submit(false) }}
    heading={<>
      {scene ? <SceneAvatar ids={memberIds} options={scene.options} entities={state.entities} /> : <EntityAvatar entity={entity} />}
      <div className="settings-page-summary">
        <h3 title={session.title}>{session.title}</h3>
        <p><button className="text-button settings-manage-link" title={`${ownerLabel}设置：${owner}`} aria-label={`${ownerLabel}设置`}
          onClick={() => link(scene ? { kind: 'scene-settings', scene } : { kind: 'entity', entity })}>
          <span className="truncate">{ownerLabel} · {owner}</span><ArrowUpRight size={13} aria-hidden="true" />
        </button></p>
      </div>
      <Button variant="secondary" size="sm" aria-label="重命名会话" disabled={!summary} data-settings-focus={target.focus === 'title' || undefined} onClick={() => rename(true)}><Pencil size={13} />重命名</Button>
    </>}>
    {active && <p className="warning-box settings-feedback">生成期间可修改对话显示，或单独调整下次使用的世界书。</p>}
    <fieldset {...panel('basic')} disabled={active}>
      {session.scene && <SettingsSection title="本场情况" action={<span className="hint" id={situationHelpId}>仅本会话，所有在场成员可见</span>}>
        <textarea aria-label="本场情况" aria-describedby={situationHelpId} data-settings-focus={target.focus === 'situation' || undefined} rows={5}
          value={situation} onChange={event => setSituation(event.target.value)} placeholder="这段对话发生在哪里？大家正在做什么？" />
      </SettingsSection>}
      <SettingsSection title="会话模型" action={<ManageLink label="管理模型配置" open={() => link({ kind: 'global', initialPage: 'models', initialConnectionId: selectedConnection?.id })} />}>
        <div className="session-model-fields">
          <SettingSelect aria-label="使用模型" data-settings-focus={target.focus === 'model' || undefined} value={settings.modelProfileId} onChange={event => setSettings({ ...settings, modelProfileId: event.target.value })}>
            {!selectedModel && <option value={settings.modelProfileId} disabled>{settings.modelProfileId ? '模型已移除，请重新选择' : '未选择模型'}</option>}
            <ModelOptions config={state.global} />
          </SettingSelect>
          {(capability?.supported || currentThinking !== undefined) && <label className="setting-row">思考强度<select aria-label="本会话思考强度" className="settings-choice" value={currentThinking ?? ''} onChange={event => updateThinking(event.target.value)}>
            <option value="">跟随模型（{thinkingDefaultSummary(modelDefault, thinkingMode)}）</option>
            {showAutoOption && <option value="auto">跟随服务端默认</option>}
            {invalidOverride && <option value={currentThinking}>{thinkingLevelLabel(currentThinking, thinkingMode)}（不支持）</option>}
            {availableLevels.map(level => <option key={level} value={level}>{thinkingLevelLabel(level, thinkingMode)}</option>)}
          </select></label>}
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
        {scene && memberIds.some(id => scene.options?.members?.[id]?.modelProfileId) && <div className="flex items-center flex-wrap gap-x-3">
          <span className="hint">单独指定了模型的成员不跟随此选择。</span>
          <button className="text-button" onClick={() => navigate({ ...target, page: 'members', focus: undefined })}>查看成员发言模型</button>
        </div>}
        {memberIds.length > 1 && settings.sceneSpeakerMode === 'model' && <p className="hint">由模型选择发言者时，也使用这个模型。</p>}
      </SettingsSection>
      <SettingsSection title="用户人设" action={<ManageLink label="管理用户人设" open={() => link({ kind: 'global', initialPage: 'module:user-persona' })} />}>
        <SettingSelect aria-label="使用用户人设" data-settings-focus={target.focus === 'persona' || undefined} value={settings.userPersonaId ?? ''} onChange={event => setSettings({ ...settings, userPersonaId: event.target.value || null })}>
          <option value="">不选择</option>{state.global.personas.map(persona => <option key={persona.id} value={persona.id}>{persona.name || '未命名人设'}</option>)}
        </SettingSelect>
        {selectedPersona ? <p className="session-persona-preview hint line-clamp-3" title={selectedPersona.description}>{selectedPersona.description.trim() || '此人设尚未填写身份与背景。'}</p>
          : <p className="hint">未选择人设。使用 <code>{'{{user}}'}</code> 的模板需要修改或关闭。</p>}
      </SettingsSection>
    </fieldset>
    {scene && <fieldset {...panel('members')} disabled={active}>
      <SessionMembers scene={scene} state={state} ids={memberIds} change={setMemberIds} modelId={settings.modelProfileId} open={link} disabled={active || waiting}>
        {memberIds.some(id => !initialScene?.memberIds.includes(id)) && <HistoryChoice value={history} change={setHistory} />}
      </SessionMembers>
      {memberIds.length > 1 && <SettingsSection title="发言方式">
        <div className="settings-rows">
          <div>
            <label className="setting-row">下一位发言者<select className="settings-choice" value={settings.sceneSpeakerMode ?? 'round-robin'} onChange={event => setSettings({ ...settings, sceneSpeakerMode: event.target.value === 'model' ? 'model' : undefined })}>
              <option value="round-robin">按顺序轮流</option><option value="model">由模型选择</option>
            </select></label>
            {settings.sceneSpeakerMode === 'model' && <p className="hint">选人会额外请求一次会话模型，使用本场情况和近期公共对话。手动点名优先。</p>}
          </div>
          <div>
            <label className="setting-row">每次自动接话上限<span className="setting-number-wrap">
              <input type="number" inputMode="numeric" min={1} max={maxAutoReplyLimit} step={1} required value={autoReplyLimitText} onChange={event => setAutoReplyLimitText(event.target.value)}
                aria-describedby={limitInvalid ? autoReplyLimitHelpId : undefined} aria-invalid={limitInvalid || undefined} />
              <span className="setting-number-unit" aria-hidden="true">条</span>
            </span></label>
            {limitInvalid && <p id={autoReplyLimitHelpId} className="error-box" role="alert">请输入 1 到 {maxAutoReplyLimit} 之间的整数。</p>}
          </div>
          <SettingSwitch label="允许成员移交发言" description="成员可以指定下一位发言者，不改变原有顺序。" checked={settings.allowHandoff !== false} change={allowHandoff => setSettings({ ...settings, allowHandoff })} />
          {settings.allowHandoff !== false && <SettingSwitch label="移交后自动接话" description="下一位成员会直接回复，连续移交共用同一个上限。" checked={settings.autoHandoff !== false} change={autoHandoff => setSettings({ ...settings, autoHandoff })} />}
        </div>
      </SettingsSection>}
    </fieldset>}
    <section {...panel('display')}>
      {page === 'display' && <SessionVisualFields state={state} settings={settings} temp={tempDraft ?? sessionVisuals?.temp ?? {}} persistentOnly={!sessionVisuals} focusBackground={target.focus === 'background'}
        change={(next, temp) => {
          setSettings(next)
          if (sessionVisuals) setTempDraft(JSON.stringify(temp) === JSON.stringify(sessionVisuals.temp) ? undefined : temp)
        }} />}
      <SpeechFields state={state} settings={settings} change={setSettings} disabled={active} />
    </section>
    <section {...panel('context')}>
      {bookSelection.dirty && !bookSelection.binding && <p className="warning-box" role="alert">发言成员已变更，或选书来源已移除或停用。<button className="text-button" onClick={bookSelection.reset}>放弃本次选书</button></p>}
      {worldBooks && bookSelection.binding && <SettingsSection title={bookSelection.member ? `${bookSelection.member}的世界书` : '世界书'} role="group" aria-label="会话世界书"
        tabIndex={-1} data-settings-focus={target.focus === 'books' || undefined} action={<ManageLink label="管理世界书库" open={() => link({ kind: 'global', initialPage: `module:${worldBooks.moduleId}` })} />}>
        <div className="settings-field-grid wb-columns">
          <WorldBookSelectionFields binding={worldBooks} sources={moduleSources(state, scene)} books={state.global.worldBooks ?? []} selection={bookSelection} />
          <div className="wb-activity-stack">
            {run && <WorldBookActivitySection title="本次生成使用" activity={{ ok: true, books: run.worldBooks }} live />}
            <WorldBookActivitySection title="下一次预计使用" activity={nextBooks ?? null} includesDraft={hasDraft} stale={bookSelection.dirty} />
          </div>
        </div>
      </SettingsSection>}
      <SessionMacroFields member={session.scene?.names[memberId]} names={sessionMacroNames(state.preview)} draft={macros} focus={target.focus === 'macros'} disabled={active} />
      <SettingsSection title="工具">
        <fieldset disabled={active} className="grid min-w-0 gap-4">
          <div>
            <label className="setting-row">跨轮工具历史<select className="settings-choice" value={settings.toolHistoryMode ?? 'selected'}
              onChange={event => setSettings({ ...settings, toolHistoryMode: event.target.value === 'none' ? 'none' : undefined })}>
              <option value="selected">沿用逐条选择</option><option value="none">不带历史工具调用</option>
            </select></label>
            <p className="hint mt-1">{settings.toolHistoryMode === 'none' ? '新一轮不发送过去的工具调用、结果和附带思考。执行记录不变。' : '新一轮只带入已勾选的工具调用、结果和附带思考。切换回复版本时，选择也随之切换。'}</p>
          </div>
          <div className="directory-field">
            <label htmlFor={directoryId}>工作目录</label>
            <div className="directory-input-row">
              <input id={directoryId} aria-label="本会话工作目录" data-settings-focus={target.focus === 'directory' || undefined} placeholder="本机文件夹的绝对路径" value={settings.workspaceDirectory ?? ''} onChange={event => setSettings({ ...settings, workspaceDirectory: event.target.value || null })} />
              <Button variant="secondary" className="shrink-0" onClick={() => void pickDirectory()}><FolderOpen size={15} />{picking ? '选择中…' : '选择文件夹'}</Button>
              {settings.workspaceDirectory && <IconButton aria-label="清空工作目录" title="清空工作目录" onClick={() => setSettings({ ...settings, workspaceDirectory: null })}><X size={15} /></IconButton>}
            </div>
            {directoryChanged && sessionGrantCount > 0 && <p className="warning-box">保存后会撤销受目录变化影响的文件工具授权。本会话有 {sessionGrantCount} 项授权。</p>}
            <p className="hint">{usesWorkspace ? '文件工具只能在此目录内访问文件，命令行从这里启动。选择目录不等于批准执行。' : '目前没有模块使用工作目录。选择目录不会授予访问权限。'}</p>
          </div>
        </fieldset>
      </SettingsSection>
    </section>
    <footer className="app-dialog-footer settings-footer">
      {error && <p role="alert" className="error-box">{error}</p>}
      <SettingsActions label="保存会话设置" disabled={disabled} changed={hasChanges} submit={submit} cancel={scope.close} />
    </footer>
  </SettingsPane>
  {renaming && summary && <SessionTitleEditor session={summary} save={save} returnLabel="返回会话设置" close={() => rename(false)} />}</>
}
