import { useState } from 'react'
import { Copy, LayoutGrid, List, PanelsTopLeft, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Dialog } from '../components/ui/dialog'
import { PresetEditor, type PresetDraft } from './PresetEditor'
import { EntityAvatar } from './Appearance'
import './module-editor.css'

const CARD_MODULE_LIMIT = 4
type PresetFilter = 'all' | 'tools' | 'issues'
type LibraryView = 'grid' | 'list'

function matchesPreset(preset: GlobalPreset, query: string, moduleNames: ReadonlyMap<string, string>): boolean {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const modulesText = preset.modules.map((item) => `${item.name} ${moduleNames.get(item.moduleId) ?? item.moduleId}`).join(' ')
  const haystack = `${preset.name} ${preset.description} ${modulesText}`.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

export function PresetManager({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [draft, setDraft] = useState<PresetDraft | null>(null), [baseline, setBaseline] = useState(''), [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PresetFilter>('all')
  const [view, setView] = useState<LibraryView>('grid')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const { ask, confirmDialog } = useConfirm()
  const dirty = draft !== null && JSON.stringify(draft) !== baseline
  const moduleNames = new Map(state.modules.map((item) => [item.moduleId, item.name]))
  const moduleVersions = new Map(state.modules.map((item) => [item.moduleId, item.configVersion]))
  const toolModuleIds = new Set(state.modules.filter((item) => item.toolModule).map((item) => item.moduleId))
  const issueCount = state.presets.filter((preset) => (state.presetIssues[preset.id]?.length ?? 0) > 0).length
  const toolPresetCount = state.presets.filter((preset) => preset.modules.some((item) => toolModuleIds.has(item.moduleId))).length
  const activeFilter: PresetFilter = filter === 'issues' && !issueCount ? 'all' : filter === 'tools' && !toolPresetCount ? 'all' : filter
  const filtered = state.presets.filter((preset) => {
    if (activeFilter === 'issues' && !(state.presetIssues[preset.id]?.length ?? 0)) return false
    if (activeFilter === 'tools' && !preset.modules.some((item) => toolModuleIds.has(item.moduleId))) return false
    return matchesPreset(preset, query, moduleNames)
  })

  const leave = async (action: () => void) => {
    if (busy) return
    if (!dirty || await ask({
      title: '放弃未保存的修改？',
      description: '预设修改尚未保存，离开后将不会保留。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
    })) action()
  }
  const returnToLibrary = () => { setDraft(null); setError('') }
  const edit = (preset: GlobalPreset | null) => {
    const next = preset ? structuredClone(preset) : { id: null, revision: 0, name: '新预设', description: '', modules: [] }
    setDraft(next); setBaseline(JSON.stringify(next)); setError(''); setNotice('')
  }
  const perform = async (command: ChatCommand, done?: () => void, success = '') => {
    setBusy(true); setError(''); setNotice('')
    try { await save(command); if (success) setNotice(success); done?.() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '预设操作失败') }
    finally { setBusy(false) }
  }
  const removePreset = async (preset: GlobalPreset) => {
    if (!await ask({
      title: '删除预设？',
      description: `确定删除预设“${preset.name}”吗？`,
      impact: '已有实体和会话保持不变。',
      warning: '此操作无法撤销。',
      confirmLabel: '删除预设',
      destructiveIcon: true,
    })) return
    await perform({ type: 'preset.delete', id: preset.id, revision: preset.revision }, undefined, `已删除预设“${preset.name}”。`)
  }
  if (draft) {
    const { id, revision, ...content } = draft
    return <>
      <PresetEditor draft={draft} state={state} change={setDraft} busy={busy} error={error} close={() => void leave(close)}
        back={() => void leave(returnToLibrary)} save={() => void perform({ type: 'preset.save', id, revision, content }, returnToLibrary, '预设已保存。')} />
      {confirmDialog}
    </>
  }
  return <>
    <Dialog title="管理全局预设" bare className="module-editor-dialog" onClose={() => void leave(close)}>
      <fieldset disabled={busy} className="module-editor-form">
        <div className="preset-library-toolbar">
          <p className="hint">预设只在创建实体时复制。修改或删除预设不影响已有实体，也不包含会话设置、消息或授权。</p>
          <div className="preset-library-controls">
            <label className="module-picker-search">
              <Search size={16} aria-hidden="true" />
              <input type="search" aria-label="搜索预设" placeholder="按名称、说明或模块搜索" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <Button type="button" onClick={() => edit(null)}><Plus size={15} aria-hidden="true" />新建空白预设</Button>
          </div>
          <div className="preset-library-meta">
            <div className="preset-library-filters">
              {(toolPresetCount > 0 || issueCount > 0) && <div className="module-picker-categories" role="group" aria-label="筛选预设">
                <button type="button" aria-pressed={activeFilter === 'all'} onClick={() => setFilter('all')}>全部</button>
                {toolPresetCount > 0 && <button type="button" aria-pressed={activeFilter === 'tools'} onClick={() => setFilter('tools')}>含工具</button>}
                {issueCount > 0 && <button type="button" aria-pressed={activeFilter === 'issues'} onClick={() => setFilter('issues')}>有问题 ({issueCount})</button>}
              </div>}
              <p className="hint" role="status">
                {query.trim() || activeFilter !== 'all' ? `匹配 ${filtered.length} / ${state.presets.length} 个预设` : `共 ${state.presets.length} 个预设`}
              </p>
              {(query.trim() || activeFilter !== 'all') && <button type="button" className="text-button" onClick={() => { setQuery(''); setFilter('all') }}>重置筛选</button>}
            </div>
            {state.presets.length > 0 && <div className="preset-view-switch" role="group" aria-label="切换展示方式">
              <button type="button" className="icon-button" aria-label="卡片视图" title="卡片视图" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><LayoutGrid size={15} aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label="列表视图" title="列表视图" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15} aria-hidden="true" /></button>
            </div>}
          </div>
        </div>
        <div className="preset-library-body" role="region" aria-label="预设列表" tabIndex={0}>
          {!state.presets.length ? <section className="preset-library-empty">
            <PanelsTopLeft size={28} aria-hidden="true" />
            <h3>预设库为空</h3>
            <p>可以新建空白预设，或将已有实体另存为预设。也可以直接创建空白实体再逐步装配模块。</p>
            <Button type="button" variant="secondary" onClick={() => edit(null)}><Plus size={15} aria-hidden="true" />新建空白预设</Button>
          </section> : !filtered.length ? <section className="preset-library-empty">
            <Search size={24} aria-hidden="true" />
            <h3>没有匹配的预设</h3>
            <p>试试更短的关键词，或清空搜索查看全部预设。</p>
            <Button type="button" variant="secondary" onClick={() => { setQuery(''); setFilter('all') }}>清空搜索</Button>
          </section> : <div className={view === 'list' ? 'preset-library-list' : 'preset-library-grid'}>
            {filtered.map((preset) => {
              const issues = state.presetIssues[preset.id] ?? []
              // 不可用/不兼容模块优先前置展示，避免因卡片截断而隐藏风险。
              const orderedModules = [...preset.modules].sort((a, b) => {
                const aBad = moduleVersions.get(a.moduleId) !== a.configVersion ? 0 : 1
                const bBad = moduleVersions.get(b.moduleId) !== b.configVersion ? 0 : 1
                return aBad - bBad
              })
              const shownModules = orderedModules.slice(0, CARD_MODULE_LIMIT)
              const restModules = orderedModules.slice(CARD_MODULE_LIMIT)
              if (view === 'list') return <article data-testid="preset-item" className={`preset-row ${issues.length ? 'has-issue' : ''}`} key={preset.id}>
                <EntityAvatar entity={preset} />
                <div className="preset-row-main">
                  <div className="preset-row-title">
                    <strong>{preset.name}</strong>
                    <span className="settings-tag">{preset.modules.length} 个模块</span>
                    {issues.length > 0 && <span className="preset-module-tag is-issue">配置有问题</span>}
                  </div>
                  <p className="preset-row-meta">
                    {preset.description || (preset.modules.length ? preset.modules.map((item) => item.name).join(' · ') : '空白模板 · 不预装模块')}
                  </p>
                  {issues.map((issue, index) => <p className="error-box mt-2" key={index}>{issue}</p>)}
                </div>
                <div className="preset-row-actions">
                  <Button type="button" variant="secondary" onClick={() => edit(preset)}><Pencil size={13} aria-hidden="true" />编辑预设</Button>
                  <Button type="button" variant="quiet" onClick={() => void perform(
                    { type: 'preset.copy', id: preset.id, revision: preset.revision, name: `${preset.name.slice(0, 115)} 副本` },
                    undefined,
                    `已复制为“${preset.name.slice(0, 115)} 副本”。`,
                  )}><Copy size={13} aria-hidden="true" />复制预设</Button>
                  <Button type="button" variant="quiet" className="preset-card-delete" onClick={() => void removePreset(preset)}>
                    <Trash2 size={13} aria-hidden="true" />删除预设
                  </Button>
                </div>
              </article>
              return <article data-testid="preset-item" className={`preset-card ${issues.length ? 'has-issue' : ''}`} key={preset.id}>
                <header className="preset-card-header">
                  <EntityAvatar entity={preset} />
                  <div className="preset-card-title">
                    <strong>{preset.name}</strong>
                  </div>
                  <span className="settings-tag">{preset.modules.length} 个模块</span>
                </header>
                {preset.description && <p className="preset-card-description" title={preset.description}>{preset.description}</p>}
                {preset.modules.length > 0 ? <div className="preset-module-tags" aria-label="包含模块">
                  {shownModules.map((item) => {
                    const incompatible = moduleVersions.get(item.moduleId) !== item.configVersion
                    return <span key={item.templateId} className={`preset-module-tag ${incompatible ? 'is-issue' : !item.enabled ? 'is-disabled' : ''}`}>
                      {item.name}{incompatible ? ' · 不可用' : !item.enabled ? ' · 停用' : ''}
                    </span>
                  })}
                  {restModules.length > 0 && <span className="preset-module-tag" title={restModules.map((item) => item.name).join('、')}>+{restModules.length} 个</span>}
                </div> : <p className="hint">空白模板 · 不预装模块</p>}
                {issues.map((issue, index) => <p className="error-box" key={index}>{issue}</p>)}
                <div className="preset-card-actions">
                  <Button type="button" variant="secondary" onClick={() => edit(preset)}><Pencil size={13} aria-hidden="true" />编辑预设</Button>
                  <Button type="button" variant="quiet" onClick={() => void perform(
                    { type: 'preset.copy', id: preset.id, revision: preset.revision, name: `${preset.name.slice(0, 115)} 副本` },
                    undefined,
                    `已复制为“${preset.name.slice(0, 115)} 副本”。`,
                  )}><Copy size={13} aria-hidden="true" />复制预设</Button>
                  <Button type="button" variant="quiet" className="preset-card-delete" onClick={() => void removePreset(preset)}>
                    <Trash2 size={13} aria-hidden="true" />删除预设
                  </Button>
                </div>
              </article>
            })}
          </div>}
        </div>
        <footer className="module-editor-footer">
          {error && <p role="alert" className="error-box">{error}</p>}
          {notice && <p role="status" className="settings-notice">{notice}</p>}
          <div className="module-editor-footer-bar">
            <Button type="button" variant="secondary" onClick={() => void leave(close)}>关闭</Button>
          </div>
        </footer>
      </fieldset>
    </Dialog>
    {confirmDialog}
  </>
}
