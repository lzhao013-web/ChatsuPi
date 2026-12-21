import { SettingsSection, SettingSwitch } from '../components/ui/settings'
import { useId, useState } from 'react'
import { AlertTriangle, ArrowUpRight, FolderOpen, X } from 'lucide-react'
import type { ChatCommand, SessionChatState } from '@chatsupi/core/chat-contracts'
import { defaultAutoReplyLimit, maxAutoReplyLimit, nonDisplaySettings, resolveReplyDisplayMode, sessionThinkingOverride, withSessionThinkingOverride, type ReplyDisplayMode } from '@chatsupi/core/configuration'
import type { VisualLook } from '@chatsupi/core/visuals'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { speechConnection, activeSpeech, speechModuleConfig } from '@chatsupi/core/speech'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { SceneMembers, HistoryChoice } from './SceneMembers'
import { ModelOptions } from './ModelOptions'
import { ReadingLayoutField, ReplyDisplayField } from './ReplyDisplayField'
import { SessionVisualFields, type useSessionVisuals } from './SessionVisuals'
import { enabledWorldBookBinding, useWorldBookSelection, WorldBookSelectionFields } from './SessionWorldBooks'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { thinkingCapabilitySummary, thinkingDefaultSummary, thinkingLevelLabel } from './thinking'
import './settings-polish.css'

type ManageTarget = { page: SettingsPage; showModelConnection?: boolean; initialConnectionId?: string }

