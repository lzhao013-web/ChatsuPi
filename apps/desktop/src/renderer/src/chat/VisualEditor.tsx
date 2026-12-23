import { isMemberStatusField } from '@chatsupi/core/status-panel'
import { contentKindLabels, contentRefKey, type ContentDraft, type ContentItem } from '@chatsupi/core/entity-content'
import { acceptsCondition, operatorLabels, visualDesignSchema, visualDesignShape, type VisualCondition, type VisualDesign } from '@chatsupi/core/visuals'
import { useEntityContentPreview } from './EntityContentPicker'
import { LookFields } from './VisualLook'
import { VisualTrial } from './VisualTrial'

type Rule = VisualDesign['rules'][number]
function testFor(item: ContentItem): VisualCondition {
  return { ref: item.ref, op: item.kind === 'list' ? 'contains' : 'eq', value: item.kind === 'number' ? 0 : item.kind === 'boolean' ? true : '' }
}
function Condition({ test, fields, change, remove }: { test: VisualCondition; fields: ContentItem[]; change: (test: VisualCondition) => void; remove: () => void }) {
  const key = contentRefKey(test.ref), field = fields.find(f => contentRefKey(f.ref) === key)
  const valid = field && acceptsCondition(field.kind, test)
  return <div className="visual-condition">
    <select aria-label="条件来源" value={valid ? key : ''} onChange={e => change(testFor(fields.find(f => contentRefKey(f.ref) === e.target.value)!))}>
      {!valid && <option disabled value="">{test.ref.key} · 请重新选择</option>}
      {fields.map(item => <option key={contentRefKey(item.ref)} value={contentRefKey(item.ref)}>{item.label} · {contentKindLabels[item.kind]}</option>)}
    </select>
    <select aria-label="比较方式" disabled={!valid} value={test.op} onChange={e => change({ ...test, op: e.target.value as VisualCondition['op'] })}>
      {(Object.keys(operatorLabels) as VisualCondition['op'][]).filter(op => op === test.op || field && acceptsCondition(field.kind, { ...test, op })).map(op => <option key={op} value={op}>{operatorLabels[op]}</option>)}
    </select>
    {typeof test.value === 'boolean' ? <select aria-label="条件值" value={String(test.value)} onChange={e => change({ ...test, value: e.target.value === 'true' })}>
      <option value="true">是</option><option value="false">否</option>
    </select> : <input aria-label="条件值" type={typeof test.value === 'number' ? 'number' : 'text'} value={test.value} onChange={e => change({ ...test, value: typeof test.value === 'number' ? Number(e.target.value) : e.target.value })} />}
    <button type="button" className="text-button" onClick={remove}>移除条件</button>
  </div>
}

