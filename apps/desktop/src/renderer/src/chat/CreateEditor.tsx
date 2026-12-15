import { moduleFieldValues, type CharacterProfile } from '@chatsupi/core/character'
import { entityFileLimit, entityFileSchema, shareImport, shareSummary, type EntityFile } from '@chatsupi/core/exchange'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Check, FileInput, FolderOpen, Layers3, PanelsTopLeft, Search, Sparkles } from 'lucide-react'
import type { ChatCommand, ChatState, Scene } from '@chatsupi/core/chat-contracts'
import type { ModuleTemplate, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { templateReferences } from '@chatsupi/core/templates'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { ModelOptions } from './ModelOptions'
import { templateFields } from './module-template-fields'
import './module-editor.css'
import './create-entity.css'

const PREVIEW_MODULE_LIMIT = 6
function requiresUserName(items: ModuleTemplate[], modules: ModuleDescriptor[], profiles?: CharacterProfile[]): boolean {
  const personaVars = new Set(items.flatMap((item) => {
    if (!item.enabled) return []
    const descriptor = modules.find((module) => module.moduleId === item.moduleId && module.configVersion === item.configVersion)
    return descriptor?.variables.filter((variable) => variable.source.kind === 'persona-name').map((variable) => variable.name) ?? []
  }))
  if (!personaVars.size) return false
  return items.some((item) => {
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

export type CreateSource = { kind: 'blank' | 'file' } | { kind: 'preset'; id: string }
export function CreateEditor({ state, initialSource, scene, create, save, close }: {
  scene?: Scene
  state: ChatState
  initialSource?: CreateSource
  create: (command: Extract<ChatCommand, { type: 'entity.start' | 'entity.import' | 'entity.scene' }>) => Promise<void>
  save: (command: ChatCommand) => Promise<void>
  close: () => void
}) {
  const [initial] = useState<CreateSource>(() =>
    initialSource && (initialSource.kind !== 'preset' || state.presets.some((item) => item.id === initialSource.id))
      ? initialSource
      : { kind: 'blank' },
  )
  const [source, setSource] = useState<CreateSource>(initial)
  const [presetQuery, setPresetQuery] = useState('')
  const [modulesExpanded, setModulesExpanded] = useState(false)
  const [regularName, setRegularName] = useState('新实体'), [fileName, setFileName] = useState('')
  const [draft, setDraft] = useState<{ file: EntityFile; filename: string } | null>(null)
  const [defaults] = useState(() => ({ model: state.global.defaultModelProfileId, persona: state.global.defaultUserPersonaId ?? '' }))
  const [modelId, setModelId] = useState(defaults.model)
  const [personaId, setPersonaId] = useState(defaults.persona)
  const [manage, setManage] = useState<SettingsPage | null>(null)
  const [reading, setReading] = useState(false), [submitting, setSubmitting] = useState(false), [error, setError] = useState('')
  const busy = reading || submitting
  const { discard, confirmDialog } = useConfirm()
  const formId = useId(), modelFieldId = useId(), personaFieldId = useId()
  const personaHintId = `${personaFieldId}-required`
  const fileInput = useRef<HTMLInputElement>(null), fileTrigger = useRef<HTMLButtonElement>(null), nameInput = useRef<HTMLInputElement>(null), personaInput = useRef<HTMLSelectElement>(null)
  useLayoutEffect(() => {
    if (!manage) {
      if (source.kind === 'file' && !draft) fileTrigger.current?.focus()
      else { nameInput.current?.focus(); nameInput.current?.select() }
    }
  }, [manage])

  const choose = (next: CreateSource) => { setSource(next); setModulesExpanded(false); setError('') }
  const isFile = source.kind === 'file'
  const name = isFile ? fileName : regularName
  const preset = source.kind === 'preset' ? state.presets.find(item => item.id === source.id) : undefined
  const content = isFile ? draft?.file.content : preset
  const resources = useMemo(() => {
    if (!isFile || !draft) return null
    try {
      const { warning } = shareImport(draft.file.content, state.modules, state.global)
      return { summary: shareSummary(draft.file.content), warning }
    } catch (cause) { return { issue: cause instanceof Error ? cause.message : '文件中的资源配置无效。' } }
  }, [isFile, draft, state.modules, state.global])
  const items = content?.modules ?? []
  const moduleNames = new Map(state.modules.map((item) => [item.moduleId, item.name]))
  const moduleVersions = new Map(state.modules.map((item) => [item.moduleId, item.configVersion]))
  const issues = source.kind === 'preset' ? (preset ? state.presetIssues[preset.id] : ['选择的预设已不存在，请重新选择。'])
    : resources?.issue ? [resources.issue] : items.filter(item => moduleVersions.get(item.moduleId) !== item.configVersion).map(item => `「${item.name}」的模块或版本不可用。`)
  const effectiveModelId = state.global.models.some((item) => item.id === modelId) ? modelId : state.global.defaultModelProfileId
  const effectivePersonaId = personaId && state.global.personas.some((item) => item.id === personaId) ? personaId : ''
  const selectedPersona = state.global.personas.find((item) => item.id === effectivePersonaId)
  const starters = isFile ? draft?.file.content.initialSessions : undefined
  const requiresPersona = !scene && issues.length === 0 && (!starters?.length || starters.some(item => !item.messages.length)) && requiresUserName(items, state.modules, state.global.characterProfiles)
  const needsPersona = requiresPersona && !selectedPersona?.name.trim()
  const canCreate = !!name.trim() && (!isFile || !!draft) && issues.length === 0 && !needsPersona && !busy
  const words = presetQuery.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const visiblePresets = !words.length ? state.presets : state.presets.filter((item) => {
    const text = `${item.name} ${item.description} ${item.modules.map((mod) => `${mod.name} ${moduleNames.get(mod.moduleId) ?? mod.moduleId}`).join(' ')}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  const selectedHidden = preset && !visiblePresets.includes(preset)
  const showSearch = state.presets.length >= 4 || !!presetQuery
  const previewModules = modulesExpanded ? items : items.slice(0, PREVIEW_MODULE_LIMIT)
  const title = content?.name ?? (isFile ? '导入实体文件' : '空白实体')
  const SourceIcon = isFile ? FileInput : preset ? Layers3 : Sparkles

  const readFile = async (file: File) => {
    setReading(true); setError(''); setDraft(null); setFileName(''); setModulesExpanded(false)
    try {
      if (file.size > entityFileLimit) throw new Error('实体文件不能超过 128 MiB。')
      let raw: unknown
      try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())) }
      catch { throw new Error('文件不是有效的 UTF-8 JSON，请重新选择。') }
      const parsed = entityFileSchema.safeParse(raw)
      if (!parsed.success) throw new Error('无法导入：请选择 ChatsuPi 导出的完整实体 JSON 文件（版本 1），而非预设或角色设定。')
      setDraft({ file: parsed.data, filename: file.name }); setFileName(parsed.data.content.name)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取实体文件失败') }
    finally { setReading(false) }
  }
  const sameSource = source.kind === initial.kind && (source.kind !== 'preset' || initial.kind !== 'preset' || source.id === initial.id)
  const dirty = !sameSource || draft !== null || regularName !== '新实体' || modelId !== defaults.model || personaId !== defaults.persona
  const cancel = async () => {
    if (!busy && (!dirty || await discard('关闭后不会保留本次新建实体的设置。'))) close()
  }
  const submit = async () => {
    if (!canCreate) return
    setSubmitting(true); setError('')
    try {
      const settings = { name, modelProfileId: effectiveModelId, userPersonaId: effectivePersonaId || null }
      const ref = preset ? { id: preset.id, revision: preset.revision } : null
      if (scene) await create({ type: 'entity.scene', name, sceneId: scene.id, revision: scene.revision, source: isFile && draft ? { file: draft.file } : { preset: ref } })
      else if (isFile && draft) await create({ type: 'entity.import', ...settings, file: draft.file })
      else await create({ type: 'entity.start', ...settings, preset: ref })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败') }
    finally { setSubmitting(false) }
  }
  if (manage) return <GlobalSettings state={state} save={save} initialPage={manage} returnLabel="返回新建实体" close={() => setManage(null)} />
  return <><Dialog title={scene ? '新建场景专属实体' : '新建实体'} bare className="module-editor-dialog create-entity-dialog" onClose={() => void cancel()}>
    <form id={formId} className="module-editor-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <fieldset disabled={busy} className="module-editor-form">
        <div className="create-workbench">
          <aside className="create-preset-sidebar" aria-label="创建来源">
            <div className="create-preset-sidebar-head"><h3 className="create-step"><small>01</small>选择起点</h3>
              {showSearch && <label className="ui-search"><Search size={14} aria-hidden="true" />
                <input type="search" aria-label="筛选预设" placeholder="查找预设或模块…" value={presetQuery} onChange={(event) => setPresetQuery(event.target.value)} />
              </label>}
              {selectedHidden && <p className="hint">当前已选：{preset.name}（已筛选隐藏）<button type="button" className="text-button ml-1" onClick={() => setPresetQuery('')}>显示全部</button></p>}
            </div>
            <div className="create-preset-list" role="radiogroup" aria-label="创建来源" onKeyDown={(event) => {
              if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return
              const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')]
              const index = radios.indexOf(event.target as HTMLButtonElement)
              if (index < 0) return
              event.preventDefault()
              const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
              const next = radios[(index + offset + radios.length) % radios.length]; next.focus(); next.click()
            }}>
              <button type="button" role="radio" aria-checked={source.kind === 'blank'} data-preset-id="" className="create-preset-option" onClick={() => choose({ kind: 'blank' })}>
                <span className="create-source-glyph"><Sparkles size={16} /></span><span className="create-preset-option-copy"><strong>空白实体</strong><span>自己装配模块</span></span>
                {source.kind === 'blank' && <Check size={14} aria-hidden="true" />}
              </button>
              <button type="button" role="radio" aria-checked={isFile} className="create-preset-option" onClick={() => choose({ kind: 'file' })}>
                <span className="create-source-glyph"><FileInput size={16} /></span><span className="create-preset-option-copy"><strong>从文件导入</strong><span>使用已有的实体 JSON</span></span>
                {isFile && <Check size={14} aria-hidden="true" />}
              </button>
              <div className="create-list-caption">从预设开始<span>{state.presets.length}</span></div>
              {visiblePresets.map((item) => {
                const selected = preset?.id === item.id
                const itemIssues = state.presetIssues[item.id]
                return <button type="button" role="radio" key={item.id} aria-checked={selected} data-preset-id={item.id} className="create-preset-option" onClick={() => choose({ kind: 'preset', id: item.id })}>
                  <span className="create-source-glyph"><PanelsTopLeft size={16} /></span>
                  <span className="create-preset-option-copy"><strong>{item.name}</strong><span className={itemIssues.length ? 'is-error' : ''}>{itemIssues.length ? '配置有问题' : `${item.modules.length} 个模块${item.description ? ` · ${item.description}` : ''}`}</span></span>
                  {selected && <Check size={14} aria-hidden="true" />}
                </button>
              })}
              {!visiblePresets.length && <p className="hint px-2 py-3">{words.length ? '没有匹配的预设。' : '预设库为空。'}</p>}
            </div>
          </aside>
          <div className="create-entity-detail">
            <section className="create-preview" aria-label="来源预览" data-testid={preset ? 'create-preset-preview' : undefined}>
              <div className="create-preview-heading">
                <span className="create-preview-icon"><SourceIcon size={24} strokeWidth={1.5} aria-hidden="true" /></span>
                <div><p>{isFile ? '实体文件' : preset ? '预设模板' : '自由创建'}</p><strong>{title}</strong></div>
              </div>
              <p className="hint">{isFile ? draft ? draft.filename : '选择从实体菜单导出的 JSON 文件。' : preset ? preset.description || '复制这份预设的模块配置。' : '从一张白纸开始。创建后，在实体设置中添加指令、资料或工具。'}</p>
              {isFile && <>
                <input type="file" ref={fileInput} hidden aria-label="导入实体 JSON 文件" accept=".json,application/json" onChange={(event) => {
                  const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void readFile(file)
                }} />
                <button ref={fileTrigger} type="button" className="create-file-picker" onClick={() => fileInput.current?.click()}><FolderOpen size={16} />{reading ? '正在读取…' : draft ? '更换文件' : '选择实体文件'}<span>JSON</span></button>
              </>}
              {content && <div className="create-module-preview">
                <p>{items.length} 个初始模块{isFile && draft && ` · ${Object.keys(draft.file.content.images).length} 张图片素材`}</p>
                {items.length > 0 && <div className="preset-module-tags">{previewModules.map((item) => {
                  const incompatible = moduleVersions.get(item.moduleId) !== item.configVersion
                  const typeName = moduleNames.get(item.moduleId) ?? item.moduleId
                  return <span key={item.templateId} className={`preset-module-tag ${incompatible ? 'is-issue' : !item.enabled ? 'is-disabled' : ''}`}>{item.name === typeName ? item.name : `${item.name} · ${typeName}`}{incompatible ? '（不可用）' : !item.enabled ? '（停用）' : ''}</span>
                })}
                  {items.length > PREVIEW_MODULE_LIMIT && <button type="button" className="preset-module-more" onClick={() => setModulesExpanded(!modulesExpanded)}>{modulesExpanded ? '收起' : `+${items.length - previewModules.length} 个更多`}</button>}
                </div>}
              </div>}
            </section>
            {issues.map((issue, index) => <p key={index} className="error-box">{issue}</p>)}
            {resources?.summary && <p className="create-resource-note">随附 {resources.summary}，不覆盖本机资源。</p>}
            {!!starters?.length && <p className="hint">{scene ? '保留起点，转为通用实体后可新建单聊' : '将使用下方的模型和人设创建全部初始会话'}：{starters.map(s => `${s.title}（${s.messages.length} 条消息）`).join('、')}。</p>}
            {resources?.warning && <p className="warning-box" role="alert">{resources.warning}</p>}
            <section className="create-entity-fields" aria-label={scene ? '专属实体名称' : starters?.length ? '名称与初始会话设置' : '名称与首个会话设置'}>
              <h3 className="create-step"><small>02</small>{scene ? '加入场景名册' : starters?.length ? '名称与初始会话' : '名称与首个会话'}</h3>
              <label>实体名称<input ref={nameInput} maxLength={120} value={name} disabled={isFile && !draft} placeholder="选择文件后可改名" onChange={(event) => (isFile ? setFileName : setRegularName)(event.target.value)} /></label>
              {!name.trim() && (!isFile || draft) && <p className="hint">请填写实体名称后再创建。</p>}
              {scene ? <p className="hint">仅在{scene.name ? `「${scene.name}」` : '当前场景'}使用，不新建单聊，也不加入已有会话。之后可在实体库编辑或转为通用实体。</p> : <div className="settings-field-grid">
                <div className="create-field-group"><div className="create-field-header">
                  <label htmlFor={modelFieldId}>{starters?.length ? '初始会话' : '首个会话'}使用模型</label><button type="button" className="text-button settings-manage-link" onClick={() => setManage('models')}>管理模型<ArrowUpRight size={13} aria-hidden="true" /></button>
                </div><select id={modelFieldId} value={effectiveModelId} onChange={(event) => setModelId(event.target.value)}><ModelOptions config={state.global} /></select></div>
                <div className="create-field-group"><div className="create-field-header">
                  <label htmlFor={personaFieldId}>{starters?.length ? '初始会话' : '首个会话'}用户人设</label><button type="button" className="text-button settings-manage-link" onClick={() => setManage('module:user-persona')}>管理人设<ArrowUpRight size={13} aria-hidden="true" /></button>
                </div><select ref={personaInput} id={personaFieldId} aria-required={requiresPersona || undefined} aria-describedby={needsPersona ? personaHintId : undefined} value={effectivePersonaId} onChange={(event) => setPersonaId(event.target.value)}>
                  <option value="">不选择人设</option>{state.global.personas.map((persona) => <option value={persona.id} key={persona.id}>{persona.name || '未命名人设'}</option>)}
                </select>{needsPersona && <p id={personaHintId} className="warning-box">{isFile ? '此实体' : '此预设'}的开场白需要用户称呼。请选择一份填写了称呼的用户人设。</p>}</div>
              </div>}
              <p className="hint">{isFile ? '导入创建独立实体，不覆盖同名实体，不导入普通聊天记录或工具授权。' : '新实体不继承工具授权。创建时不会调用模型或工具。'}</p>
            </section>
          </div>
        </div>
        <footer className="module-editor-footer">
          {error && <p role="alert" className="error-box">{error}</p>}
          {needsPersona && <button type="button" className="text-button justify-self-start" onClick={() => { personaInput.current?.scrollIntoView({ block: 'center' }); personaInput.current?.focus({ preventScroll: true }) }}>去选择用户人设</button>}
          <div className="module-editor-footer-bar"><div className="module-editor-footer-group">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void cancel()}>取消</Button>
            <Button type="submit" form={formId} disabled={!canCreate}>{submitting ? '正在创建…' : scene ? '创建并加入名册' : '创建实体与会话'}</Button>
          </div></div>
        </footer>
      </fieldset>
    </form>
  </Dialog>{confirmDialog}</>
}
