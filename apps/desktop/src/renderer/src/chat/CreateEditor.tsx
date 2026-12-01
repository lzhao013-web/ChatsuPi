import { moduleFieldValues, type CharacterProfile } from '@chatsupi/core/character'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, PanelsTopLeft, Search, Sparkles } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { templateReferences } from '@chatsupi/core/templates'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { ModelOptions } from './ModelOptions'
import { templateFields } from './module-template-fields'
import './module-editor.css'

const PREVIEW_MODULE_LIMIT = 6

function presetRequiresPersona(preset: GlobalPreset, modules: ModuleDescriptor[], profiles?: CharacterProfile[]): boolean {
  const personaVars = new Set(
    preset.modules.flatMap((item) => {
      if (!item.enabled) return []
      const descriptor = modules.find((module) => module.moduleId === item.moduleId && module.configVersion === item.configVersion)
      return descriptor?.variables.filter((variable) => variable.source.kind === 'persona-name').map((variable) => variable.name) ?? []
    }),
  )
  if (!personaVars.size) return false
  return preset.modules.some((item) => {
    if (!item.enabled) return false
    const descriptor = modules.find((module) => module.moduleId === item.moduleId && module.configVersion === item.configVersion)
    const values = moduleFieldValues(descriptor, item.config, profiles)
    if (!descriptor || !values) return false
    return templateFields(descriptor.fields, values).some(({ text, initial }) => {
      if (!initial) return false
      try { return [...templateReferences(text)].some((name) => personaVars.has(name)) }
      catch { return false }
    })
  })
}

