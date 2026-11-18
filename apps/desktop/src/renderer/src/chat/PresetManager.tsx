import { useState } from 'react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { PresetEditor, type PresetDraft } from './PresetEditor'
import { EntityAvatar } from './Appearance'

export function PresetManager({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [draft, setDraft] = useState<PresetDraft | null>(null), [baseline, setBaseline] = useState(''), [query, setQuery] = useState('')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const dirty = draft !== null && JSON.stringify(draft) !== baseline
  const leave = (action: () => void) => { if (!busy && (!dirty || confirm('放弃未保存的预设修改？'))) action() }
  const returnToLibrary = () => { setDraft(null); setError('') }
  const edit = (preset: GlobalPreset | null) => {
    const next = preset ? structuredClone(preset) : { id: null, revision: 0, name: '新预设', description: '', modules: [] }
    setDraft(next); setBaseline(JSON.stringify(next)); setError('')
  }
  const perform = async (command: ChatCommand, done?: () => void) => {
    setBusy(true); setError('')
    try { await save(command); done?.() } catch (cause) { setError(cause instanceof Error ? cause.message : '预设操作失败') }
    finally { setBusy(false) }
  }
  if (draft) {
    const { id, revision, ...content } = draft
    return <PresetEditor draft={draft} state={state} change={setDraft} busy={busy} error={error} close={() => leave(close)}
      back={() => leave(returnToLibrary)} save={() => void perform({ type: 'preset.save', id, revision, content }, returnToLibrary)} />
  }
  return <Dialog title="管理全局预设" onClose={() => leave(close)}>
    <p className="hint mb-4">预设只在创建实体时复制。修改或删除预设不影响已有实体，也不包含会话设置、消息或授权。</p>
    {error && <p role="alert" className="error-box mb-3">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <div className="flex items-end gap-3"><label className="flex-1">搜索预设<input value={query} onChange={(event) => setQuery(event.target.value)} /></label><Button onClick={() => edit(null)}>新建空白预设</Button></div>
      {!state.presets.length && <p>预设库为空，可以新建预设或将已有实体另存为预设。也可以直接创建空白实体。</p>}
      {state.presets.filter((preset) => `${preset.name} ${preset.description}`.toLowerCase().includes(query.toLowerCase())).map((preset) => <article data-testid="preset-item" className="editor-card" key={preset.id}>
        <div className="flex items-center gap-2"><EntityAvatar entity={preset} /><strong className="break-all">{preset.name}</strong></div><p className="hint">{preset.description}</p><p className="hint">{preset.modules.length} 个模块 · 修订 {preset.revision}</p>
        {state.presetIssues[preset.id].map((issue, index) => <p className="error-box" key={index}>{issue}</p>)}
        <div className="mt-3 flex gap-2"><Button className="secondary-button" onClick={() => edit(preset)}>编辑预设</Button>
          <Button className="secondary-button" onClick={() => void perform({ type: 'preset.copy', id: preset.id, revision: preset.revision, name: `${preset.name.slice(0, 115)} 副本` })}>复制预设</Button>
          <Button className="secondary-button" onClick={() => { if (confirm(`删除预设“${preset.name}”？已有实体和会话保持不变。`)) void perform({ type: 'preset.delete', id: preset.id, revision: preset.revision }) }}>删除预设</Button></div>
      </article>)}
    </fieldset>
  </Dialog>
}
