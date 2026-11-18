import type { VariableBinding } from '@chatsupi/core/chat-contracts'
import { renderTemplate } from '@chatsupi/core/templates'

export function TemplatePreview({ text, enabled, participates, bindings }: { text: string; enabled: boolean; participates: boolean; bindings: VariableBinding[] }) {
  if (!enabled) return <p className="hint">按普通文本使用，不展开名称变量。</p>
  if (!participates) return <p className="hint">条目或实例已停用，本次不展开模板。</p>
  let expanded: string
  try { expanded = renderTemplate(text, bindings) }
  catch (error) { return <p className="error-box" data-testid="template-error">{error instanceof Error ? error.message : '模板预览失败'}</p> }
  return <TemplateExpansion expanded={expanded} bindings={bindings} defaultOpen />
}

export function TemplateExpansion({ expanded, bindings, defaultOpen }: { expanded: string; bindings: VariableBinding[]; defaultOpen?: boolean }) {
  return <details className="text-sm" open={defaultOpen}><summary>模板展开预览</summary><pre data-testid="template-preview">{expanded || '（空内容）'}</pre>
    <p className="hint">只替换 {'{{char}}'} 和 {'{{user}}'}，不递归。用 {'\\{{char}}'} 或 {'\\{{user}}'} 保留字面占位符。保存不请求模型。</p>
    {bindings.filter((binding) => binding.active).map((binding) => <p className="hint" key={`${binding.instanceId}:${binding.name}`}>{`{{${binding.name}}}`} = {binding.value || '（空名称）'} · {binding.label} · {binding.overridden ? '会话覆盖' : '实例默认'}</p>)}
  </details>
}
