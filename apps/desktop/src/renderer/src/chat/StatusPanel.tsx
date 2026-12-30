import { createElement, Fragment, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { SlottedResource, ContentResult, ContentSnapshot } from '@chatsupi/core/entity-content'
import { ResourceValue } from './ResourceValue'
import { matchesStatus, parseStatusTemplate, statusNumberMax, type StatusField, type StatusPanel,
  type StatusTemplateNode, type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'
import { sampleReplyActions, StatusActionList, type BoundAction, type StatusControls } from './StatusActionList'
import { StatusStyleFrame } from './StatusStyleFrame'
import './status-panel.css'

type RenderScope = { item?: string; action?: BoundAction; resource?: { result: ContentResult; label: string; playback?: boolean } }

function meterProps(field: Extract<StatusField, { kind: 'number' }>, values: StatusValues, label: string, suffix = '') {
  const numeric = Number(values[field.id] ?? field.initial)
  const max = statusNumberMax(field, values)
  const indicator = Math.max(field.min, Math.min(max, numeric))
  const percent = (indicator - field.min) / (max - field.min) * 100
  return {
    role: 'meter', 'aria-label': label, 'aria-valuemin': field.min, 'aria-valuemax': max, 'aria-valuenow': indicator,
    'aria-valuetext': indicator !== numeric ? `${numeric}，不在当前范围内` : `${numeric}${suffix}`,
    style: { '--status-meter-percent': `${percent}%` } as CSSProperties,
  }
}

export function StatusPanelContent({ design, values, name, historical = false, controls, sources, resources }: {
  resources?: readonly SlottedResource[]
  sources?: ContentSnapshot
  design: StatusPanel; values: StatusValues; name: string; historical?: boolean
  controls?: StatusControls
}) {
  const template = useMemo(() => parseStatusTemplate(design.html), [design.html])
  const fieldMap = new Map(design.fields.map(field => [field.id, field]))
  const missing = (ref: string) => historical && !Object.hasOwn(values, ref)
  const [picked, setPicked] = useState('')
  const replyActions = controls?.preview ? sampleReplyActions(design, values) : controls?.replyActions
  const trialNote = controls?.preview && !!replyActions?.length && <p className="hint" role="status">{picked ? `试用点击：${picked}。未执行。` : '预览按钮仅用于试点。'}</p>
  const actionSources = new Set(template.bindings.flatMap(node => node.kind === 'panel-actions' ? [node.binding.source] : []))
  const actions = (source: 'fixed' | 'reply', props?: Record<string, string | boolean>, key?: number, children?: StatusTemplateNode[]) => {
    if (historical || !controls || controls.editing) return null
    const fromReply = source === 'reply'
    const items = fromReply ? replyActions : design.actions
    const practice = !fromReply && controls.practice
    if (!items?.length && !practice) return null
    const list = practice || <StatusActionList key={key} sources={sources} design={design} values={values} actions={items ?? []} fromReply={fromReply}
      locked={controls.locked} preview={controls.preview} perform={fromReply && controls.preview ? action => setPicked(action.label) : controls.perform}
      renderItem={children ? action => render(children, { action }) : undefined} />
    if (children) return list
    return <div key={key} {...props} className={`${fromReply ? 'status-reply-actions' : 'status-operation-strip'} ${props?.className ?? ''}`}
      data-kind={fromReply ? 'reply-actions' : 'actions'}>
      {fromReply && !controls.preview && <strong>本轮按钮</strong>}{list}{fromReply && !template.custom && trialNote}
    </div>
  }
  const render = (nodes: StatusTemplateNode[], scope: RenderScope = {}): ReactNode => nodes.map((node, key) => {
    if (typeof node === 'string') return node
    if (node.when && !matchesStatus(values, node.when, sources)) return null
    if (node.kind === 'element') {
      const { text, meter, tag } = node
      const field = typeof text === 'object' ? fieldMap.get(text.ref) : undefined
      const gauge = meter ? fieldMap.get(meter) : undefined
      if ((field && missing(field.id)) || (meter && missing(meter))) return null
      const bound = gauge ?? (typeof text === 'object' && text.part === 'value' ? field : undefined)
      const props = { ...node.props, key,
        ...(bound && { 'data-field': bound.id, 'data-value': bound.kind === 'choice' || bound.kind === 'number' ? values[bound.id] : undefined }),
        ...(gauge?.kind === 'number' && meterProps(gauge, values, gauge.label)),
        ...(tag === 'button' && scope.action?.button),
      }
      if (text) {
        let value: StatusValue | undefined
        if (typeof text === 'object' && field) {
          if (text.part === 'value') value = values[field.id] ?? field.initial
          else if (text.part === 'label') value = field.label
          else if (field.kind === 'number') value = text.part === 'min' ? field.min : statusNumberMax(field, values)
        } else if (text === 'item') value = scope.item
        else if (text === 'resource.label') value = scope.resource?.label
        else if (typeof text === 'string') value = scope.action?.[text]
        return createElement(tag, props, Array.isArray(value) ? value.join('、') : value)
      }
      return node.children.length ? createElement(tag, props, render(node.children, scope)) : createElement(tag, props)
    }
    if (node.kind === 'list') {
      const result = scope.resource?.result
      if (result && 'issue' in result) return result.issue
      const items = node.ref ? values[node.ref] : result?.value
      return Array.isArray(items) && items.map((item, i) => <Fragment key={i}>{render(node.children, { item })}</Fragment>)
    }
    if (node.kind === 'resource-value') {
      const resource = scope.resource!
      const result = resource.result
      if ('issue' in result) return result.issue
      if (result.kind === 'image' || result.kind === 'audio' || result.kind === 'rows') return <ResourceValue key={key} {...resource} />
      if (result.kind === 'boolean') return result.value ? '是' : '否'
      return result.kind === 'list' ? result.value.join('、') : result.value
    }
    if (node.kind === 'panel-actions') return actions(node.binding.source, node.props, key, node.children)
    if (node.kind === 'panel-field') {
      const { ref, view, label, suffix, 'hide-value': hideValue } = node.binding
      if (missing(ref)) return null
      const field = fieldMap.get(ref)!
      const value = values[ref] ?? field.initial
      const title = label ?? field.label
      const formatted = Array.isArray(value) ? value.join('、') : String(value)
      const props = { ...node.props, 'data-kind': view, 'data-field': ref,
        'data-value': field.kind === 'choice' || field.kind === 'number' ? formatted : undefined,
        className: `status-layout-${view} ${node.props.className ?? ''}` }
      if (view === 'meter' && field.kind === 'number') {
        return <div key={key} {...props}>
          {(title || hideValue === undefined) && <div className="status-meter-caption"><span>{title}</span>{hideValue === undefined && <span className="status-value">{formatted}{suffix}</span>}</div>}
          <div className="status-meter-track" {...meterProps(field, values, title || field.label, suffix)}>
            <div className="status-meter-fill" />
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
      const children = node.children
      if (children) return items.map(item => <Fragment key={item.id}>{render(children, { resource: {
        result: item.content, label: item.label, playback: 'versionKey' in item,
      } })}</Fragment>)
      return <section key={key} {...node.props} className={`status-layout-resources ${node.props.className ?? ''}`} data-kind="resources" data-resource-type={type} data-resource-slot={slot} aria-label={label}><strong>{label}</strong>
        {items.length ? items.map(item => <figure key={item.id}>{item.label !== label && <figcaption>{item.label}</figcaption>}<ResourceValue label={item.label} result={item.content} playback={'versionKey' in item} /></figure>) : <small className="hint">{slot === undefined ? '暂无此类资源' : '暂无投递内容'}</small>}
      </section>
    }
    const { slot, type, label } = node.binding
    const result = sources?.[slot]
    if (historical && (!result || (!('issue' in result) && result.kind !== type))) return null
    const resource = { result: result ?? { issue: '在实体装配时选择内容来源' }, label }
    if (node.children) return render(node.children, { resource })
    return <div key={key} {...node.props} className={`status-layout-content ${node.props.className ?? ''}`} data-kind="content" data-slot={slot}><span className="status-value-label">{label}</span>
      <ResourceValue {...resource} /></div>
  })
  const extra = <>
    {!actionSources.has('fixed') && actions('fixed')}
    {!actionSources.has('reply') && actions('reply')}
    {controls?.details && <div className="status-current-controls" data-kind="controls">{controls.details}</div>}
  </>
  return <>
    <StatusStyleFrame title={name} css={design.css ?? ''} custom={template.custom} sources={sources} resources={resources}>
      <section className="status-panel-content" data-kind="status-panel" aria-label={name} data-testid="status-panel">
        <div className="status-panel-layout" data-layout-root="" data-image-gallery>
          {render(template.nodes)}
          {!template.custom && extra}
        </div>
      </section>
    </StatusStyleFrame>
    {template.custom && controls && <div className="status-panel-extras">{extra}{trialNote}</div>}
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
