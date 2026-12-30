import { TableDefinition } from './TableDefinition'
import type { TableConfig } from '@chatsupi/core/data-table'
import { VisualEditor } from './VisualEditor'
import { PanelContentBindings } from './PanelContentBindings'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import type { ProcessorPeer } from './processing-preview'
import { ProcessingFlowEditor } from './ProcessingFlowEditor'
import { processingFlowSchema, type ProcessingFlow } from '@chatsupi/core/processing'
import { useId, useLayoutEffect, useRef, type ChangeEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor, ModuleField } from '@chatsupi/core/preset-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import type { WorldBook } from '@chatsupi/core/world-books'
import type { DrawingParams, ModelCatalog, Pixels } from '@chatsupi/core/illustration'
import { ImagePresetField } from './IllustrationFields'

import { InitialNotes } from './MemoryEditor'
import type { MemoryEntry } from '@chatsupi/core/memory'
import { WorldBookPicker } from './WorldBookPicker'
import { TemplateExpansion, TemplateNotes } from './TemplatePreview'
import { MessageListField } from './MessageListField'
import { RegexRulesField } from './RegexRulesField'
import { speechCastSummary, SpeechPresetPicker, VoicePicker } from './VoicePicker'
import { SpeechCastField } from './SpeechCastField'
import { panelUpdateMode, statusPanelBindingSchema, statusStyle, statusStyleEntry, resourceKinds, statusContentSlots, statusValues, statusValueIssue } from '@chatsupi/core/status-panel'
import { StatusValueControl, statusControlValue } from './StatusPanel'
import type { SpeechSpeaker } from '@chatsupi/core/speech'

export type ModuleFieldPreview = { kind: 'error' | 'session-macros'; message: string } | {
  kind: 'ready'; requirement: 'initial-message' | 'context' | null; expanded: string | null
}

function ModuleFieldGroup({ label, summary, needsAttention, children }: {
  label: string; summary: string; needsAttention: boolean; children: ReactNode
}) {
  const group = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (needsAttention && group.current) group.current.open = true
  }, [needsAttention])
  return <details ref={group} className="settings-disclosure settings-fold" onToggle={event => {
    const target = event.target
    if (target instanceof HTMLDetailsElement && !target.open) target.querySelectorAll('audio').forEach(audio => audio.pause())
  }}>
    <summary><span>{label}</span><small>{summary}</small></summary>
    {children}
  </details>
}

function speakersOf(value: unknown): SpeechSpeaker[] {
  return Array.isArray(value) ? value : []
}

function fieldSummary(field: ModuleField, config: Record<string, unknown>, global: GlobalConfiguration) {
  const value = config[field.key]
  switch (field.kind) {
    case 'speech-cast': return speechCastSummary(speakersOf(value), config[field.presetField], global)
    case 'select': return field.options.find(option => option.value === value)?.label
    case 'number': return Number.isFinite(value) ? String(value) : '待填写'
    case 'boolean': return value ? field.label : field.offLabel
    case 'textarea-list': return Array.isArray(value) && value.length ? value.length + ' 条' + field.itemLabel : null
    case 'textarea': case 'text': {
      const text = String(value ?? '').trim()
      if (!text) return '未填写'
      return field.template === 'initial-message' ? '已填写' : text.slice(0, 100)
    }
  }
}

