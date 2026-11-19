import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { EntityAppearanceEditor } from './Appearance'
import { ModuleAssembly } from './ModuleAssembly'
import { ModulePicker } from './ModuleCatalog'
import './module-editor.css'

export type PresetDraft = Omit<GlobalPreset, 'id'> & { id: string | null }

type View = 'modules' | 'basic' | 'catalog'

export function PresetEditor({ draft, state, change, busy, error, save, back, close }: {
  draft: PresetDraft; state: ChatState; change: (draft: PresetDraft) => void; busy: boolean; error: string
  save: () => void; back: () => void; close: () => void
}) {
  const [view, setView] = useState<View>('modules')
  const [selectedId, setSelectedId] = useState<string | null>(draft.modules[0]?.templateId ?? null)
  const [importing, setImporting] = useState(false)
  const returnFocus = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const scopeId = useId()
  const name = draft.name.trim() || '未命名预设'
  const disabled = busy || importing

  useLayoutEffect(() => {
    if (view === 'basic') nameInput.current?.focus()
    if (view === 'modules') {
      returnFocus.current?.focus({ preventScroll: true })
      returnFocus.current = null
    }
  }, [view])

  const open = (next: 'basic' | 'catalog', trigger: HTMLButtonElement) => {
    returnFocus.current = trigger
    setView(next)
  }
  const backToModules = () => setView('modules')
  const addModule = (module: ModuleDescriptor) => {
    const templateId = crypto.randomUUID()
    change({ ...draft, modules: [...draft.modules, {
      templateId, moduleId: module.moduleId, name: module.name, configVersion: module.configVersion,
      enabled: true, config: structuredClone(module.defaultConfig),
    }] })
    returnFocus.current = null
    setSelectedId(templateId)
    backToModules()
  }
  const title = view === 'catalog' ? '添加模块' : view === 'basic' ? `基本信息：${name}`
    : `${draft.id === null ? '新建全局预设' : '编辑全局预设'}：${name}`

  return <Dialog title={title} bare className="module-editor-dialog" descriptionId={view === 'modules' ? scopeId : undefined}
    closeLabel={view === 'modules' ? '关闭编辑器' : '返回模块装配'} onClose={() => {
      if (disabled) return
      if (view === 'modules') close(); else backToModules()
    }}>
    <fieldset disabled={disabled} className="module-editor-form">
      <div className="module-editor-main" hidden={view !== 'modules'}>
        <div className="module-editor-scope">
          <p id={scopeId} className="hint">只影响之后从此预设创建的实体。已有实体和会话不变。</p>
          <Button type="button" variant="quiet" onClick={(event) => open('basic', event.currentTarget)}>基本信息</Button>
        </div>
        <ModuleAssembly items={draft.modules} identity={(item) => item.templateId} modules={state.modules} selectedId={selectedId} select={setSelectedId}
          change={(modules) => change({ ...draft, modules })} openCatalog={(trigger) => open('catalog', trigger)}
          persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)} mode="preset" />
      </div>
      {view === 'catalog' && <ModulePicker items={draft.modules} modules={state.modules} add={addModule} />}
      {view === 'basic' && <section className="module-editor-basic" aria-label="基本信息">
        <div className="module-editor-identity">
          <label>预设名称<input ref={nameInput} maxLength={120} value={draft.name} onChange={(event) => change({ ...draft, name: event.target.value })} /></label>
          <label>预设说明<textarea maxLength={2000} value={draft.description} onChange={(event) => change({ ...draft, description: event.target.value })} /></label>
        </div>
        <EntityAppearanceEditor value={draft.appearance ?? { avatar: null, cover: null }} change={(appearance) => change({ ...draft, appearance })} importing={setImporting} />
      </section>}
      <footer className="module-editor-footer">
        {view !== 'catalog' && error && <p role="alert" className="error-box">{error}</p>}
        <div className="module-editor-footer-bar">
          {view === 'catalog' ? <Button type="button" variant="secondary" onClick={backToModules}>取消选择</Button> : <>
            <Button type="button" variant="quiet" onClick={view === 'basic' ? backToModules : back}>{view === 'basic' ? '返回模块' : '返回预设列表'}</Button>
            <Button type="button" disabled={!draft.name.trim()} onClick={save}>保存预设</Button>
          </>}
        </div>
      </footer>
    </fieldset>
  </Dialog>
}
