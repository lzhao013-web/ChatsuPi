import { useState } from 'react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, ModuleTemplate } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { ModuleAssembly } from './ModuleAssembly'
import type { EntityAppearance } from '@chatsupi/core/appearance'
import { EntityAppearanceEditor, EntityAvatar } from './Appearance'

type Draft = { id: string | null; revision: number; name: string; description: string; modules: ModuleTemplate[]; appearance?: EntityAppearance }
export function PresetManager({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null), [baseline, setBaseline] = useState(''), [query, setQuery] = useState('')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [importing, setImporting] = useState(false)
  const dirty = draft !== null && JSON.stringify(draft) !== baseline
  const cancel = () => { if (!busy && !importing && (!dirty || confirm('放弃未保存的预设修改？'))) close() }
  const edit = (preset: GlobalPreset | null) => {
    const next = preset ? structuredClone(preset) : { id: null, revision: 0, name: '新预设', description: '', modules: [] }
    setDraft(next); setBaseline(JSON.stringify(next)); setError('')
  }
  const perform = async (command: ChatCommand, done?: () => void) => {
    setBusy(true); setError('')
    try { await save(command); done?.() } catch (cause) { setError(cause instanceof Error ? cause.message : '预设操作失败') }
    finally { setBusy(false) }
  }
  return <Dialog title={draft ? '编辑全局预设' : '管理全局预设'} onClose={cancel}>
    <p className="hint mb-4">预设只在创建实体时复制。修改或删除预设不影响已有实体，也不包含会话设置、消息或授权。</p>
    {error && <p role="alert" className="error-box mb-3">{error}</p>}
    <fieldset disabled={busy || importing} className="grid gap-4">{draft ? <>
      <EntityAppearanceEditor value={draft.appearance ?? { avatar: null, cover: null }} change={(appearance) => setDraft({ ...draft, appearance })} importing={setImporting} />
      <label>预设名称<input maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>预设说明<textarea maxLength={2000} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
      <ModuleAssembly items={draft.modules} change={(modules) => setDraft({ ...draft, modules })} modules={state.modules} identity={(item) => item.templateId}
        persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)}
        create={(module) => ({ templateId: crypto.randomUUID(), moduleId: module.moduleId, name: module.name, configVersion: module.configVersion, enabled: true, config: structuredClone(module.defaultConfig) })} />
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={() => { if (!dirty || confirm('放弃未保存的预设修改？')) { setDraft(null); setError('') } }}>返回预设列表</Button>
        <Button disabled={!draft.name.trim()} onClick={() => void perform({ type: 'preset.save', id: draft.id, revision: draft.revision, content: { name: draft.name, description: draft.description, modules: draft.modules, appearance: draft.appearance } }, () => setDraft(null))}>保存预设</Button></div>
    </> : <>
      <div className="flex items-end gap-3"><label className="flex-1">搜索预设<input value={query} onChange={(event) => setQuery(event.target.value)} /></label><Button onClick={() => edit(null)}>新建空白预设</Button></div>
      {!state.presets.length && <p>预设库为空，可以新建预设或将已有实体另存为预设。也可以直接创建空白实体。</p>}
      {state.presets.filter((preset) => `${preset.name} ${preset.description}`.toLowerCase().includes(query.toLowerCase())).map((preset) => <article data-testid="preset-item" className="editor-card" key={preset.id}>
        <div className="flex items-center gap-2"><EntityAvatar entity={preset} /><strong className="break-all">{preset.name}</strong></div><p className="hint">{preset.description}</p><p className="hint">{preset.modules.length} 个模块 · 修订 {preset.revision}</p>
        {state.presetIssues[preset.id].map((issue, index) => <p className="error-box" key={index}>{issue}</p>)}
        <div className="mt-3 flex gap-2"><Button className="secondary-button" onClick={() => edit(preset)}>编辑预设</Button>
          <Button className="secondary-button" onClick={() => void perform({ type: 'preset.copy', id: preset.id, revision: preset.revision, name: `${preset.name.slice(0, 115)} 副本` })}>复制预设</Button>
          <Button className="secondary-button" onClick={() => { if (confirm(`删除预设“${preset.name}”？已有实体和会话保持不变。`)) void perform({ type: 'preset.delete', id: preset.id, revision: preset.revision }) }}>删除预设</Button></div>
      </article>)}
    </>}</fieldset>
  </Dialog>
}