export function ModuleForm({ sceneMemberFields, contentDraft, peers = [], currentId, descriptor, config, change, bindings, readOnly = false, fieldPreviews, books = [], manageBooks, manageVoices, manageStatusPanels, mode = 'preset', installed, global }: {
  descriptor: ModuleDescriptor; config: Record<string, unknown>; change: (config: Record<string, unknown>) => void; bindings: VariableBinding[]; readOnly?: boolean
  sceneMemberFields?: string[]; contentDraft?: ContentDraft; peers?: ProcessorPeer[]; currentId?: string; global: GlobalConfiguration; installed?: boolean; fieldPreviews?: ReadonlyMap<string, ModuleFieldPreview>; books?: WorldBook[]; manageBooks?: () => void; manageVoices?: () => void; manageStatusPanels?: () => void; mode?: 'preset' | 'entity'
}) {
  const fieldPrefix = useId()
  const initialMessageHint = mode === 'entity' ? '新建会话时需要选择带名称的用户人设。' : '创建时需要选择带名称的用户人设。'
  const renderPreview = (preview: ModuleFieldPreview | undefined, noticeId: string | undefined) => <>
    {preview?.kind === 'error' && <p id={noticeId} className="error-box" data-testid="template-error">{preview.message}</p>}
    {preview?.kind === 'session-macros' && <p id={noticeId} className="hint">{preview.message}</p>}
    {preview?.kind === 'ready' && <>
      {preview.requirement && <p id={noticeId} className="warning-box">{preview.requirement === 'initial-message' ? initialMessageHint : '展开此内容时需要带名称的用户人设。'}{preview.expanded === null && ' 当前没有可用于预览的全局默认人设。'}</p>}
      {!descriptor.groups && preview.expanded !== null && <TemplateExpansion expanded={preview.expanded} bindings={bindings} />}
    </>}
  </>
  const renderField = (field: ModuleField, groupLabel?: string) => {
    const value = config[field.key]
    if (field.kind === 'visual-design') return contentDraft && <VisualEditor sceneMemberFields={sceneMemberFields} key={field.key} draft={contentDraft} value={value}
      change={design => change({ ...config, [field.key]: design })} reset={() => change(structuredClone(descriptor.defaultConfig))} />
    if (field.kind === 'processor') {
      const parsed = processingFlowSchema.safeParse(value)
      if (!parsed.success && parsed.error.issues.some(i => i.code === 'invalid_type' || i.code === 'invalid_value')) return <div className="error-box" key={field.key}>
        <p>无法读取处理流程。可以恢复空白流程后重新填写。</p><details><summary>查看原配置</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
        <button type="button" className="text-button" onClick={() => change({ ...config, [field.key]: structuredClone(descriptor.defaultConfig[field.key]) })}>恢复空白流程</button>
      </div>
      return <ProcessingFlowEditor key={field.key} {...{ peers, currentId, global, contentDraft, field }} flow={value as ProcessingFlow} change={flow => change({ ...config, [field.key]: flow })} />
    }
    if (field.kind === 'status-update') {
      const binding = statusPanelBindingSchema.safeParse(config).data
      if (!binding?.styleId) return null
      const panel = statusStyleEntry(global.statusPanels ?? [], binding.styleId)
      if (!panel) return null
      const update = panelUpdateMode(binding, panel.group)
      const modelId = update.mode === 'external' ? update.model : null
      const missing = modelId && !global.models.some(model => model.id === modelId)
      return <div key={field.key} className="mt-3">
        <label className="setting-row">{field.label}<select className="settings-choice" value={update.mode} onChange={event => change({ ...config,
          [field.key]: event.target.value === 'tool' ? { mode: 'tool' } : { mode: 'external', model: null } })}>
          <option value="tool">工具调用</option>
          <option value="external">外部调用</option>
        </select></label>
        {update.mode === 'tool' ? <p className="hint mt-2">对话模型按需调用工具，更新状态、拟定选项和投递资源。未调用时保留原状态。</p> : <>
          <label className="setting-row mt-2">结算模型<select className="settings-choice" value={modelId ?? ''} onChange={event => change({ ...config, [field.key]: { mode: 'external', model: event.target.value || null } })}>
            <option value="">跟随对话模型</option>
            {missing && <option value={modelId} disabled>已删除的模型配置</option>}
            {global.connections.map(connection => <optgroup key={connection.id} label={connection.name}>
              {global.models.filter(model => model.connectionId === connection.id).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
            </optgroup>)}
          </select></label>
          {missing ? <p className="error-box">请重新选择结算模型，不会自动改用对话模型。</p>
            : <p className="hint mt-2">正文定稿后单独请求一次，统一处理状态、选项和资源投递。结算模型会收到本轮输入、回复、面板数据和可投递资源的名称、类型与 ID，不发送图片或音频原件。</p>}
        </>}
      </div>
    }
    if (field.kind === 'status-style') {
      const library = global.statusPanels ?? []
      const id = typeof value === 'string' ? value : ''
      const panel = statusStyle(library, id)
      const entry = statusStyleEntry(library, id)
      const missing = id !== '' && !entry
      const binding = statusPanelBindingSchema.safeParse(config).data
      const initialValues = binding?.initialValues ?? {}
      const personal = binding?.memberFields ?? sceneMemberFields ?? []
      const update = panelUpdateMode(binding ?? { styleId: null }, panel?.group)
      const design = panel && { ...panel.style, fields: panel.group.fields, actions: panel.group.actions }
      return <div key={field.key} className="mt-3">
        <label className="setting-row">{field.label}<select className="settings-choice" value={id} onChange={(event) => {
          const nextId = event.target.value
          const group = statusStyleEntry(library, nextId)?.group.id
          change({ ...(group && group === entry?.group.id ? config : {}), update, styleId: nextId || null })
        }}>
          <option value="">不使用状态面板</option>
          {missing && <option value={id} disabled>所选样式不存在</option>}
          {library.map((group) => <optgroup key={group.id} label={`${group.styles[0].name} · ${group.fields.length} 个字段`}>
            {group.styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
          </optgroup>)}
        </select></label>
        <p className="hint mt-2">切换同组样式保留状态。重复添加模块可使用多块独立面板。</p>
        {sceneMemberFields && !!panel?.group.fields.length && <details className="settings-disclosure mt-2">
          <summary>状态保存范围 · {personal.length} 项按成员保存</summary>
          <p className="hint">勾选的字段每人一份，其他字段全场景共享。两者都跨会话保存。</p>
          <div className="flex flex-wrap gap-3">{panel.group.fields.map(f => <label key={f.id} className="check-label">
            <input type="checkbox" checked={personal.includes(f.id)} onChange={e => change({ ...config, memberFields: e.target.checked ? [...personal, f.id] : personal.filter(id => id !== f.id) })} />{f.label}
          </label>)}</div>
        </details>}
        {manageStatusPanels && <button type="button" className="text-button mt-2" onClick={manageStatusPanels}>打开状态面板库</button>}
        {contentDraft && design && (statusContentSlots(design.html).length > 0 || resourceKinds(design.html).length > 0) && <PanelContentBindings draft={contentDraft} design={design} values={statusValues(design.fields, undefined, initialValues)} bindings={binding?.contentBindings ?? {}} change={contentBindings => change({ ...config, contentBindings })} />}
        {!!panel?.group.fields.length && <details className="settings-disclosure mt-2">
          <summary>实体初始属性</summary>
          <p className="hint">覆盖状态面板的初始值。已结算或手动调整的会话值不变。</p>
          {panel.group.fields.map((field) => {
            const value = initialValues[field.id]
            const issue = value !== undefined && statusValueIssue(field, value)
            return <div className="mt-2" key={field.id}>
              <StatusValueControl field={field} value={value ?? field.initial} change={(next) =>
                change({ ...config, initialValues: { ...initialValues, [field.id]: statusControlValue(field, next) } })} />
              {value !== undefined && <button type="button" className="text-button" aria-label={`「${field.label}」恢复跟随面板`} onClick={() => {
                const next = { ...initialValues }; delete next[field.id]
                change({ ...config, initialValues: next })
              }}>恢复跟随面板</button>}
              {issue && <p className="hint" role="alert">{issue}</p>}
            </div>
          })}
        </details>}
      </div>
    }
    if (field.kind === 'image-preset') return <ImagePresetField key={field.key} value={String(value)} model={String(config[field.modelField] ?? '')} catalog={config[field.catalogField] as ModelCatalog | undefined}
      frame={{ ratio: String(config[field.ratioField] ?? ''), size: config[field.sizeField] as Pixels | undefined, tier: config[field.tierField] as string | undefined }}
      params={config[field.paramsField] as DrawingParams | undefined} setParams={params => change({ ...config, [field.paramsField]: params })}
      change={(id, model, frame, catalog) => change({ ...config, [field.key]: id, [field.catalogField]: catalog, [field.modelField]: model, [field.ratioField]: frame.ratio ?? '', [field.sizeField]: frame.size, [field.tierField]: frame.tier })} />

    if (field.kind === 'speech-preset') return <SpeechPresetPicker key={field.key} label={field.label} value={value}
      change={presetId => change({ ...config, [field.key]: presetId })} />
    if (field.kind === 'speech-voice') return <VoicePicker key={field.key} label={field.label} presetId={config[field.presetField]} value={typeof value === 'string' ? value : null}
      manageVoices={manageVoices} change={voiceId => change({ ...config, [field.key]: voiceId })} />
    if (field.kind === 'speech-cast') return <SpeechCastField key={field.key} label={field.label} presetId={config[field.presetField]} speakers={speakersOf(value)}
      change={(speakers) => change({ ...config, [field.key]: speakers })} />
    if (field.kind === 'world-book-picker') return <div key={field.key} className="mt-3">
      <WorldBookPicker label={field.label} books={books} ids={Array.isArray(value) ? value as string[] : []} change={(ids) => change({ ...config, [field.key]: ids })} />
      {manageBooks && <button type="button" className="text-button mt-2" onClick={manageBooks}>导入或管理世界书</button>}
    </div>
    if (field.kind === 'number') return <label key={field.key} className="setting-row">{field.label}<input type="number" min={field.min} step={1} value={typeof value === 'number' ? value : ''} onChange={(event) => change({ ...config, [field.key]: event.target.valueAsNumber })} /></label>
    if (field.kind === 'boolean') return <label key={field.key} className="setting-row">{field.label}<input type="checkbox" className="settings-switch" checked={value === true} onChange={(event) => change({ ...config, [field.key]: event.target.checked })} /></label>
    if (field.kind === 'select') return <label key={field.key} className="setting-row">{field.label}<select className="settings-choice" disabled={installed && field.fixedAfterInstall} value={String(value)} onChange={(event) => change({ ...config, [field.key]: event.target.value })}>{field.options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</select></label>
    if (field.kind === 'data-table') return <TableDefinition key={`${field.key}:${installed}`} config={config as TableConfig} change={change} installed={installed} members={field.members} />
    if (field.kind === 'memory-entries') return <InitialNotes key={field.key} entries={Array.isArray(value) ? value as MemoryEntry[] : []} change={(entries) => change({ ...config, [field.key]: entries })} />
    if (field.kind === 'regex-rules') return <RegexRulesField key={field.key} label={field.label}
      rules={Array.isArray(value) ? value : []} change={(rules) => change({ ...config, [field.key]: rules })} />
    if (field.kind === 'message-list') return <MessageListField key={field.key} label={field.label}
      messages={Array.isArray(value) ? value : []} change={(messages) => change({ ...config, [field.key]: messages })} />
    if (field.kind === 'textarea-list') {
      const list = Array.isArray(value) ? value.map((item) => String(item)) : []
      const updateList = (next: string[]) => {
        change({ ...config, [field.key]: next })
      }
      const move = (index: number, offset: number) => {
        const next = [...list]
        ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
        updateList(next)
      }
      return <div key={field.key} className="module-list-field mt-3">
        <div className="module-list-field-head">
          <span className="module-list-field-label">{field.label}</span>
          {!readOnly && <Button
            type="button"
            variant="secondary"
            disabled={field.maxItems !== undefined && list.length >= field.maxItems}
            onClick={() => updateList([...list, ''])}
          >
            <Plus size={13} aria-hidden="true" />{field.addLabel}
          </Button>}
        </div>
        {list.length > 0 && <div className="module-list-items">
          {list.map((itemText, index) => {
            const itemId = `${fieldPrefix}-${field.key}-${index}`
            const preview = fieldPreviews?.get(`${field.key}:${index}`)
            const noticeId = preview && (preview.kind !== 'ready' || preview.requirement) ? `${itemId}-notice` : undefined
            return <div className="module-list-item" key={index}>
              <div className="module-list-item-head">
                <label htmlFor={itemId}>{field.itemLabel} #{index + 1}</label>
                {!readOnly && <div className="module-list-item-actions">
                  <button type="button" className="icon-button" aria-label={`上移${field.itemLabel} #${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" aria-label={`下移${field.itemLabel} #${index + 1}`} disabled={index === list.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} aria-hidden="true" /></button>
                  <button type="button" className="icon-button danger-button" aria-label={`删除${field.itemLabel} #${index + 1}`} onClick={() => updateList(list.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={14} aria-hidden="true" /></button>
                </div>}
              </div>
              <textarea readOnly={readOnly}
                id={itemId}
                value={itemText}
                maxLength={field.maxLength}
                aria-invalid={preview?.kind === 'error' || undefined}
                aria-describedby={noticeId}
                onChange={(event) => updateList(list.map((current, itemIndex) => itemIndex === index ? event.target.value : current))}
              />
              {renderPreview(preview, noticeId)}
            </div>
          })}
        </div>}
      </div>
    }
    const preview = fieldPreviews?.get(field.key)
    const noticeId = preview && (preview.kind !== 'ready' || preview.requirement) ? `${fieldPrefix}-${field.key}` : undefined
    const textInput = { readOnly, value: String(value), maxLength: field.maxLength, 'aria-invalid': preview?.kind === 'error' || undefined, 'aria-describedby': noticeId,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change({ ...config, [field.key]: event.target.value }) }
    return <div key={field.key} className="mt-3 module-text-field" data-size={field.size}><label>{field.label === groupLabel ? <span className="sr-only">{field.label}</span> : field.label}{field.kind === 'text' ? <input {...textInput} /> : <textarea {...textInput} />}</label>
      {renderPreview(preview, noticeId)}</div>
  }
  const fields = descriptor.fields.filter(field => !field.visibleWhen?.some(rule => !rule.values.includes(String(config[rule.field]))))
  const hints = descriptor.hints.map(hint => <p className="hint mt-3" key={hint}>{hint}</p>)
  if (!descriptor.groups) return <>{fields.map(field => renderField(field))}{hints}</>

  const grouped = new Set(descriptor.groups.flatMap(group => group.fields))
  const previews = Array.from(fieldPreviews ?? [], ([key, preview]) => {
    const [name, index] = key.split(':')
    const field = fields.find(item => item.key === name)
    const label = field?.kind === 'textarea-list' ? field.itemLabel + ' #' + (Number(index) + 1) : field?.label
    return { key, name, label, preview }
  })
  const expanded = previews.flatMap(({ key, label, preview }) => preview.kind === 'ready' && preview.expanded !== null
    ? [{ key, label, text: preview.expanded }] : [])
  return <div className="module-field-groups">
    {fields.filter(field => !grouped.has(field.key)).map(field => renderField(field))}
    {descriptor.groups.map(group => {
      const members = group.fields.flatMap(key => fields.filter(field => field.key === key))
      if (!members.length) return null
      const summary = members.map(field => fieldSummary(field, config, global)).filter(Boolean).join(' · ')
      const needsAttention = previews.some(({ name, preview }) => group.fields.includes(name) && (preview.kind !== 'ready' || preview.requirement !== null))
      return <ModuleFieldGroup key={group.label} label={group.label} summary={summary} needsAttention={needsAttention}>
        <div className={group.inline ? 'module-inline-fields' : undefined}>{members.map(field => renderField(field, group.label))}</div>
        {group.hint && <p className="hint mt-3">{group.hint}</p>}
      </ModuleFieldGroup>
    })}
    {hints}
    {!!expanded.length && <details className="settings-disclosure settings-fold">
      <summary><span>模板预览</span><small>{bindings.filter(binding => binding.active).map(binding => '{{' + binding.name + '}}').join('  ')}</small></summary>
      <div className="template-expansion-body">
        {expanded.map(({ key, label, text }) => <div key={key}>
          {expanded.length > 1 && <p className="hint">{label}</p>}
          <pre data-testid="template-preview">{text || '（空内容）'}</pre>
        </div>)}
        <p className="hint">模板预览使用全局默认用户人设。实际展开以会话选择及覆盖为准。</p>
        <TemplateNotes bindings={bindings} />
      </div>
    </details>}
  </div>
}

export function assemblyBindings(items: { id: string; moduleId: string; name: string; config: Record<string, unknown>; enabled: boolean }[], modules: ModuleDescriptor[], persona?: { name: string }): VariableBinding[] {
  return items.flatMap((item) => (modules.find((module) => module.moduleId === item.moduleId)?.variables ?? []).map((variable) => {
    const value = variable.source.kind === 'persona-name' ? persona?.name ?? '' : String(item.config[variable.source.field])
    return { name: variable.name, instanceId: item.id, moduleId: item.moduleId, label: item.name, defaultValue: value, value, overridden: false,
      active: item.enabled && (variable.source.kind !== 'persona-name' || !!persona) }
  }))
}
