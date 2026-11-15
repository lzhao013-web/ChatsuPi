import { useState } from 'react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

export function SessionSettings({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const session = state.session!
  const [settings, setSettings] = useState(structuredClone(session.settings)), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const active = state.active.some((run) => run.sessionId === session.id)
  const dirty = JSON.stringify(settings) !== JSON.stringify(session.settings)
  const cancel = () => { if (!dirty || confirm('会话设置未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'session.settings', sessionId: session.id, version: session.version, settings }); close() } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') } finally { setBusy(false) }
  }
  return <Dialog title="会话设置" onClose={cancel}>
    <p className="hint mb-4">仅作用于“{session.title}”。模型、人设正文在全局设置中管理。已有上下文覆盖仍优先生效，不因切换选择而清空。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    {active && <p className="warning-box">请先结束当前运行再修改会话设置。</p>}
    <fieldset disabled={busy || active} className="grid gap-4">
      <label>使用模型<select value={settings.modelProfileId} onChange={(event) => setSettings({ ...settings, modelProfileId: event.target.value })}>{state.global.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
      <label>使用用户人设<select value={settings.userPersonaId ?? ''} onChange={(event) => setSettings({ ...settings, userPersonaId: event.target.value || null })}><option value="">不选择</option>{state.global.personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}</select></label>
      <p className="hint">实体需装配并启用用户人设模块才会提供对应上下文。不选择人设时，使用 <code>{'{{user}}'}</code> 的模板需要修正或关闭。</p>
      <label>本会话工作目录<input placeholder="填写本机绝对目录，可留空" value={settings.workspaceDirectory ?? ''} onChange={(event) => setSettings({ ...settings, workspaceDirectory: event.target.value || null })} /></label>
      <p className="hint">只影响本会话的文件工具。改变目录会撤销文件工具的已保存授权，不改变其他会话。选择目录不等于批准访问。</p>
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存会话设置</Button></div>
    </fieldset>
  </Dialog>
}
