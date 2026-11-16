import { useState } from 'react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { EntityAvatar } from './Appearance'

export function CreateEditor({ state, create, close }: { state: ChatState; create: (command: Extract<ChatCommand, { type: 'entity.start' }>) => Promise<void>; close: () => void }) {
  const [presetId, setPresetId] = useState(''), [name, setName] = useState('新实体')
  const [modelId, setModelId] = useState(state.global.defaultModelProfileId), [personaId, setPersonaId] = useState(state.global.defaultUserPersonaId ?? '')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const preset = state.presets.find((item) => item.id === presetId)
  const missing = presetId !== '' && !preset
  const issues = missing ? ['选择的预设已不存在，请重新选择。'] : preset ? state.presetIssues[preset.id] : []
  const submit = async () => {
    if (missing) { setError('选择的预设已不存在，请重新选择。'); return }
    setBusy(true); setError('')
    try { await create({ type: 'entity.start', name, preset: preset ? { id: preset.id, revision: preset.revision } : null, modelProfileId: modelId, userPersonaId: personaId || null }); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败') }
    finally { setBusy(false) }
  }
  return <Dialog title="新建实体" onClose={() => { if (!busy) close() }}>
    <p className="hint mb-4">从空白或全局预设创建，实体与首个会话一起保存。预设只提供初始配置，不随预设更新。实体名称不会改写模块中的角色名称。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label>创建预设<select value={presetId} onChange={(event) => setPresetId(event.target.value)}><option value="">空白实体</option>{state.presets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {preset && <><div className="flex items-center gap-2"><EntityAvatar entity={preset} /><strong>{preset.name}</strong></div><p className="hint">{preset.description}</p><ul className="text-sm">{preset.modules.map((item) => <li key={item.templateId}>{item.name} · {item.enabled ? '默认启用' : '默认停用'}</li>)}</ul></>}
      {issues.map((issue, index) => <p key={index} className="error-box">{issue}</p>)}
      <label>实体名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>首个会话使用模型<select value={modelId} onChange={(event) => setModelId(event.target.value)}>{state.global.models.map((model) => <option value={model.id} key={model.id}>{model.name}</option>)}</select></label>
      <label>首个会话用户人设<select value={personaId} onChange={(event) => setPersonaId(event.target.value)}><option value="">不选择人设</option>{state.global.personas.map((persona) => <option value={persona.id} key={persona.id}>{persona.name || '（空名称）'}</option>)}</select></label>
      <p className="hint">工作目录在会话设置中指定。新实体不继承工具授权，创建过程不调用模型或工具。</p>
      <Button disabled={!name.trim() || issues.length > 0} onClick={() => void submit()}>创建实体与会话</Button>
    </fieldset>
  </Dialog>
}
