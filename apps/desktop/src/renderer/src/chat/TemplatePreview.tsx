import type { RandomSource } from '@chatsupi/core/random-sources'
import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import { MacroRuntime, renderTemplate } from '@chatsupi/core/templates'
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

export function TemplatePreview({ text, enabled, participates, bindings, variables, custom, randomSources }: { randomSources?: RandomSource[]; text: string; enabled: boolean; participates: boolean; bindings: VariableBinding[]; variables?: Record<string, string>; custom?: Record<string, string> }) {
  if (!enabled) return <p className="context-inline-note">按普通文本使用，不展开宏。</p>
  if (!participates) return <p className="context-inline-note">条目或实例已停用，本次不展开模板。</p>
  let expanded: string
  try { expanded = renderTemplate(text, bindings, MacroRuntime.withSources(randomSources, variables), custom) }
  catch (error) { return <p className="error-box" data-testid="template-error">{error instanceof Error ? error.message : '模板预览失败'}</p> }
  return <TemplateExpansion expanded={expanded} bindings={bindings} defaultOpen />
}

export function TemplateExpansion({ expanded, bindings, defaultOpen }: { expanded: string; bindings: VariableBinding[]; defaultOpen?: boolean }) {
  return <details className="template-expansion text-sm" open={defaultOpen}>
    <summary>模板展开预览</summary>
    <div className="template-expansion-body">
      <pre data-testid="template-preview">{expanded || '（空内容）'}</pre>
      <TemplateNotes bindings={bindings} />
    </div>
  </details>
}

export function TemplateNotes({ bindings }: { bindings: VariableBinding[] }) {
  const active = bindings.filter((binding) => binding.active)
  return <>
    {active.length > 0 && <div className="template-binding-list">
      {active.map((binding) => <span className="template-binding-pill" key={`${binding.instanceId}:${binding.name}`}>
        <code>{`{{${binding.name}}}`}</code> = {binding.value || '（空名称）'} · {binding.label} · {binding.overridden ? '会话覆盖' : '实例默认'}
      </span>)}
    </div>}
    <p className="hint">用 <code>{'{{now.datetime}}'}</code> 插入电脑的本地日期和时间。用 <code>{'{{random.from::通用词库::5}}'}</code> 抽 5 个不同的词。也支持名称、注释、骰子、随机选项、会话变量和嵌套参数。替换得到的文字不再作为宏执行。用 <code>{'\\{{宏}}'}</code> 保留字面内容。</p>
    <p className="hint">字段预览独立计算且不保存变量，跨条目依赖以完整上下文预览为准。正式运行会重新取时和抽取随机结果。</p>
  </>
}