export function SessionSettings({ state, sessionVisuals, save, close, openMembers }: {
  openMembers?: boolean; state: SessionChatState; sessionVisuals: ReturnType<typeof useSessionVisuals>
  save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const session = state.session
  const entity = state.currentEntity
  const [initialScene] = useState(session.scene)
  const [history, setHistory] = useState(initialScene?.options?.history ?? 'all')
  const [memberIds, setMemberIds] = useState(initialScene?.memberIds ?? [])
  const [situation, setSituation] = useState(initialScene?.situation ?? '')
  const [autoReplyLimitText, setAutoReplyLimitText] = useState(() => String(session.settings.autoReplyLimit ?? defaultAutoReplyLimit))
  const autoReplyLimit = Number(autoReplyLimitText)
  const limitChanged = memberIds.length > 1 && autoReplyLimit !== (session.settings.autoReplyLimit ?? defaultAutoReplyLimit)
  const limitInvalid = memberIds.length > 1 && (!Number.isInteger(autoReplyLimit) || autoReplyLimit < 1 || autoReplyLimit > maxAutoReplyLimit)
  const sceneChanged = !!initialScene && (JSON.stringify(memberIds) !== JSON.stringify(initialScene.memberIds) || situation !== initialScene.situation)
  const [draft, setSettings] = useState(structuredClone(session.settings)), [busy, setBusy] = useState(false), [picking, setPicking] = useState(false), [error, setError] = useState('')
  const settings = state.global.models.some((model) => model.id === draft.modelProfileId) ? draft : { ...draft, modelProfileId: session.settings.modelProfileId }
  const [tempDraft, setTempDraft] = useState<VisualLook>()
  const [manage, setManage] = useState<ManageTarget | null>(null)
  const worldBooks = enabledWorldBookBinding(entity, state.modules, state.moduleIssues)
  const speech = entity && activeSpeech(entity, session)
  const speechService = speechConnection(state.global.speechService)
  const allowDirection = !state.global.speechService?.active || !!speechModuleConfig.safeParse(speech?.config).data?.speakers.length
  const speechMode = settings.speech?.instanceId === speech?.instanceId && settings.speech?.baseUrl === speechService?.baseUrl && (settings.speech?.provider ?? 'local') === speechService?.provider ? settings.speech?.mode : undefined
  const bookSelection = useWorldBookSelection(session, worldBooks, save)
  const directoryId = useId()
  const autoReplyLimitHelpId = useId()
  const { discard, confirmDialog } = useConfirm()
  const active = state.sceneTurn !== null || state.active.some((run) => run.sessionId === session.id)
  const visualChanged = settings.sceneBackgroundId !== session.settings.sceneBackgroundId || JSON.stringify(settings.visualPins) !== JSON.stringify(session.settings.visualPins)
  const layoutChanged = settings.replyDisplayMode !== session.settings.replyDisplayMode || settings.readingLayout !== session.settings.readingLayout
  const otherChanged = limitChanged || JSON.stringify(nonDisplaySettings(settings)) !== JSON.stringify(nonDisplaySettings(session.settings))
  const dirty = otherChanged || layoutChanged || visualChanged
  const hasChanges = dirty || tempDraft !== undefined || sceneChanged || bookSelection.dirty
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
  const cancel = async () => {
    if (busy || picking || bookSelection.busy) return
    if (!hasChanges || await discard('关闭后不会保留会话设置中的修改。')) close()
  }
  const bookInvalid = bookSelection.dirty && !bookSelection.canSave
  const submit = async () => {
    if (limitInvalid || bookInvalid) return
    setBusy(true); setError('')
    try {
      if (sceneChanged && (JSON.stringify(initialScene.memberIds) !== JSON.stringify(session.scene?.memberIds) || initialScene.situation !== session.scene?.situation)) throw new Error('本场成员或情况已更新，请重新打开会话设置。')
      let version = session.version
      if (bookSelection.dirty) {
        const savedBooks = await bookSelection.submit()
        if (!savedBooks) return
        version += 1
      }
      const target = { sessionId: session.id, version }
      if (sceneChanged && !dirty) await save({ type: 'session.members', ...target, memberIds, situation, history })
      else if (layoutChanged && !visualChanged && !otherChanged && !sceneChanged) {
        await save({ type: 'session.display', ...target, mode: settings.replyDisplayMode ?? null, readingLayout: settings.readingLayout ?? null })
      } else if (dirty) {
        await save({ type: 'session.settings', ...target, settings: limitChanged ? { ...settings, autoReplyLimit } : settings,
          ...(sceneChanged ? { scene: { memberIds, situation, history } } : {}) })
      }
      if (tempDraft !== undefined) sessionVisuals.replace(tempDraft)
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') } finally { setBusy(false) }
  }
  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage.page} showModelConnection={manage.showModelConnection} initialConnectionId={manage.initialConnectionId} returnLabel="返回会话设置" close={() => setManage(null)} />
  return <><Dialog title="会话设置" onClose={() => void cancel()} className="session-settings-dialog"
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy || picking || bookSelection.busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy || picking || bookSelection.busy || limitInvalid || bookInvalid || (active && (otherChanged || sceneChanged || !hasChanges)) || (!!session.scene && !memberIds.length)} onClick={() => void submit()}>{busy ? '正在保存…' : '保存会话设置'}</Button>
      </div>
    </>}>
    <p className="settings-description mb-5">仅作用于“{session.title}”。已有上下文覆盖仍优先生效，不因切换选择而清空。</p>
    {session.scene && <details className="settings-disclosure scene-session-section" open={openMembers || undefined}>
      <summary>本场成员与情况<span className="hint ml-auto">{memberIds.length} 位成员</span></summary>
      <fieldset className="grid gap-4 py-3" disabled={busy || active || picking || bookSelection.busy}>
        <SettingsSection title="成员与发言顺序"><SceneMembers options={initialScene?.options} state={state} sceneId={initialScene?.id} ids={memberIds} change={setMemberIds} />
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
        <div><label>本场情况<textarea rows={3} value={situation} onChange={event => setSituation(event.target.value)} placeholder="例如：今晚在渡口核实水位。" aria-describedby="scene-situation-help" /></label>
          <p id="scene-situation-help" className="hint mt-1">只用于这段对话，所有在场成员都能看到。</p></div>
      </fieldset>
    </details>}
    {worldBooks && <fieldset disabled={busy || picking || bookSelection.busy} className="settings-section" aria-label="会话世界书">
      <div className="settings-section-heading"><h3>世界书</h3><button type="button" className="text-button settings-manage-link" onClick={() => setManage({ page: `module:${worldBooks.moduleId}` })}>管理世界书库<ArrowUpRight size={13} aria-hidden="true" /></button></div>
      <WorldBookSelectionFields binding={worldBooks} books={state.global.worldBooks ?? []} selection={bookSelection} />
      <div className="flex items-center gap-3 mt-2">
        {!bookSelection.included && !bookSelection.dirty && <Button type="button" variant="secondary" disabled={!bookSelection.canSave} onClick={() => void bookSelection.submit()}>保存选书</Button>}
        <span className="hint" role="status">{bookSelection.dirty ? '将随底部「保存会话设置」一并生效。' : '仅影响本会话的下一次生成。'}</span>
      </div>
    </fieldset>}
    <SettingsSection title="对话显示">
      <fieldset disabled={busy || picking || bookSelection.busy} className="settings-rows">
        <ReadingLayoutField value={settings.readingLayout} change={readingLayout => setSettings({ ...settings, readingLayout })}
          inherit={session.scene ? '默认（标准对话）' : `跟随实体（当前：${entity.appearance?.readingLayout === 'continuous' ? '连续阅读' : '标准对话'}）`} />
        <ReplyDisplayField value={settings.replyDisplayMode} entityDefault={resolveReplyDisplayMode(entity?.replyDisplayMode)}
          change={(replyDisplayMode: ReplyDisplayMode | undefined) => setSettings({ ...settings, replyDisplayMode })} />
        <SessionVisualFields state={state} settings={settings} temp={tempDraft ?? sessionVisuals.temp}
          change={(next, temp) => {
            setSettings(next)
            setTempDraft(JSON.stringify(temp) === JSON.stringify(sessionVisuals.temp) ? undefined : temp)
          }} />
      </fieldset>
    </SettingsSection>
    {active && <p className="warning-box mt-4">生成期间只能修改回复展示、阅读布局和会话画面。</p>}
    <fieldset disabled={busy || picking || bookSelection.busy || active} className="session-settings-content">
      <SettingsSection title="模型" aria-label="会话模型" action={<button type="button" className="text-button settings-manage-link" onClick={() => setManage({ page: 'models', initialConnectionId: selectedConnection?.id })}>管理模型配置<ArrowUpRight size={13} aria-hidden="true" /></button>}>
        <div className="settings-rows">
          <label className="setting-row">使用模型<select value={settings.modelProfileId} onChange={(event) => setSettings({ ...settings, modelProfileId: event.target.value })}><ModelOptions config={state.global} /></select></label>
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
          <Button type="button" variant="secondary" className="settings-inline-alert-action" onClick={() => setManage({ page: 'models', showModelConnection: true, initialConnectionId: selectedConnection.id })}>去配置凭据</Button>
        </div>}
        {invalidOverride && <p className="warning-box">当前会话覆盖的思考强度不被所选模型支持，请改为跟随模型默认或选择支持的档位。</p>}
        <p className="hint">{capability ? `${thinkingCapabilitySummary(capability)}。` : ''}仅影响本会话下一次请求；启用后可在输入框下方快捷切换。</p>
      </SettingsSection>
      <SettingsSection title="用户人设" aria-label="会话用户人设" action={<button type="button" className="text-button settings-manage-link" onClick={() => setManage({ page: 'module:user-persona' })}>管理用户人设<ArrowUpRight size={13} aria-hidden="true" /></button>}>
        <label className="setting-row">使用用户人设<select value={settings.userPersonaId ?? ''} onChange={(event) => setSettings({ ...settings, userPersonaId: event.target.value || null })}><option value="">不选择</option>{state.global.personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name || '未命名人设'}</option>)}</select></label>
        {selectedPersona && <div className="session-persona-preview">
          <p className="line-clamp-3" title={selectedPersona.description || undefined}>{selectedPersona.description.trim() || '此人设尚未填写身份与背景说明。'}</p>
        </div>}
        <p className="hint">实体需装配并启用用户人设模块才会提供对应上下文。不选择人设时，使用 <code>{'{{user}}'}</code> 的模板需要修正或关闭。</p>
      </SettingsSection>
      <SettingsSection title="上下文" aria-label="会话上下文">
        <label className="setting-row">跨轮工具历史<select className="settings-choice" value={settings.toolHistoryMode ?? 'selected'}
          onChange={(event) => setSettings({ ...settings, toolHistoryMode: event.target.value === 'none' ? 'none' : undefined })}>
          <option value="selected">沿用逐条选择</option>
          <option value="none">不带历史工具调用</option>
        </select></label>
        <p className="hint">工具历史跟随采用的回复版本。此设置只控制新一轮是否收到历史调用、结果及附带思考，不影响同一轮工具反馈或执行记录。</p>
      </SettingsSection>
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
      <SettingsSection title="工作目录" aria-label="会话工作目录">
        <div className="directory-field">
          <label className="sr-only" htmlFor={directoryId}>本会话工作目录</label>
          <div className="directory-input-row">
            <input id={directoryId} placeholder="填写本机绝对目录，或点击右侧选择文件夹" value={settings.workspaceDirectory ?? ''} onChange={(event) => setSettings({ ...settings, workspaceDirectory: event.target.value || null })} />
            <Button type="button" variant="secondary" className="directory-pick-button" onClick={() => void pickDirectory()}>
              <FolderOpen size={14} aria-hidden="true" />{picking ? '选择中…' : '选择文件夹'}
            </Button>
            {settings.workspaceDirectory && <Button type="button" variant="quiet" className="directory-clear-button" aria-label="清空工作目录" title="清空工作目录" onClick={() => setSettings({ ...settings, workspaceDirectory: null })}>
              <X size={14} aria-hidden="true" />
            </Button>}
          </div>
        </div>
        {directoryChanged && sessionGrantCount > 0 && <p className="warning-box">修改工作目录后保存，将撤销本会话受影响文件工具的已保存授权（当前会话共 {sessionGrantCount} 项授权）。</p>}
        <p className="hint">文件工具在此目录内访问文件，命令行从此目录启动。选择目录不等于批准执行。{!usesWorkspace && ' 当前实体还没有使用工作目录的模块。'}</p>
      </SettingsSection>
    </fieldset>
  </Dialog>{confirmDialog}</>
}
