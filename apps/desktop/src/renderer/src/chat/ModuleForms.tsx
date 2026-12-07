import { PanelContentBindings } from './PanelContentBindings'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import { ProcessorEditor, type ProcessorPeer } from './ProcessorEditor'
import { processingStepSchema, type ProcessingStep } from '@chatsupi/core/processing'
import { useId, type ChangeEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import type { WorldBook } from '@chatsupi/core/world-books'
import { ImagePresetField } from './IllustrationFields'

import { InitialNotes } from './MemoryEditor'
import type { MemoryEntry } from '@chatsupi/core/memory'
import { WorldBookPicker } from './WorldBookPicker'
import { TemplateExpansion } from './TemplatePreview'
import { MessageListField } from './MessageListField'
import { RegexRulesField } from './RegexRulesField'
import { VoicePicker } from './VoicePicker'
import { SpeechCastField } from './SpeechCastField'
import { statusPanelBindingSchema, statusStyle, statusStyleEntry, resourceKinds, statusContentSlots, statusValues, validStatusValue } from '@chatsupi/core/status-panel'
import { StatusValueControl, statusControlValue } from './StatusPanel'
import type { SpeechSpeaker } from '@chatsupi/core/speech'

export type ModuleFieldPreview = { kind: 'error' | 'session-macros'; message: string } | {
  kind: 'ready'; requirement: 'initial-message' | 'context' | null; expanded: string | null
}

export function ModuleItemForm({ item, change, children }: {
  item: { name: string; enabled: boolean }; change: (patch: { name: string } | { enabled: boolean }) => void; children: ReactNode
}) {
  return <>
    <label>实例名称<input maxLength={120} value={item.name} onChange={(event) => change({ name: event.target.value })} /></label>
    {children}
    <label className="check-label mt-3"><input type="checkbox" checked={item.enabled} onChange={(event) => change({ enabled: event.target.checked })} />默认启用</label>
  </>
}

export function ModuleForm({ contentDraft, peers = [], currentId, descriptor, config, change, bindings, readOnly = false, fieldPreviews, books = [], manageBooks, manageVoices, manageStatusPanels, mode = 'preset', installed, global }: {
  descriptor: ModuleDescriptor; config: Record<string, unknown>; change: (config: Record<string, unknown>) => void; bindings: VariableBinding[]; readOnly?: boolean
  contentDraft?: ContentDraft; peers?: ProcessorPeer[]; currentId?: string; global: GlobalConfiguration; installed?: boolean; fieldPreviews?: ReadonlyMap<string, ModuleFieldPreview>; books?: WorldBook[]; manageBooks?: () => void; manageVoices?: () => void; manageStatusPanels?: () => void; mode?: 'preset' | 'entity'
}) {
  const fieldPrefix = useId()
  const initialMessageHint = mode === 'entity' ? '新建会话时需要选择带名称的用户人设。' : '创建时需要选择带名称的用户人设。'
  const renderPreview = (preview: ModuleFieldPreview | undefined, noticeId: string | undefined) => <>
    {preview?.kind === 'error' && <p id={noticeId} className="error-box" data-testid="template-error">{preview.message}</p>}
    {preview?.kind === 'session-macros' && <p id={noticeId} className="hint">{preview.message}</p>}
    {preview?.kind === 'ready' && <>
      {preview.requirement && <p id={noticeId} className="warning-box">{preview.requirement === 'initial-message' ? initialMessageHint : '展开此内容时需要带名称的用户人设。'}{preview.expanded === null && ' 当前没有可用于预览的全局默认人设。'}</p>}
      {preview.expanded !== null && <TemplateExpansion expanded={preview.expanded} bindings={bindings} />}
    </>}
  </>
  return <>{descriptor.fields.map((field) => {
    if (field.visibleWhen?.some(({ field, values }) => !values.includes(String(config[field])))) return null
    const value = config[field.key]
    if (field.kind === 'processor') {
      const parsed = processingStepSchema.safeParse(value)
      if (!parsed.success && parsed.error.issues.some(i => i.code === 'invalid_type' || i.code === 'invalid_value')) return <div className="error-box" key={field.key}>
        <p>无法读取这一步的配置。可以恢复模块默认步骤后重新填写。</p><details><summary>查看原配置</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
        <button type="button" className="text-button" onClick={() => change({ ...config, [field.key]: structuredClone(descriptor.defaultConfig[field.key]) })}>恢复默认步骤</button>
      </div>
      return <ProcessorEditor key={field.key} {...{ peers, currentId, global, contentDraft }} step={value as ProcessingStep} stage={field.stage} change={step => change({ ...config, [field.key]: step })} />
    }
    if (field.kind === 'status-style') {
      const library = global.statusPanels ?? []
      const id = typeof value === 'string' ? value : ''
      const panel = statusStyle(library, id)
      const entry = statusStyleEntry(library, id)
      const missing = id !== '' && !entry
      const binding = statusPanelBindingSchema.safeParse(config).data
      const initialValues = binding?.initialValues ?? {}
      const design = panel && { ...panel.style, fields: panel.group.fields, actions: panel.group.actions }
      return <div key={field.key} className="mt-3">
        <label>{field.label}<select className="settings-choice" value={id} onChange={(event) => {
          const nextId = event.target.value
          const group = statusStyleEntry(library, nextId)?.group.id
          change({ ...(group && group === entry?.group.id ? config : {}), styleId: nextId || null })
        }}>
          <option value="">不使用状态面板</option>
          {missing && <option value={id} disabled>所选样式不存在</option>}
          {library.map((group) => <optgroup key={group.id} label={`${group.styles[0].name} · ${group.fields.length} 个字段`}>
            {group.styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
          </optgroup>)}
        </select></label>
        <p className="hint mt-2">同组样式共用会话状态，换到其他组使用独立状态。已纳入模块的会话沿用实体选择。</p>
        {manageStatusPanels && <button type="button" className="text-button mt-2" onClick={manageStatusPanels}>打开状态面板库</button>}
        {contentDraft && design && (statusContentSlots(design.layout).length > 0 || resourceKinds(design.layout).length > 0) && <PanelContentBindings draft={contentDraft} design={design} values={statusValues(design.fields, undefined, initialValues)} bindings={binding?.contentBindings ?? {}} change={contentBindings => change({ ...config, contentBindings })} />}
        {!!panel?.group.fields.length && <details className="settings-disclosure mt-2">
          <summary>实体初始属性</summary>
          <p className="hint">覆盖状态面板的初始值。已结算或手动调整的会话值不变。</p>
          {panel.group.fields.map((field) => {
            const value = initialValues[field.id]
            return <div className="mt-2" key={field.id}>
              <StatusValueControl field={field} value={value ?? field.initial} change={(next) =>
                change({ ...config, initialValues: { ...initialValues, [field.id]: statusControlValue(field, next) } })} />
              {value !== undefined && <button type="button" className="text-button" aria-label={`「${field.label}」恢复跟随面板`} onClick={() => {
                const next = { ...initialValues }; delete next[field.id]
                change({ ...config, initialValues: next })
              }}>恢复跟随面板</button>}
              {value !== undefined && !validStatusValue(field, value) && <p className="hint" role="alert">数值范围、文字长度或选项不符合字段定义。</p>}
            </div>
          })}
        </details>}
      </div>
    }
    if (field.kind === 'image-preset') return <ImagePresetField key={field.key} value={String(value)} model={String(config[field.modelField] ?? '')} ratio={String(config[field.ratioField] ?? '')}
      change={(id, model, ratio) => change({ ...config, [field.key]: id, [field.modelField]: model, [field.ratioField]: ratio })} />

    if (field.kind === 'speech-voice') return <div key={field.key}>
      <VoicePicker label={field.label} value={typeof value === 'string' ? value : null} change={(voiceId) => change({ ...config, [field.key]: voiceId })} />
      {manageVoices && <button type="button" className="text-button mt-2" onClick={manageVoices}>打开音色库</button>}
    </div>
    if (field.kind === 'speech-cast') return <SpeechCastField key={field.key} label={field.label} speakers={Array.isArray(value) ? value as SpeechSpeaker[] : []}
      change={(speakers) => change({ ...config, [field.key]: speakers })} />
    if (field.kind === 'world-book-picker') return <div key={field.key} className="mt-3">
      <WorldBookPicker label={field.label} books={books} ids={Array.isArray(value) ? value as string[] : []} change={(ids) => change({ ...config, [field.key]: ids })} />
      {manageBooks && <button type="button" className="text-button mt-2" onClick={manageBooks}>导入或管理世界书</button>}
    </div>
    if (field.kind === 'number') return <label key={field.key} className="mt-3">{field.label}<input type="number" min={field.min} step={1} value={typeof value === 'number' ? value : ''} onChange={(event) => change({ ...config, [field.key]: event.target.valueAsNumber })} /></label>
    if (field.kind === 'boolean') return <label key={field.key} className="check-label mt-3"><input type="checkbox" checked={value === true} onChange={(event) => change({ ...config, [field.key]: event.target.checked })} />{field.label}</label>
    if (field.kind === 'select') return <label key={field.key} className="mt-3">{field.label}<select className="settings-choice" disabled={installed && field.fixedAfterInstall} value={String(value)} onChange={(event) => change({ ...config, [field.key]: event.target.value })}>{field.options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</select></label>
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
    return <div key={field.key} className="mt-3"><label>{field.label}{field.kind === 'text' ? <input {...textInput} /> : <textarea {...textInput} />}</label>
      {renderPreview(preview, noticeId)}</div>
  })}{descriptor.hints.map((hint) => <p className="hint mt-3" key={hint}>{hint}</p>)}</>
}

export function assemblyBindings(items: { id: string; moduleId: string; name: string; config: Record<string, unknown>; enabled: boolean }[], modules: ModuleDescriptor[], persona?: { name: string }): VariableBinding[] {
  return items.flatMap((item) => (modules.find((module) => module.moduleId === item.moduleId)?.variables ?? []).map((variable) => {
    const value = variable.source.kind === 'persona-name' ? persona?.name ?? '' : String(item.config[variable.source.field])
    return { name: variable.name, instanceId: item.id, moduleId: item.moduleId, label: item.name, defaultValue: value, value, overridden: false,
      active: item.enabled && (variable.source.kind !== 'persona-name' || !!persona) }
  }))
}
