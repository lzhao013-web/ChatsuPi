import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import { renderTemplate } from '@chatsupi/core/templates'
import './context-editor.css'

export function TemplateVariableChips({ bindings, onInsert, disabled }: {
  bindings: VariableBinding[]; onInsert: (token: string) => void; disabled?: boolean
}) {
  const active = bindings.filter((binding) => binding.active)
  const names = active.length ? [...new Set(active.map((binding) => binding.name))] : ['char', 'user'] as const
  return <div className="template-variable-chips" role="group" aria-label="插入名称变量">
    {names.map((name) => {
      const binding = active.find((item) => item.name === name)
      const token = `{{${name}}}`
      return <button key={name} type="button" className="template-variable-chip" disabled={disabled}
        title={binding ? `插入 ${token}（当前展开为：${binding.value || '空名称'}）` : `插入 ${token}`}
        onClick={() => onInsert(token)}>
        <span>+ {token}</span>
        {binding && <small>{binding.value || '空'}</small>}
      </button>
    })}
  </div>
}

export function TemplatePreview({ text, enabled, participates, bindings }: { text: string; enabled: boolean; participates: boolean; bindings: VariableBinding[] }) {
  if (!enabled) return <p className="context-inline-note">按普通文本使用，不展开名称变量。</p>
  if (!participates) return <p className="context-inline-note">条目或实例已停用，本次不展开模板。</p>
  let expanded: string
  try { expanded = renderTemplate(text, bindings) }
  catch (error) { return <p className="error-box" data-testid="template-error">{error instanceof Error ? error.message : '模板预览失败'}</p> }
  return <TemplateExpansion expanded={expanded} bindings={bindings} defaultOpen />
}

export function TemplateExpansion({ expanded, bindings, defaultOpen }: { expanded: string; bindings: VariableBinding[]; defaultOpen?: boolean }) {
  const active = bindings.filter((binding) => binding.active)
  return <details className="template-expansion text-sm" open={defaultOpen}>
    <summary>模板展开预览</summary>
    <div className="template-expansion-body">
      <pre data-testid="template-preview">{expanded || '（空内容）'}</pre>
      {active.length > 0 && <div className="template-binding-list">
        {active.map((binding) => <span className="template-binding-pill" key={`${binding.instanceId}:${binding.name}`}>
          <code>{`{{${binding.name}}}`}</code> = {binding.value || '（空名称）'} · {binding.label} · {binding.overridden ? '会话覆盖' : '实例默认'}
        </span>)}
      </div>}
      <p className="hint">只替换 {'{{char}}'} 和 {'{{user}}'}，不递归。用 {'\\{{char}}'} 或 {'\\{{user}}'} 保留字面占位符。保存不请求模型。</p>
    </div>
  </details>
}
