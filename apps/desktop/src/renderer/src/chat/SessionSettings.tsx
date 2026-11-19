import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { SessionThinkingLevel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { ModelOptions } from './ModelOptions'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { thinkingCapabilitySummary, thinkingDefaultSummary, thinkingLevelLabel } from './thinking'

export function SessionSettings({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const session = state.session!
  const [settings, setSettings] = useState(structuredClone(session.settings)), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [manage, setManage] = useState<SettingsPage | null>(null)
  const { ask, confirmDialog } = useConfirm()
  const active = state.active.some((run) => run.sessionId === session.id)
  const dirty = JSON.stringify(settings) !== JSON.stringify(session.settings)
  const selectedModel = state.global.models.find((item) => item.id === settings.modelProfileId)
  const capability = state.modelThinking[settings.modelProfileId]
  const thinkingMode = capability?.mode ?? 'levels'
  const modelDefault = selectedModel?.thinkingLevel ?? null
  const showAutoOption = modelDefault !== null || settings.thinkingLevel === 'auto'
  const availableLevels = capability?.supported ? capability.levels : []
  const invalidOverride = settings.thinkingLevel !== undefined && settings.thinkingLevel !== 'auto'
    && (!capability?.supported || !availableLevels.includes(settings.thinkingLevel))
  const updateThinking = (value: string) => {
    const next = { ...settings }
    if (value === '') delete next.thinkingLevel
    else next.thinkingLevel = value as SessionThinkingLevel
    setSettings(next)
  }
  const cancel = async () => {
    if (busy) return
    if (!dirty || await ask({
      title: '放弃未保存的修改？',
      description: '会话设置尚有未保存的修改，关闭后将不会保留。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
    })) close()
  }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'session.settings', sessionId: session.id, version: session.version, settings }); close() } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') } finally { setBusy(false) }
  }
  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} close={() => setManage(null)} />
  return <><Dialog title="会话设置" onClose={() => void cancel()} className="session-settings-dialog"
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" disabled={busy || active} onClick={() => void submit()}>{busy ? '正在保存…' : '保存会话设置'}</Button>
      </div>
    </>}>
    <p className="settings-description mb-5">仅作用于“{session.title}”。已有上下文覆盖仍优先生效，不因切换选择而清空。</p>
    {active && <p className="warning-box mb-4">请先结束当前运行再修改会话设置。</p>}
    <fieldset disabled={busy || active} className="session-settings-content">
      <section className="settings-section" aria-label="会话模型">
        <div className="settings-section-heading"><h3>模型</h3><button type="button" className="text-button settings-manage-link" onClick={() => setManage('models')}>管理模型配置<ArrowUpRight size={13} aria-hidden="true" /></button></div>
        <label>使用模型<select value={settings.modelProfileId} onChange={(event) => setSettings({ ...settings, modelProfileId: event.target.value })}><ModelOptions config={state.global} /></select></label>
        <label>本会话思考强度<select disabled={!capability?.supported && settings.thinkingLevel === undefined} value={settings.thinkingLevel ?? ''} onChange={(event) => updateThinking(event.target.value)}>
          <option value="">跟随模型默认（{thinkingDefaultSummary(modelDefault, thinkingMode)}）</option>
          {showAutoOption && <option value="auto">跟随服务端默认（不发送思考参数）</option>}
          {invalidOverride && <option value={settings.thinkingLevel}>{thinkingLevelLabel(settings.thinkingLevel as Exclude<SessionThinkingLevel, 'auto'>, thinkingMode)}（当前模型不支持）</option>}
          {availableLevels.map((level) => <option key={level} value={level}>{thinkingLevelLabel(level, thinkingMode)}</option>)}
        </select></label>
        {invalidOverride && <p className="warning-box">当前会话覆盖的思考强度不被所选模型支持，请改为跟随模型默认或选择支持的档位。</p>}
        <p className="hint">{capability ? `${thinkingCapabilitySummary(capability)}。` : ''}仅影响本会话下一次请求；启用后可在输入框下方快捷切换。</p>
      </section>
      <section className="settings-section" aria-label="会话用户人设">
        <div className="settings-section-heading"><h3>用户人设</h3><button type="button" className="text-button settings-manage-link" onClick={() => setManage('module:user-persona')}>管理用户人设<ArrowUpRight size={13} aria-hidden="true" /></button></div>
        <label>使用用户人设<select value={settings.userPersonaId ?? ''} onChange={(event) => setSettings({ ...settings, userPersonaId: event.target.value || null })}><option value="">不选择</option>{state.global.personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name || '未命名人设'}</option>)}</select></label>
        <p className="hint">实体需装配并启用用户人设模块才会提供对应上下文。不选择人设时，使用 <code>{'{{user}}'}</code> 的模板需要修正或关闭。</p>
      </section>
      <section className="settings-section" aria-label="会话文件目录">
        <div className="settings-section-heading"><h3>文件工具</h3><span className="settings-tag">仅本会话</span></div>
        <label>本会话工作目录<input placeholder="填写本机绝对目录，可留空" value={settings.workspaceDirectory ?? ''} onChange={(event) => setSettings({ ...settings, workspaceDirectory: event.target.value || null })} /></label>
        <p className="hint">改变目录会撤销本会话文件工具的已保存授权，不影响其他会话。选择目录不等于批准访问。</p>
      </section>
    </fieldset>
  </Dialog>{confirmDialog}</>
}