export function VisualEditor({ sceneMemberFields, draft, value, change, reset }: { sceneMemberFields?: string[]; draft: ContentDraft; value: unknown; change: (v: VisualDesign) => void; reset: () => void }) {
  const { preview, error } = useEntityContentPreview(draft)
  const shape = visualDesignShape.safeParse(value)
  if (!shape.success && shape.error.issues.some(i => i.code !== 'too_small')) return <div className="error-box">无法读取联动方案。<button type="button" className="text-button" onClick={reset}>恢复默认配置</button></div>
  const design = value as VisualDesign, { scenes, rules } = design, library = draft.imageLibrary ?? []
  const fields = preview?.items.filter(item => item.kind !== 'image' && item.kind !== 'audio' && !isMemberStatusField(draft, item.ref, sceneMemberFields)) ?? []
  const checked = visualDesignSchema.safeParse(value)
  const update = (index: number, patch: Partial<Rule>) => change({ scenes, rules: rules.map((r, i) => i === index ? { ...r, ...patch } : r) })
  const move = (from: number, to: number) => {
    const next = [...rules]; next.splice(to, 0, ...next.splice(from, 1)); change({ scenes, rules: next })
  }
  return <div className="visual-editor">
    {sceneMemberFields ? <p className="hint">公共画面使用场景默认配置和公共状态，不随点名切换。立绘和动作由成员的视觉联动控制。</p> : <>
      <p className="hint">单聊中按从上到下的顺序，立绘、背景等各取首个命中值。可直接设规则，也可先做可复用的方案。图片来自「外观 → 图片素材」。</p>
      <p className="hint">需要从回复判断表情？在「处理流程」的主模型应答后添加「提取表情」，选择模型并公开表情。也可让向导按一句描述配置。</p>
    </>}
    {error && <p className="error-box">{error}</p>}
    <div className="flex justify-between"><strong>视觉方案 · {scenes.length}</strong><button type="button" className="text-button" onClick={() => {
      let i = scenes.length + 1
      while (scenes.some(s => s.name === `方案 ${i}`)) i++
      change({ rules, scenes: [...scenes, { name: `方案 ${i}`, set: {} }] })
    }}>添加方案</button></div>
    {scenes.map((scene, i) => <section className="visual-block" key={i}>
      <div className="flex items-end gap-3"><label className="min-w-0 flex-1">方案名称<input value={scene.name} maxLength={80} onChange={e => {
        const name = e.target.value
        change({ scenes: scenes.map(s => s === scene ? { ...s, name } : s), rules: rules.map(rule => rule.scene === scene.name ? { ...rule, scene: name } : rule) })
      }} /></label><button type="button" className="text-button" disabled={rules.some(r => r.scene === scene.name)} onClick={() => change({ rules, scenes: scenes.filter(s => s !== scene) })}>删除方案</button></div>
      <LookFields environment={!!sceneMemberFields} library={library} value={scene.set} change={set => change({ rules, scenes: scenes.map(s => s === scene ? { ...s, set } : s) })} />
    </section>)}
    <div className="flex justify-between"><strong>联动规则 · {rules.length}</strong><button type="button" className="text-button" onClick={() => change({ scenes, rules: [...rules, { name: `规则 ${rules.length + 1}`, when: [], set: {} }] })}>添加规则</button></div>
    {rules.map((rule, i) => <section className="visual-block" key={i}>
      <div className="flex flex-wrap items-center gap-3"><label className="check-label"><input type="checkbox" checked={rule.enabled !== false} onChange={e => update(i, { enabled: e.target.checked })} />启用</label>
        <input className="min-w-0 flex-1" aria-label="规则名称" maxLength={80} value={rule.name} onChange={e => update(i, { name: e.target.value })} />
        <button type="button" className="text-button" disabled={!i} onClick={() => move(i, i - 1)}>上移</button>
        <button type="button" className="text-button" disabled={i === rules.length - 1} onClick={() => move(i, i + 1)}>下移</button>
        <button type="button" className="text-button" onClick={() => change({ scenes, rules: rules.filter(r => r !== rule) })}>删除规则</button>
      </div>
      <div className="flex justify-between"><span className="hint">{rule.when.length ? '同时满足以下条件' : '始终生效，适合放在末尾作默认值'}</span>
        <button type="button" className="text-button" disabled={!fields.length} onClick={() => update(i, { when: [...rule.when, testFor(fields[0])] })}>添加条件</button></div>
      {rule.when.map((test, j) => <Condition key={j} test={test} fields={fields} remove={() => update(i, { when: rule.when.filter(t => t !== test) })} change={next => update(i, { when: rule.when.map(t => t === test ? next : t) })} />)}
      {!!scenes.length && <label>套用方案<select value={rule.scene ?? ''} onChange={e => update(i, { scene: e.target.value || undefined })}>
        <option value="">不套用</option>{scenes.map((s, j) => <option key={j} value={s.name}>{s.name}</option>)}
      </select></label>}
      {rule.scene && <p className="hint">下方指定的项目会覆盖方案中的同一项。</p>}
      <LookFields environment={!!sceneMemberFields} value={rule.set} library={library} change={set => update(i, { set })} />
    </section>)}
    {!checked.success && <p className="warning-box">{checked.error.issues[0].code === 'too_small' ? '请填写名称' : checked.error.issues[0].message}</p>}
    {!!rules.length && <VisualTrial {...{ design, fields, library, appearance: draft.appearance }} />}
  </div>
}
