import { useState } from 'react'
import { contentRefKey, type ContentItem, type ContentResult } from '@chatsupi/core/entity-content'
import { evaluateVisuals, operatorLabels, visualKeys, visualLabels, visualOptions, visualReferences, type VisualLook, type VisualTrialData } from '@chatsupi/core/visuals'
import { LookSample } from './VisualLook'

function sample(item: ContentItem, text: string): ContentResult {
  switch (item.kind) {
    case 'text': return { kind: 'text', value: text }
    case 'list': return { kind: 'list', value: text.split(/[,，]/).map(s => s.trim()).filter(Boolean) }
    case 'boolean': return { kind: 'boolean', value: text === 'true' }
    case 'number': if (text.trim() && Number.isFinite(Number(text))) return { kind: 'number', value: Number(text) }
  }
  return { issue: '请提供模拟值' }
}
function describe(look: VisualLook, library: VisualTrialData['library']) {
  return visualKeys.flatMap(key => {
    if (look[key] === undefined) return []
    const value = key === 'background' || key === 'portrait' ? library.find(a => a.id === look[key]?.$image)?.name ?? '素材不可用'
      : key === 'palette' ? Object.values(look.palette ?? {}).join(' / ')
      : Object.entries(visualOptions[key]).find(([id]) => id === look[key])?.[1]
    return [`${visualLabels[key]}：${value}`]
  }).join(' · ')
}

export function VisualTrial({ design, fields, library, appearance, notices }: VisualTrialData) {
  const [values, set] = useState<Record<string, string>>({})
  const refs = new Set(visualReferences(design).map(contentRefKey))
  const inputs = new Map(fields.filter(item => refs.has(contentRefKey(item.ref))).map(item => [contentRefKey(item.ref), item]))
  const result = evaluateVisuals(design, library, ref => {
    const key = contentRefKey(ref), field = inputs.get(key)
    if (!field) return { issue: '找不到来源，请重新绑定' }
    return values[key] === undefined ? { issue: '尚未模拟' } : sample(field, values[key])
  })
  return <section className="visual-trial" aria-label="试演视觉联动">
    <strong>试演视觉联动</strong>
    {notices?.map((text, i) => <p key={i} className="warning-box">{text}</p>)}
    {notices && design.rules.map((rule, i) => {
      const conditions = rule.when.map(({ ref, op, value }) => `${inputs.get(contentRefKey(ref))?.label ?? ref.key} ${operatorLabels[op]} ${typeof value === 'boolean' ? value ? '是' : '否' : value}`)
      const scene = design.scenes.find(s => s.name === rule.scene)
      return <div key={i} className="visual-rule-summary">
        <strong>{i + 1}. {rule.name}{rule.enabled === false && '（已停用）'}</strong>
        <span>{conditions.join('，且 ') || '始终生效'}{scene && ` → ${scene.name}`}</span>
        <span className="hint">{describe({ ...scene?.set, ...rule.set }, library)}</span>
      </div>
    })}
    <p className="hint">仅模拟，不改会话、不请求模型。实际立绘位置和可见性取决于实体外观与窗口宽度。</p>
    <div className="flex flex-wrap gap-2">{design.rules.map((rule, i) => rule.enabled !== false && !!rule.when.length && <button key={i} type="button" className="text-button" onClick={() => {
      const next: Record<string, string> = {}
      for (const { ref, op, value } of rule.when) {
        const key = contentRefKey(ref), negative = op === 'ne' || op === 'notContains'
        next[key] = typeof value === 'number' ? String(value + (op === 'lt' ? -1 : op === 'gt' || negative ? 1 : 0))
          : typeof value === 'boolean' ? String(negative ? !value : value) : negative ? (value ? '' : '其他') : value
      }
      set(next)
    }}>试演「{rule.name}」</button>)}</div>
    <div className="look-fields">{Array.from(inputs, ([key, item]) => {
      const update = (value: string) => set({ ...values, [key]: value })
      return <label key={key}>{item.label}{item.kind === 'boolean' ? <select value={values[key] ?? ''} onChange={e => update(e.target.value)}>
        <option disabled value="">请选择</option><option value="true">是</option><option value="false">否</option>
      </select> : <input type={item.kind === 'number' ? 'number' : 'text'} placeholder={item.kind === 'list' ? '逗号分隔' : '模拟值'} value={values[key] ?? ''} onChange={e => update(e.target.value)} />}</label>
    })}</div>
    <LookSample look={result.look} appearance={appearance} />
    <p className="hint" aria-live="polite">{Object.entries(result.winners).map(([k, name]) => `${visualLabels[k as keyof typeof visualLabels]}：${name}`).join(' · ') || '当前未命中，使用默认外观'}</p>
    {[...result.issues, ...result.conflicts ?? []].map((issue, i) => <p key={i} className="hint">{issue}</p>)}
  </section>
}
