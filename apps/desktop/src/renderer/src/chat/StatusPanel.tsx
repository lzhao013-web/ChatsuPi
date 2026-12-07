import type { CSSProperties, ReactNode } from 'react'
import type { DisplayResource, ContentSnapshot } from '@chatsupi/core/entity-content'
import { ResourceValue } from './ResourceValue'
import { matchesStatus, statusNumberMax, type StatusField, type StatusNode, type StatusPanel,
  type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'
import { StatusStyleFrame } from './StatusStyleFrame'
import './status-panel.css'

export function StatusPanelContent({ design, values, name, historical = false, controls, sources, resources }: {
  resources?: readonly DisplayResource[]
  sources?: ContentSnapshot
  design: StatusPanel; values: StatusValues; name: string; historical?: boolean
  controls?: { fixed?: ReactNode; reply?: ReactNode; notice?: ReactNode; details?: ReactNode }
}) {
  const fieldMap = new Map(design.fields.map(field => [field.id, field]))
  const render = (node: StatusNode, key: number) => {
    if (node.when && !matchesStatus(values, node.when)) return null
    const props = { 'data-kind': node.kind, className: `status-layout-${node.kind}${node.className ? ` ${node.className}` : ''}` }
    if ('field' in node) {
      if (historical && (!Object.hasOwn(values, node.field))) return null
      const field = fieldMap.get(node.field)!
      const value = values[node.field] ?? field.initial
      const title = node.label ?? field.label
      const formatted = Array.isArray(value) ? value.join('、') : String(value)
      if (node.kind === 'meter' && field.kind === 'number') {
        const numeric = value as number
        const max = statusNumberMax(field, values)
        const indicator = Math.max(field.min, Math.min(max, numeric))
        const percent = (indicator - field.min) / (max - field.min) * 100
        return <div key={key} {...props} data-field={field.id}>
          {(title || node.showValue !== false) && <div className="status-meter-caption"><span>{title}</span>{node.showValue !== false && <span>{formatted}{node.suffix}</span>}</div>}
          <div className="status-meter-track" role="meter" aria-label={title || field.label} aria-valuemin={field.min} aria-valuemax={max} aria-valuenow={indicator} aria-valuetext={indicator !== numeric ? `${numeric}，不在当前范围内` : undefined}>
            <div className="status-meter-fill" style={{ '--status-meter-percent': `${percent}%` } as CSSProperties} />
          </div>
        </div>
      }
      return <div key={key} {...props} data-field={field.id} data-value={field.kind === 'choice' ? formatted : undefined}>
        {title && <span className="status-value-label">{title}</span>}<span>{formatted || '—'}{node.suffix}</span>
      </div>
    }
    if (node.kind === 'resources') {
      const items = resources?.filter(r => r.content.kind === node.valueType) ?? []
      return <section key={key} {...props} data-resource-type={node.valueType} aria-label={node.label}><strong>{node.label}</strong>
        {items.length ? items.map(item => <figure key={item.id}><figcaption>{item.label}</figcaption><ResourceValue label={item.label} result={item.content} playback={'versionKey' in item} /></figure>) : <small className="hint">暂无此类资源</small>}
      </section>
    }
    if (node.kind === 'content') {
      const result = sources?.[node.slot]
      if (historical && (!result || (!('issue' in result) && result.kind !== node.valueType))) return null
      return <div key={key} {...props} data-slot={node.slot}><span className="status-value-label">{node.label}</span>
        <ResourceValue result={result ?? { issue: '在实体装配时选择内容来源' }} label={node.label} /></div>
    }
    if (node.kind === 'text') return <div key={key} {...props}>{node.text}</div>
    return <div key={key} {...props} aria-hidden="true" />
  }
  const panel = <section className="status-panel-content" data-kind="status-panel" aria-label={name} data-testid="status-panel">
    <div className="status-panel-layout" data-layout-root="">
      {design.layout.map(render)}
      {controls?.fixed && <div className="status-operation-strip" data-kind="actions">{controls.fixed}</div>}
      {controls?.reply && <div className="status-reply-actions" data-kind="reply-actions">{controls.reply}</div>}
      {controls?.notice}
      {controls?.details && <div className="status-current-controls" data-kind="controls">{controls.details}</div>}
    </div>
  </section>
  return design.css ? <StatusStyleFrame title={name} css={design.css} sources={sources} resources={resources}>{panel}</StatusStyleFrame> : panel
}

export function StatusValueControl({ field, value, change, preview = false }: { field: StatusField; value: StatusValue; change: (next: StatusValue) => void; preview?: boolean }) {
  return <label>{field.label}
    {field.kind === 'choice' ? <select value={String(value)} onChange={(event) => change(event.target.value)}>
      {field.choices.map((choice) => <option key={choice}>{choice}</option>)}
    </select> : field.kind === 'number' ? <input type={preview ? 'range' : 'number'} min={field.min} max={field.max}
      step={preview ? (field.max - field.min) / 100 : 'any'} value={String(value)} onChange={(event) => {
        const next = event.target.valueAsNumber
        change(Number.isFinite(next) ? Number(next.toPrecision(9)) : '')
      }} /> : field.kind === 'list' ? <textarea value={Array.isArray(value) ? value.join('\n') : value} rows={3} placeholder="每行一项"
      onChange={(event) => change(event.target.value)} /> : <textarea value={String(value)} rows={2} maxLength={600} onChange={(event) => change(event.target.value)} />}
  </label>
}

export function statusControlValue(field: StatusField, value: StatusValue): StatusValue {
  return field.kind === 'list' && typeof value === 'string' ? value.split('\n').map((line) => line.trim()).filter(Boolean) : value
}