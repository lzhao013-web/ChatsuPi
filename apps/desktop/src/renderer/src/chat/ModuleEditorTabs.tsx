import type { KeyboardEvent } from 'react'

const tabs = [{ id: 'basic', label: '基本信息' }, { id: 'modules', label: '模块装配' }] as const
export type ModuleEditorTab = (typeof tabs)[number]['id']

export function ModuleEditorTabs({ editorId, label, tab, change, nameErrorId }: {
  editorId: string; label: string; tab: ModuleEditorTab; change: (tab: ModuleEditorTab) => void; nameErrorId?: string
}) {
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === 'Home' ? 'basic' : event.key === 'End' ? 'modules'
      : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? (tab === 'modules' ? 'basic' : 'modules') : null
    if (!next) return
    event.preventDefault()
    change(next)
    event.currentTarget.querySelectorAll('button')[next === 'basic' ? 0 : 1]?.focus()
  }

  return <div className="preset-view-switch module-editor-tabs" role="tablist" aria-label={label} onKeyDown={navigate}>
    {tabs.map(({ id, label }) => <button key={id} type="button" role="tab" id={`${editorId}-${id}-tab`} aria-controls={`${editorId}-${id}`}
      aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => change(id)}
      aria-describedby={id === 'basic' ? nameErrorId : undefined}>
      {label}{id === 'basic' && nameErrorId && <span className="module-editor-tab-issue" aria-hidden="true">缺少名称</span>}
    </button>)}
  </div>
}
