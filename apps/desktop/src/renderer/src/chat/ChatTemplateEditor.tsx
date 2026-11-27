import { useId } from 'react'
import { chatTemplateThinkingParams, chatTemplateThinkingSchema, presetChatTemplateThinking, type ChatTemplateThinking, type TemplateValue } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'

const valueTypes = {
  omit: { label: '不发送', value: undefined }, true: { label: '是（true）', value: true }, false: { label: '否（false）', value: false },
  string: { label: '文本', value: '' }, number: { label: '数字', value: 0 }, null: { label: '空值（null）', value: null },
} as const

function ValueField({ label, value, change, canOmit }: {
  label: string; value: TemplateValue | undefined; change: (value: TemplateValue | undefined) => void; canOmit?: boolean
}) {
  const kind = value === undefined ? 'omit' : value === null ? 'null' : value === true ? 'true' : value === false ? 'false' : typeof value as 'string' | 'number'
  return <div className="template-value-field">
    <label>{label}<select className="settings-choice" aria-label={label} value={kind} onChange={(event) => change(valueTypes[event.target.value as keyof typeof valueTypes].value)}>
      {Object.entries(valueTypes).filter(([type]) => canOmit || type !== 'omit').map(([type, option]) => <option key={type} value={type}>{option.label}</option>)}
    </select></label>
    {typeof value === 'string' && <input aria-label={`${label}的文本`} value={value} maxLength={256} onChange={(event) => change(event.target.value)} />}
    {typeof value === 'number' && <input aria-label={`${label}的数字`} type="number" step="any" value={Number.isFinite(value) ? value : ''} onChange={(event) => change(event.target.valueAsNumber)} />}
  </div>
}

export function ChatTemplateEditor({ value, change }: { value: ChatTemplateThinking | undefined; change: (value: ChatTemplateThinking | undefined) => void }) {
  const titleId = useId()
  const template = value ?? presetChatTemplateThinking
  const validation = chatTemplateThinkingSchema.safeParse(template)
  const format = (enabled: boolean) => {
    if (!validation.success) return ''
    const params = chatTemplateThinkingParams(validation.data, enabled)
    return Object.keys(params).length ? JSON.stringify(params, null, 2) : '不发送模板参数'
  }
  return <div className="thinking-template" aria-labelledby={titleId} role="group">
    <div className="thinking-template-heading">
      <div><h5 id={titleId}>聊天模板参数</h5><p className="hint">{value ? '自定义字段会写入 chat_template_kwargs。' : '使用内置预设：enable_thinking 和 preserve_thinking。'}</p></div>
      {value
        ? <Button type="button" variant="secondary" className="thinking-template-action" onClick={() => change(undefined)}>恢复内置预设</Button>
        : <Button type="button" variant="secondary" className="thinking-template-action" onClick={() => change(structuredClone(presetChatTemplateThinking))}>自定义模板参数</Button>}
    </div>
    {value && <div className="thinking-template-fields">
      <label>开关字段名<input value={value.field} maxLength={80} onChange={(event) => change({ ...value, field: event.target.value })} /></label>
      <div className="settings-field-grid">
        <ValueField label="开启时的值" canOmit value={value.on} change={(on) => change({ ...value, on })} />
        <ValueField label="关闭时的值" canOmit value={value.off} change={(off) => change({ ...value, off })} />
      </div>
      <div className="thinking-template-fixed">
        <div className="thinking-template-heading"><div><h6>固定参数</h6><p className="hint">显式开启或关闭时都会发送。</p></div>
          <button type="button" className="text-button" disabled={value.fixed.length >= 12} onClick={() => change({ ...value, fixed: [...value.fixed, { field: '', value: true }] })}>添加固定参数</button>
        </div>
        {value.fixed.map((item, index) => <div className="thinking-template-row" key={index}>
          <label>字段名<input aria-label={`固定参数 ${index + 1} 的字段名`} value={item.field} maxLength={80} onChange={(event) => {
            const field = event.target.value
            change({ ...value, fixed: value.fixed.map((entry, i) => i === index ? { ...entry, field } : entry) })
          }} /></label>
          <ValueField label={`固定参数 ${index + 1} 的值`} value={item.value} change={(next) => {
            if (next !== undefined) change({ ...value, fixed: value.fixed.map((entry, i) => i === index ? { ...entry, value: next } : entry) })
          }} />
          <button type="button" className="text-button danger-button" aria-label={`移除固定参数 ${index + 1}`} onClick={() => change({ ...value, fixed: value.fixed.filter((_, i) => i !== index) })}>移除</button>
        </div>)}
      </div>
    </div>}
    {validation.success ? <details className="thinking-template-preview" open={value !== undefined}>
      <summary>查看请求预览</summary>
      <div className="settings-field-grid">
        <div><p>开启时</p><pre aria-label="开启时的模板参数">{format(true)}</pre></div>
        <div><p>关闭时</p><pre aria-label="关闭时的模板参数">{format(false)}</pre></div>
      </div>
    </details> : <p role="alert" className="warning-box">{validation.error.issues[0].message}</p>}
  </div>
}
