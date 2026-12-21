import type { KeyboardEvent } from 'react'

const labels = { basic: '基本信息', modules: '模块装配' }
export type ModuleEditorTab = keyof typeof labels
const tabs: ModuleEditorTab[] = ['basic', 'modules']

export function ModuleEditorTabs({ editorId, label, tab, nameErrorId, change: select }: {
  editorId: string; label: string; nameErrorId?: string; tab: ModuleEditorTab; change: (tab: ModuleEditorTab) => void
}) {
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.indexOf(tab)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length : null
    if (next === null) return
    event.preventDefault()
    select(tabs[next])
    event.currentTarget.querySelectorAll('button')[next]?.focus()
  }

  return <div className="ui-segments" role="tablist" aria-label={label} onKeyDown={navigate}>
    {tabs.map(id => <button key={id} type="button" role="tab" id={`${editorId}-${id}-tab`} aria-controls={`${editorId}-${id}`}
      aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => select(id)}
      aria-describedby={id === 'basic' ? nameErrorId : undefined}>
      {labels[id]}{id === 'basic' && nameErrorId && <span className="module-editor-tab-issue" aria-hidden="true">缺少名称</span>}
    </button>)}
  </div>
}