export function CreateEditor({ state, create, save, close }: {
  state: ChatState
  create: (command: Extract<ChatCommand, { type: 'entity.start' }>) => Promise<void>
  save: (command: ChatCommand) => Promise<void>
  close: () => void
}) {
  const [presetId, setPresetId] = useState('')
  const [presetQuery, setPresetQuery] = useState('')
  const [modulesExpanded, setModulesExpanded] = useState(false)
  const [name, setName] = useState('新实体')
  const [modelId, setModelId] = useState(state.global.defaultModelProfileId)
  const [personaId, setPersonaId] = useState(state.global.defaultUserPersonaId ?? '')
  const [manage, setManage] = useState<SettingsPage | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const formId = useId(), modelFieldId = useId(), personaFieldId = useId()
  const personaHintId = `${personaFieldId}-required`
  const nameInput = useRef<HTMLInputElement>(null)
  const personaInput = useRef<HTMLSelectElement>(null)

  useLayoutEffect(() => {
    if (!manage) { nameInput.current?.focus(); nameInput.current?.select() }
  }, [manage])

  const selectPreset = (id: string) => {
    setPresetId(id)
    setModulesExpanded(false)
  }

  const preset = state.presets.find((item) => item.id === presetId)
  const missing = presetId !== '' && !preset
  const issues = missing ? ['选择的预设已不存在，请重新选择。'] : preset ? state.presetIssues[preset.id] : []
  const effectiveModelId = state.global.models.some((item) => item.id === modelId) ? modelId : state.global.defaultModelProfileId
  const effectivePersonaId = personaId && state.global.personas.some((item) => item.id === personaId) ? personaId : ''
  const selectedPersona = state.global.personas.find((item) => item.id === effectivePersonaId)
  const requiresPersona = !!preset && issues.length === 0 && presetRequiresPersona(preset, state.modules, state.global.characterProfiles)
  const needsPersona = requiresPersona && !selectedPersona?.name.trim()
  const canCreate = !!name.trim() && issues.length === 0 && !needsPersona && !busy
  const moduleNames = new Map(state.modules.map((item) => [item.moduleId, item.name]))
  const moduleVersions = new Map(state.modules.map((item) => [item.moduleId, item.configVersion]))
  const words = presetQuery.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const showBlank = !words.length || words.every((word) => '空白实体 不预装模块'.includes(word))
  const visiblePresets = words.length
    ? state.presets.filter((item) => {
      const text = `${item.name} ${item.description} ${item.modules.map((mod) => `${mod.name} ${moduleNames.get(mod.moduleId) ?? mod.moduleId}`).join(' ')}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
    : state.presets
  const selectedHiddenByFilter = words.length > 0 && (presetId === '' ? !showBlank : !visiblePresets.some((item) => item.id === presetId))
  const showSearch = state.presets.length >= 4 || presetQuery.length > 0
  const previewModules = preset
    ? (modulesExpanded ? preset.modules : preset.modules.slice(0, PREVIEW_MODULE_LIMIT))
    : []
  const hiddenModuleCount = preset ? Math.max(0, preset.modules.length - previewModules.length) : 0

  const cancel = () => { if (!busy) close() }
  const submit = async () => {
    if (!canCreate) return
    setBusy(true); setError('')
    try {
      await create({
        type: 'entity.start',
        name,
        preset: preset ? { id: preset.id, revision: preset.revision } : null,
        modelProfileId: effectiveModelId,
        userPersonaId: effectivePersonaId || null,
      })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败') }
    finally { setBusy(false) }
  }

  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} close={() => setManage(null)} />

  return <Dialog title="新建实体" bare className="module-editor-dialog create-entity-dialog" onClose={cancel}>
    <form id={formId} className="module-editor-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <fieldset disabled={busy} className="module-editor-form">
        <div className="create-workbench">
          <aside className="create-preset-sidebar" aria-label="预设列表">
            <div className="create-preset-sidebar-head">
              <h3>创建预设 <span>{state.presets.length}</span></h3>
              {showSearch && <label className="ui-search">
                <Search size={14} aria-hidden="true" />
                <input type="search" aria-label="筛选预设" placeholder="搜索预设或模块…" value={presetQuery} onChange={(event) => setPresetQuery(event.target.value)} />
              </label>}
              {selectedHiddenByFilter && <p className="hint">
                当前已选：{preset ? preset.name : '空白实体'}（已筛选隐藏）
                <button type="button" className="text-button ml-1" onClick={() => setPresetQuery('')}>显示全部</button>
              </p>}
            </div>
            <div className="create-preset-list" role="radiogroup" aria-label="创建预设" onKeyDown={(event) => {
              if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
              const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')]
              const index = radios.indexOf(event.target as HTMLButtonElement)
              if (index < 0 || !radios.length) return
              event.preventDefault()
              const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
              const next = radios[(index + offset + radios.length) % radios.length]
              next.focus()
              selectPreset(next.dataset.presetId ?? '')
            }}>
              {showBlank && (
                <button type="button" role="radio" aria-checked={presetId === ''} data-preset-id="" className="create-preset-option" onClick={() => selectPreset('')}>
                  <span className="create-preset-blank-icon" aria-hidden="true"><Sparkles size={14} /></span>
                  <span className="create-preset-option-copy">
                    <strong>空白实体</strong>
                    <span>不预装模块，后续按需装配</span>
                  </span>
                  {presetId === '' && <Check size={14} className="create-preset-check" aria-hidden="true" />}
                </button>
              )}
              {visiblePresets.map((item) => {
                const selected = presetId === item.id
                const itemIssues = state.presetIssues[item.id] ?? []
                return <button type="button" role="radio" key={item.id} aria-checked={selected} data-preset-id={item.id}
                  className={`create-preset-option ${itemIssues.length ? 'has-issue' : ''}`} onClick={() => selectPreset(item.id)}>
                  <PanelsTopLeft size={18} className="preset-template-icon" aria-hidden="true" />
                  <span className="create-preset-option-copy">
                    <strong>{item.name}</strong>
                    <span className={itemIssues.length ? 'is-error' : ''}>
                      {itemIssues.length ? '配置有问题' : `${item.modules.length} 个模块${item.description ? ` · ${item.description}` : ''}`}
                    </span>
                  </span>
                  {selected && <Check size={14} className="create-preset-check" aria-hidden="true" />}
                </button>
              })}
              {!showBlank && visiblePresets.length === 0 && <p className="hint px-2 py-3">
                没有匹配的预设。<button type="button" className="text-button ml-1" onClick={() => setPresetQuery('')}>清空筛选</button>
              </p>}
            </div>
          </aside>

          <div className="create-entity-detail">
            {preset ? <section className="create-preset-summary" data-testid="create-preset-preview" aria-label="已选预设详情">
              <div className="create-preset-summary-head">
                <PanelsTopLeft size={18} className="preset-template-icon" aria-hidden="true" />
                <strong>{preset.name}</strong>
                <span className="settings-tag">{preset.modules.length} 个初始模块</span>
              </div>
              {preset.description && <p className="hint">{preset.description}</p>}
              {preset.modules.length > 0 ? <>
                <div className="preset-module-tags">
                  {previewModules.map((item) => {
                    const incompatible = moduleVersions.get(item.moduleId) !== item.configVersion
                    const typeName = moduleNames.get(item.moduleId) ?? item.moduleId
                    const displayLabel = item.name === typeName ? item.name : `${item.name} · ${typeName}`
                    return <span key={item.templateId} className={`preset-module-tag ${incompatible ? 'is-issue' : !item.enabled ? 'is-disabled' : ''}`}>
                      {displayLabel}{incompatible ? '（不可用）' : !item.enabled ? '（停用）' : ''}
                    </span>
                  })}
                  {hiddenModuleCount > 0 && <button type="button" className="preset-module-more" onClick={() => setModulesExpanded(true)}>+{hiddenModuleCount} 个更多</button>}
                  {modulesExpanded && preset.modules.length > PREVIEW_MODULE_LIMIT && <button type="button" className="preset-module-more" onClick={() => setModulesExpanded(false)}>收起</button>}
                </div>
              </> : <p className="hint">此预设未装配任何模块。</p>}
            </section> : <section className="create-preset-summary" aria-label="已选预设详情">
              <div className="create-preset-summary-head">
                <span className="create-preset-blank-icon" aria-hidden="true"><Sparkles size={14} /></span>
                <strong>空白实体</strong>
                <span className="settings-tag">0 个初始模块</span>
              </div>
              <p className="hint">不预装任何模块，创建后即可直接聊天，或随时在实体设置中自由组合指令、资料与工具。</p>
            </section>}
            {issues.map((issue, index) => <p key={index} className="error-box">{issue}</p>)}

            <section className="create-entity-fields" aria-label="名称与首个会话设置">
              <h3>名称与首个会话设置</h3>
              <label>实体名称<input ref={nameInput} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
              {!name.trim() && <p className="hint">请填写实体名称后再创建。</p>}
              <div className="settings-field-grid">
                <div className="create-field-group">
                  <div className="create-field-header">
                    <label htmlFor={modelFieldId}>首个会话使用模型</label>
                    <button type="button" className="text-button settings-manage-link" onClick={() => setManage('models')}>管理模型<ArrowUpRight size={13} aria-hidden="true" /></button>
                  </div>
                  <select id={modelFieldId} value={effectiveModelId} onChange={(event) => setModelId(event.target.value)}><ModelOptions config={state.global} /></select>
                </div>
                <div className="create-field-group">
                  <div className="create-field-header">
                    <label htmlFor={personaFieldId}>首个会话用户人设</label>
                    <button type="button" className="text-button settings-manage-link" onClick={() => setManage('module:user-persona')}>管理人设<ArrowUpRight size={13} aria-hidden="true" /></button>
                  </div>
                  <select ref={personaInput} id={personaFieldId} aria-required={requiresPersona || undefined} aria-describedby={needsPersona ? personaHintId : undefined}
                    value={effectivePersonaId} onChange={(event) => setPersonaId(event.target.value)}>
                    <option value="">不选择人设</option>
                    {state.global.personas.map((persona) => <option value={persona.id} key={persona.id}>{persona.name || '未命名人设'}</option>)}
                  </select>
                  {needsPersona && <p id={personaHintId} className="warning-box">此预设的开场白需要用户称呼。请选择一份填写了称呼的用户人设。</p>}
                </div>
              </div>
              <p className="hint">预设只在创建时复制，实体名称不会改写模块中的角色名称；工作目录在会话设置中指定。新实体不继承工具授权，创建过程不调用模型或工具。</p>
            </section>
          </div>
        </div>
        <footer className="module-editor-footer">
          {error && <p role="alert" className="error-box">{error}</p>}
          {needsPersona && <div className="hint flex flex-wrap items-center gap-x-2">
            <span>开场白需要用户称呼。</span>
            <button type="button" className="text-button" onClick={() => {
              personaInput.current?.scrollIntoView({ block: 'center' })
              personaInput.current?.focus({ preventScroll: true })
            }}>去选择用户人设</button>
          </div>}
          <div className="module-editor-footer-bar">
            <div className="module-editor-footer-group">
              <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>取消</Button>
              <Button type="submit" form={formId} disabled={!canCreate}>
                {busy ? '正在创建…' : '创建实体与会话'}
              </Button>
            </div>
          </div>
        </footer>
      </fieldset>
    </form>
  </Dialog>
}
