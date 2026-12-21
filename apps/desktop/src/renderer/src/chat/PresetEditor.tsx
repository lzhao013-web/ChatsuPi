import { SettingsSection } from '../components/ui/settings'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, ModuleStart, ModuleDescriptor, PresetImportOptions, PresetImportReview } from '@chatsupi/core/preset-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import type { StoreCharacter } from './CharacterSource'
import { ModuleAssembly } from './ModuleAssembly'
import { ModulePicker } from './ModuleCatalog'
import { ModuleEditorTabs, type ModuleEditorTab } from './ModuleEditorTabs'
import { PresetImportReview as ImportReview } from './PresetImportReview'
import './module-editor.css'

export type PresetDraft = Omit<GlobalPreset, 'id'> & { id: string | null }

type View = ModuleEditorTab | 'catalog'

export function PresetEditor({ draft, state, change, busy, error, importReview, reconvert, save, back, close, storeCharacter }: {
  storeCharacter: StoreCharacter; draft: PresetDraft; state: ChatState; change: (draft: PresetDraft) => void; busy: boolean; error: string
  importReview: PresetImportReview | null; reconvert: (options: PresetImportOptions) => void; save: () => void; back: () => void; close: () => void
}) {
  const [view, setView] = useState<View>(draft.id === null ? 'basic' : 'modules')
  const [selectedId, setSelectedId] = useState<string | null>(draft.modules[0]?.templateId ?? null)
  const [validateName, setValidateName] = useState(false)
  const returnFocus = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const focusNameOnOpen = useRef(draft.id === null)
  const editorId = useId()
  const nameErrorId = `${editorId}-name-error`
  const trimmedName = draft.name.trim()
  const nameInvalid = validateName && !trimmedName

  useLayoutEffect(() => {
    if (view === 'basic' && focusNameOnOpen.current) {
      focusNameOnOpen.current = false
      nameInput.current?.focus()
    }
    if (view === 'modules') {
      returnFocus.current?.focus({ preventScroll: true })
      returnFocus.current = null
    }
  }, [view])

  const saveDraft = () => {
    if (trimmedName) { save(); return }
    setValidateName(true)
    if (view === 'basic') nameInput.current?.focus()
    else {
      focusNameOnOpen.current = true
      setView('basic')
    }
  }
  const openCatalog = (trigger: HTMLButtonElement) => {
    returnFocus.current = trigger
    setView('catalog')
  }
  const backToModules = () => setView('modules')
  const addModule = (module: ModuleDescriptor, start?: ModuleStart) => {
    const templateId = crypto.randomUUID()
    change({ ...draft, modules: [...draft.modules, {
      templateId, moduleId: module.moduleId, name: start?.name ?? module.name, configVersion: module.configVersion,
      enabled: true, config: structuredClone(start?.config ?? module.defaultConfig),
    }] })
    returnFocus.current = null
    setSelectedId(templateId)
    backToModules()
  }
  const inCatalog = view === 'catalog'
  const title = inCatalog ? '添加模块'
    : `${importReview ? '导入酒馆预设' : draft.id === null ? '新建全局预设' : '编辑全局预设'}：${trimmedName || '未命名预设'}`

  return <Dialog title={title} bare className={`module-editor-dialog${view === 'basic' && !draft.importSource ? ' module-editor-compact' : ''}`} descriptionId={inCatalog ? undefined : `${editorId}-scope`}
    headerContent={!inCatalog && <fieldset className="module-editor-top" disabled={busy}><ModuleEditorTabs editorId={editorId} label="预设编辑内容" tab={view} change={setView} nameErrorId={nameInvalid ? nameErrorId : undefined} /></fieldset>}
    {...(inCatalog ? { back: { label: '返回模块装配', action: backToModules } } : { onClose: close })}>
    <fieldset disabled={busy} className="module-editor-form">
      {!inCatalog && <p id={`${editorId}-scope`} className="sr-only">只影响之后从此预设创建的实体。已有实体和会话不变。</p>}
      <div className="module-editor-main" role="tabpanel" id={`${editorId}-modules`} aria-labelledby={`${editorId}-modules-tab`} hidden={view !== 'modules'}>
        <ModuleAssembly storeCharacter={storeCharacter} global={state.global} items={draft.modules} identity={(item) => item.templateId} modules={state.modules} books={state.global.worldBooks} selectedId={selectedId} select={setSelectedId}
          change={(modules) => change({ ...draft, modules })} openCatalog={openCatalog}
          persona={state.global.personas.find((item) => item.id === state.global.defaultUserPersonaId)} mode="preset" />
      </div>
      {inCatalog && <ModulePicker items={draft.modules} modules={state.modules} hideExperimentalModules={state.global.hideExperimentalModules} add={addModule} />}
      <section className="module-editor-basic module-editor-tab-panel" role="tabpanel" id={`${editorId}-basic`} aria-labelledby={`${editorId}-basic-tab`} hidden={view !== 'basic'}>
        <SettingsSection className="module-editor-identity">
          <div>
            <label>预设名称<input ref={nameInput} maxLength={120} value={draft.name} required aria-invalid={nameInvalid || undefined}
              aria-describedby={nameInvalid ? nameErrorId : undefined} onChange={(event) => change({ ...draft, name: event.target.value })} /></label>
            {nameInvalid && <p id={nameErrorId} className="module-editor-name-error" role="alert">请输入预设名称。</p>}
          </div>
          <label>预设说明<textarea maxLength={2000} value={draft.description} onChange={(event) => change({ ...draft, description: event.target.value })} /></label>
        </SettingsSection>
        {importReview && draft.importSource && <ImportReview key={JSON.stringify(draft.importSource.options)} review={importReview} options={draft.importSource.options} apply={reconvert} />}
        {draft.importSource && <section className="preset-import-review" aria-label="预设来源">
          <h3>来源：{draft.importSource.filename}</h3>
          <p className="hint">原始 JSON 随预设保存，不发送给模型，也不执行其中的脚本。只有模块装配中的有效内容参与请求。复制预设保留来源，从实体另存不包含来源。</p>
          <details className="inspector-disclosure"><summary>查看原始 JSON</summary><pre className="preset-source-text" tabIndex={0}>{draft.importSource.text}</pre></details>
          {!importReview && <Button type="button" variant="secondary" onClick={() => reconvert(draft.importSource!.options)}>从来源重新转换</Button>}
        </section>}
      </section>
      {!inCatalog && <footer className="module-editor-footer">
        {error && <p role="alert" className="error-box">{error}</p>}
        <div className="module-editor-footer-bar">
          <div className="module-editor-footer-group">
            {draft.id !== null && <span className="hint module-change">已有实体和会话不受影响。</span>}
          </div>
          <div className="module-editor-footer-group">
            <Button type="button" variant="secondary" onClick={back}>返回列表</Button>
            <Button type="button" onClick={saveDraft}>保存预设</Button>
          </div>
        </div>
      </footer>}
    </fieldset>
  </Dialog>
}
