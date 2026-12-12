import { createElement, useMemo, type CSSProperties, type ReactNode } from 'react'
import type { SlottedResource, ContentSnapshot } from '@chatsupi/core/entity-content'
import { ResourceValue } from './ResourceValue'
import { matchesStatus, parseStatusTemplate, statusNumberMax, type StatusField, type StatusPanel,
  type StatusTemplateNode, type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'
import { StatusStyleFrame } from './StatusStyleFrame'
import './status-panel.css'

export function StatusPanelContent({ design, values, name, historical = false, controls, sources, resources }: {
  resources?: readonly SlottedResource[]
  sources?: ContentSnapshot
  design: StatusPanel; values: StatusValues; name: string; historical?: boolean
  controls?: { fixed?: ReactNode; reply?: ReactNode; notice?: ReactNode; details?: ReactNode }
}) {
  const template = useMemo(() => parseStatusTemplate(design.html), [design.html])
  const fieldMap = new Map(design.fields.map(field => [field.id, field]))
  const actionSources = new Set(template.bindings.flatMap(node => node.kind === 'panel-actions' ? [node.binding.source] : []))
  const actions = (source: 'fixed' | 'reply', props?: Record<string, string | boolean>, key?: number) => {
    const content = controls?.[source]
    if (!content) return null
    return <div key={key} {...props} className={`${source === 'fixed' ? 'status-operation-strip' : 'status-reply-actions'} ${props?.className ?? ''}`}
      data-kind={source === 'fixed' ? 'actions' : 'reply-actions'}>{content}</div>
  }
  const render = (node: StatusTemplateNode, key: number): ReactNode => {
    if (typeof node === 'string') return node
    if (node.when && !matchesStatus(values, node.when)) return null
    if (node.kind === 'element') {
      const props = { ...node.props, key }
      return node.children.length ? createElement(node.tag, props, node.children.map(render)) : createElement(node.tag, props)
    }
    if (node.kind === 'panel-actions') return actions(node.binding.source, node.props, key)
    if (node.kind === 'panel-field') {
      const { ref, view, label, suffix, 'hide-value': hideValue } = node.binding
      if (historical && !Object.hasOwn(values, ref)) return null
      const field = fieldMap.get(ref)!
      const value = values[ref] ?? field.initial
      const title = label ?? field.label
      const formatted = Array.isArray(value) ? value.join('、') : String(value)
      const props = { ...node.props, 'data-kind': view, 'data-field': ref,
        'data-value': field.kind === 'choice' || field.kind === 'number' ? formatted : undefined,
        className: `status-layout-${view} ${node.props.className ?? ''}` }
      if (view === 'meter' && field.kind === 'number') {
        const numeric = value as number
        const max = statusNumberMax(field, values)
        const indicator = Math.max(field.min, Math.min(max, numeric))
        const percent = (indicator - field.min) / (max - field.min) * 100
        return <div key={key} {...props}>
          {(title || hideValue === undefined) && <div className="status-meter-caption"><span>{title}</span>{hideValue === undefined && <span className="status-value">{formatted}{suffix}</span>}</div>}
          <div className="status-meter-track" role="meter" aria-label={title || field.label} aria-valuemin={field.min} aria-valuemax={max} aria-valuenow={indicator} aria-valuetext={indicator !== numeric ? `${numeric}，不在当前范围内` : undefined}>
            <div className="status-meter-fill" style={{ '--status-meter-percent': `${percent}%` } as CSSProperties} />
          </div>
        </div>
      }
      return <div key={key} {...props}>
        {title && <span className="status-value-label">{title}</span>}{hideValue === undefined && <span className="status-value">{formatted || '—'}{suffix}</span>}
      </div>
    }
    if (node.kind === 'panel-resources') {
      const { type, label, slot } = node.binding
      const items = resources?.filter(r => r.content.kind === type && r.slot === slot) ?? []
      return <section key={key} {...node.props} className={`status-layout-resources ${node.props.className ?? ''}`} data-kind="resources" data-resource-type={type} data-resource-slot={slot} aria-label={label}><strong>{label}</strong>
        {items.length ? items.map(item => <figure key={item.id}>{item.label !== label && <figcaption>{item.label}</figcaption>}<ResourceValue label={item.label} result={item.content} playback={'versionKey' in item} /></figure>) : <small className="hint">{slot === undefined ? '暂无此类资源' : '暂无投递内容'}</small>}
      </section>
    }
    const { slot, type, label } = node.binding
    const result = sources?.[slot]
    if (historical && (!result || (!('issue' in result) && result.kind !== type))) return null
    return <div key={key} {...node.props} className={`status-layout-content ${node.props.className ?? ''}`} data-kind="content" data-slot={slot}><span className="status-value-label">{label}</span>
      <ResourceValue result={result ?? { issue: '在实体装配时选择内容来源' }} label={label} /></div>
  }
  return <>
    <StatusStyleFrame title={name} css={design.css ?? ''} sources={sources} resources={resources}>
      <section className="status-panel-content" data-kind="status-panel" aria-label={name} data-testid="status-panel">
        <div className="status-panel-layout" data-layout-root="" data-image-gallery>
          {template.nodes.map(render)}
          {!actionSources.has('fixed') && actions('fixed')}
          {!actionSources.has('reply') && actions('reply')}
          {controls?.details && <div className="status-current-controls" data-kind="controls">{controls.details}</div>}
        </div>
      </section>
    </StatusStyleFrame>
    {controls?.notice}
  </>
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