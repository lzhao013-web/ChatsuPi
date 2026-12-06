import { useCallback, useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import type { DisplayResource, ContentSnapshot } from '@chatsupi/core/entity-content'
import { ResourceValue } from './ResourceValue'
import { matchesStatus, statusActionSlots, statusNumberMax, type StatusAction, type StatusActionSource, type StatusField,
  type StatusNode, type StatusPanel, type StatusStyle, type StatusValue, type StatusValues } from '@chatsupi/core/status-panel'
import { StatusStyleFrame, type StatusChrome } from './StatusStyleFrame'
import './status-panel.css'

const tones: Record<string, string> = {
  accent: 'var(--status-accent)', canvas: 'var(--status-canvas)', ink: 'var(--status-ink)',
  muted: 'var(--status-muted)', line: 'var(--status-line)', transparent: 'transparent',
}
const tone = (value: string | undefined) => value === undefined ? undefined : tones[value] ?? value
const fonts = { ui: 'var(--font-sans)', dialogue: 'var(--reading-font-dialogue, var(--font-character))', mono: 'var(--reading-font-code, var(--font-mono))' }
const weights = { normal: 400, medium: 500, bold: 700 }
const shadows = { none: 'none', soft: '0 3px 12px #0003', inset: 'inset 0 1px 5px #0003' }
const textures = {
  grid: 'repeating-linear-gradient(90deg, var(--status-line) 0 1px, transparent 1px 24px), repeating-linear-gradient(0deg, var(--status-line) 0 1px, transparent 1px 24px)',
  lines: 'repeating-linear-gradient(0deg, var(--status-line) 0 1px, transparent 1px 5px)',
  none: '',
}

function elementStyle(spec: StatusStyle, node: StatusNode): CSSProperties {
  const gradient = spec.gradient && `linear-gradient(${spec.gradient.angle}deg, ${tone(spec.gradient.from)}, ${tone(spec.gradient.to)})`
  const backgroundImage = [spec.texture && textures[spec.texture], gradient].filter(Boolean).join(', ') || undefined
  return {
    color: tone(spec.color), backgroundColor: tone(spec.background), backgroundImage,
    borderStyle: spec.border, borderColor: tone(spec.borderColor), borderWidth: spec.border ? 1 : undefined,
    borderRadius: spec.radius, padding: spec.padding, gap: spec.gap, letterSpacing: spec.letterSpacing,
    fontSize: spec.fontSize, fontWeight: spec.weight && weights[spec.weight], fontFamily: spec.font && fonts[spec.font],
    textAlign: spec.align, boxShadow: spec.shadow && shadows[spec.shadow],
    '--status-fill': tone(spec.fill), '--status-span': node.span ?? 1,
    '--status-columns': 'children' in node && node.kind === 'grid' ? node.columns ?? 2 : undefined,
  } as CSSProperties
}

function StatusFold({ label, open, children }: { label: string; open: boolean; children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(open)
  useEffect(() => { setExpanded(open) }, [open])
  const id = useId()
  return <>
    <button type="button" className="status-fold" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{label}</button>
    <div className="status-fold-content" id={id} hidden={!expanded}>{children}</div>
  </>
}

export interface StatusPanelButtons {
  actions: StatusAction[]
  render: (actions: StatusAction[], placed: boolean) => ReactNode
}


export function StatusPanelContent({ design, values, name, historical = false, controls, sources, resources }: {
  resources?: readonly DisplayResource[]
  sources?: ContentSnapshot
  design: StatusPanel; values: StatusValues; name: string; historical?: boolean
  controls?: Partial<Record<StatusActionSource, StatusPanelButtons>> & { notice?: ReactNode; details?: ReactNode }
}) {
  const [chrome, setChrome] = useState<StatusChrome | null>(null)
  const receiveChrome = useCallback((colors: StatusChrome | null) => setChrome(current =>
    current?.background === colors?.background && current?.ink === colors?.ink && current?.border === colors?.border ? current : colors), [])
  const joined = !historical && !!controls && !!(design.actions?.length || controls.reply?.actions.length)
  const colors = joined && design.css && chrome
  const fieldMap = new Map(design.fields.map((field) => [field.id, field]))
  const slots = statusActionSlots(design.layout)
  const assigned = { fixed: new Set<string>(), reply: new Set<string>() }
  const hasRemainingSlot = new Set<StatusActionSource>()
  // 布局条件只决定可见性。已分配的按钮不会在节点隐藏时跳到默认位置。
  for (const { source, ids } of slots) {
    if (ids) ids.forEach(id => assigned[source].add(id))
    else hasRemainingSlot.add(source)
  }
  const renderButtons = (source: StatusActionSource, placed: boolean, ids?: string[]) => {
    const group = controls?.[source]
    if (!group || historical || (!placed && hasRemainingSlot.has(source))) return null
    const actions = ids ? ids.flatMap(id => group.actions.filter(action => action.id === id))
      : group.actions.filter(action => !assigned[source].has(action.id))
    return actions.length ? group.render(actions, placed) : null
  }
  const fixed = renderButtons('fixed', false), reply = renderButtons('reply', false)
  const render = (node: StatusNode, key: number) => {
    if (node.when && !matchesStatus(values, node.when)) return null
    const styles = Object.assign({}, node.style, ...node.variants?.filter(({ when }) => matchesStatus(values, when)).map(({ style }) => style) ?? [])
    const props = {
      style: elementStyle(styles, node), 'data-kind': node.kind, 'data-layout-root': node === design.layout ? '' : undefined,
      className: `status-layout-${node.kind}${design.css && node.className ? ` ${node.className}` : ''}`,
    }
    if ('children' in node) {
      const children = node.children.map(render)
      if (node.kind === 'group') return <div key={key} {...props} role={node.label ? 'group' : undefined} aria-label={node.label}>{children}</div>
      if (node.kind === 'details') {
        const open = node.openWhen ? matchesStatus(values, node.openWhen) : node.open ?? false
        return <div key={key} {...props}><StatusFold label={node.label!} open={open}>{children}</StatusFold></div>
      }
      return <div key={key} {...props} data-narrow={node.narrow ?? 'stack'}>{children}</div>
    }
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
            <div className="status-meter-fill" style={{ width: `${percent}%` }} />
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
    if (node.kind === 'actions') {
      const buttons = renderButtons(node.source, true, node.ids)
      return buttons && <div key={key} {...props} data-kind={node.source === 'fixed' ? 'actions' : 'reply-actions'} data-action-slot={node.source}>{buttons}</div>
    }
    if (node.kind === 'text') return <div key={key} {...props}>{node.text}</div>
    if (node.kind === 'divider') return <div key={key} {...props} data-mark={node.mark ?? 'line'} aria-hidden="true" />
    return null
  }
  const content = <section className="status-panel-content" aria-label={name} data-testid="status-panel" data-joined={joined || undefined}>{render(design.layout, 0)}</section>
  const surface = controls ? <div className="status-current-content" data-kind="status-panel" data-interactive={joined || undefined}
    style={colors ? { '--status-chrome-bg': colors.background, '--status-chrome-ink': colors.ink, '--status-chrome-line': colors.border } as CSSProperties : undefined}>
    {fixed && <div className="status-operation-strip" data-kind="actions">{fixed}</div>}
    {reply && <div className="status-reply-actions" data-kind="reply-actions">{reply}</div>}
    {controls.notice}
    {content}
    {controls.details && <div className="status-current-controls" data-kind="controls">{controls.details}</div>}
  </div> : content
  return design.css ? <StatusStyleFrame title={name} css={design.css} sources={sources} resources={resources} onChrome={joined ? receiveChrome : undefined}>{surface}</StatusStyleFrame> : surface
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