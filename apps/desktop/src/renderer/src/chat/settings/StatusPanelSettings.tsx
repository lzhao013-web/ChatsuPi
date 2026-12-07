import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { inspectStatusStyle, statusPanelImportLimit, statusPanelSchema, statusStyleEntry, statusValidationMessage, statusValues, type StatusPanel } from '@chatsupi/core/status-panel'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { ResourceAction, ResourceAdd, ResourceEditor, ResourceItem, ResourceRemove, SettingsSection } from '../../components/ui/settings'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { StatusPanelContent } from '../StatusPanel'
import { StatusPanelField } from '../StatusPanelField'
import type { ModuleSettingsProps } from './ModuleSettings'

interface EditorTarget { groupId?: string; styleId?: string; name: string; design: StatusPanel | null; initialSource?: string }

export function StatusPanelSettings({ config, change }: ModuleSettingsProps) {
  const library = config.statusPanels ?? []
  const [selectedId, select] = useState(library[0]?.styles[0].id ?? '')
  const [editor, edit] = useState<EditorTarget | null>(null)
  const [name, setName] = useState('')
  const [draft, setDraft] = useState<StatusPanel | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const { ask, discard, confirmDialog } = useConfirm()
  const selected = statusStyleEntry(library, selectedId)
  const checked = selected && inspectStatusStyle(selected)
  const design = checked?.data ?? null


  const open = (target: EditorTarget) => {
    setError(''); setName(target.name); setDraft(target.design); edit(target)
  }
  const importFile = async (file: File) => {
    setError('')
    try {
      if (file.size > statusPanelImportLimit) throw new Error('状态面板 JSON 不能超过 256 KiB。')
      let raw: unknown
      try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/u, '')) }
      catch { throw new Error('请选择 UTF-8 编码的状态面板 JSON 文件。') }
      const parsed = statusPanelSchema.safeParse(raw)
      if (!parsed.success) throw new Error(statusValidationMessage(parsed.error))
      open({ name: file.name.replace(/\.json$/iu, '').slice(0, 120).trim() || '导入的状态面板', design: parsed.data })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导入失败') }
  }
  const adopt = () => {
    if (!editor || !draft || !name.trim() || working) return
    const { fields, actions, contextRules, replyChoices, modelActions, ...appearance } = draft
    const style = { id: editor.styleId ?? crypto.randomUUID(), name: name.trim(), ...appearance }
    if (editor.groupId) {
      change({ ...config, statusPanels: library.map((group) => group.id !== editor.groupId ? group : {
        ...group, ...(editor.styleId && { fields, actions, contextRules, replyChoices, modelActions }), styles: editor.styleId ? group.styles.map((item) => item.id === style.id ? style : item) : [...group.styles, style],
      }) })
    } else change({ ...config, statusPanels: [...library, { id: crypto.randomUUID(), fields, actions, contextRules, replyChoices, modelActions, styles: [style] }] })
    select(style.id); edit(null)
  }
  const remove = async () => {
    if (!selected || !await ask({ title: '移除状态面板样式？', description: `保存全局设置后移除「${selected.style.name}」。若有实体或预设引用此样式，须先取消引用。`, confirmLabel: '移除样式', destructiveIcon: true })) return
    const remaining = library.flatMap((group) => {
      const styles = group.styles.filter(({ id }) => id !== selected.style.id)
      return styles.length ? [{ ...group, styles }] : []
    })
    change({ ...config, statusPanels: remaining }); select(remaining[0]?.styles[0].id ?? '')
  }
  const close = async () => {
    if (working || !editor) return
    if ((name === editor.name && draft === editor.design) || await discard('关闭后不会把本次编辑应用到状态面板库。')) edit(null)
  }
  return <>
    <input ref={fileInput} type="file" accept=".json,application/json" aria-label="选择状态面板 JSON 文件" hidden onChange={(event) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) void importFile(file)
    }} />
    {error && <p className="error-box mb-3" role="alert">{error}</p>}
    <ResourceEditor label="状态面板样式列表"
      items={library.flatMap((group) => group.styles.map((style) => <ResourceItem key={style.id} aria-pressed={style.id === selectedId} onClick={() => select(style.id)}>
        <strong>{style.name}</strong><small>{group.fields.length} 个字段{group.styles.length > 1 ? ` · ${group.styles.length} 款共用状态` : ''}</small>
      </ResourceItem>))}
      actions={<>
        <ResourceAdd onClick={() => open({ name: '新状态面板', design: null })}>新建状态面板</ResourceAdd>
        <ResourceAction icon={<Upload size={14} aria-hidden="true" />} onClick={() => fileInput.current?.click()}>导入 JSON</ResourceAction>
      </>}>
      {selected ? <SettingsSection title={selected.style.name} action={<ResourceRemove onClick={() => void remove()}>移除样式</ResourceRemove>}>
        {design ? <>
          <StatusPanelContent design={design} values={statusValues(design.fields)} name={selected.style.name} />
          <p className="hint mt-2">预览使用字段的初始值。实体引用此样式后，显示各自会话的状态。</p>
        </> : checked?.error && <p className="error-box" role="alert">{statusValidationMessage(checked.error)}</p>}
        <div className="settings-inline-actions mt-3">
          <Button type="button" variant="secondary" onClick={() => {
            const { group, style } = selected
            const initialSource = design ? undefined : JSON.stringify({ fields: group.fields, actions: group.actions,
              contextRules: group.contextRules, replyChoices: group.replyChoices, modelActions: group.modelActions, layout: style.layout, css: style.css }, null, 2)
            open({ groupId: group.id, styleId: style.id, name: style.name, design, initialSource })
          }}>编辑状态面板</Button>
          {design && <Button type="button" variant="secondary" onClick={() => open({ groupId: selected.group.id, name: `${selected.style.name} · 新样式`.slice(0, 120), design })}>另存为样式</Button>}
        </div>
      </SettingsSection> : <section className="settings-empty-state"><h4>还没有状态面板</h4><p>新建一款让 AI 设计，或从已有面板 JSON 导入。保存后可在实体里选择。</p></section>}
    </ResourceEditor>
    {editor && <Dialog title={editor.styleId ? '编辑状态面板' : editor.groupId ? '另存为样式' : '新建状态面板'} className="status-library-dialog" onClose={() => void close()}
      footer={<div className="app-dialog-actions"><Button type="button" variant="secondary" disabled={working} onClick={() => void close()}>取消</Button>
        <Button type="button" disabled={working || !name.trim() || !draft} onClick={adopt}>应用到库草稿</Button></div>}>
      <StatusPanelField name={name} setName={setName} global={config} design={draft} change={setDraft} lockedFields={!!editor.groupId} lockedBehavior={!!editor.groupId && !editor.styleId} setBusy={setWorking} initialSource={editor.initialSource} />
    </Dialog>}
    {confirmDialog}
  </>
}
