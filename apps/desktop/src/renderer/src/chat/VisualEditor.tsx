import { useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { isMemberStatusField } from '@chatsupi/core/status-panel'
import { contentKindLabels, contentRefKey, type ContentDraft, type ContentItem } from '@chatsupi/core/entity-content'
import { acceptsCondition, operatorLabels, visualDesignSchema, visualDesignShape, type VisualCondition, type VisualDesign } from '@chatsupi/core/visuals'
import { useEntityContentPreview } from './EntityContentPicker'
import { LookFields } from './VisualLook'
import { IconButton } from '../components/ui/button'
import { copyRuleName, RuleList } from './RuleList'
import { trialValues, VisualSimulation } from './VisualTrial'
import { visualSummary } from './visual-summary'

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

function SceneName({ scene, scenes, rename }: { scene: VisualDesign['scenes'][number]; scenes: VisualDesign['scenes']; rename: (name: string) => void }) {
  const [pending, setPending] = useState<string | null>(null)
  // 名称也是引用键。输入过程中暂时清空或重名时，不把其他方案的引用合并过来。
  return <label>方案名称<input aria-label="方案名称" value={pending ?? scene.name} maxLength={80} aria-invalid={pending !== null} onBlur={() => setPending(null)} onChange={e => {
    const name = e.target.value
    if (!name.trim() || scenes.some(s => s !== scene && s.name.trim() === name.trim())) { setPending(name); return }
    setPending(null); rename(name)
  }} />
    {pending !== null && <span role="alert" className="rule-issue">{pending.trim() ? '方案不能重名' : '请填写方案名称'}，离开时保留「{scene.name}」。</span>}
  </label>
}

export function VisualEditor({ sceneMemberFields, draft, value, change, reset }: { sceneMemberFields?: string[]; draft: ContentDraft; value: unknown; change: (v: VisualDesign) => void; reset: () => void }) {
  const { preview, error } = useEntityContentPreview(draft)
  const trial = useRef<HTMLDetailsElement>(null)
  const [values, set] = useState<Record<string, string>>({})
  const [showTrial, show] = useState(false)
  const shape = visualDesignShape.safeParse(value)
  if (!shape.success && shape.error.issues.some(i => i.code !== 'too_small')) return <div className="error-box">无法读取联动方案。<button type="button" className="text-button" onClick={reset}>恢复默认配置</button></div>
  const design = value as VisualDesign, { scenes, rules } = design, library = draft.imageLibrary ?? []
  const fields = preview?.items.filter(item => item.kind !== 'image' && item.kind !== 'audio' && !isMemberStatusField(draft, item.ref, sceneMemberFields)) ?? []
  const checked = visualDesignSchema.safeParse(value)
  const describe = visualSummary(design, preview ? fields : undefined, library)
  const simulate = (rule: Rule) => {
    set(trialValues(rule)); show(true)
    const panel = trial.current!
    panel.open = true
    panel.querySelector('summary')!.focus({ preventScroll: true })
    panel.scrollIntoView({ block: 'start' })
  }
  return <div className="visual-editor">
    {sceneMemberFields ? <p className="hint">公共画面使用场景默认配置和公共状态，不随点名切换。立绘和动作由成员的视觉联动控制。</p> : <>
      <p className="hint">单聊中按从上到下的顺序，立绘、背景等各取首个命中值。可直接设规则，也可先做可复用的方案。图片来自「外观 → 图片素材」。</p>
      <p className="hint">需要从回复判断表情？在「处理流程」的主模型应答后添加「提取表情」，选择模型并公开表情。也可让向导按一句描述配置。</p>
    </>}
    {error && <p className="error-box">{error}</p>}
    {!!rules.length && <details className="settings-disclosure settings-fold visual-preview" ref={trial} onToggle={e => show(e.currentTarget.open)}>
      <summary>试演视觉联动</summary>
      {showTrial && <VisualSimulation {...{ design, fields, library, appearance: draft.appearance, values, set }} />}
    </details>}
    {!checked.success && <p className="warning-box">{checked.error.issues[0].code === 'too_small' ? '请填写名称' : checked.error.issues[0].message}</p>}
    <RuleList schemes label="视觉方案" items={scenes} change={scenes => change({ scenes, rules })} describe={describe.scene} placeholder="搜索方案或画面…"
      create={source => {
        if (source) return { name: copyRuleName(scenes, source.name, 80), set: structuredClone(source.set) }
        let i = scenes.length + 1
        while (scenes.some(s => s.name.trim() === `方案 ${i}`)) i++
        return { name: `方案 ${i}`, set: {} }
      }}
      editor={scene => <>
        <SceneName scene={scene} scenes={scenes} rename={name => change({
          scenes: scenes.map(s => s === scene ? { ...s, name } : s),
          rules: rules.map(r => r.scene === scene.name ? { ...r, scene: name } : r),
        })} />
        <LookFields environment={!!sceneMemberFields} library={library} value={scene.set} change={set => change({ rules, scenes: scenes.map(s => s === scene ? { ...s, set } : s) })} />
      </>} />
    <RuleList label="联动规则" items={rules} change={rules => change({ scenes, rules })} describe={describe.rule} placeholder="搜索规则、条件、方案或画面…"
      create={source => source ? { ...structuredClone(source), name: copyRuleName(rules, source.name, 80), enabled: false } : { name: `规则 ${rules.length + 1}`, when: [], set: {} }}
      action={rule => rule.enabled !== false && <IconButton title={`试演「${rule.name}」`} aria-label={`试演「${rule.name}」`} onClick={() => simulate(rule)}><Play size={14} /></IconButton>}
      editor={(rule, index) => {
        const update = (patch: Partial<Rule>) => change({ scenes, rules: rules.map((r, i) => i === index ? { ...r, ...patch } : r) })
        return <>
          <label>规则名称<input maxLength={80} value={rule.name} onChange={e => update({ name: e.target.value })} /></label>
          <div className="flex flex-wrap justify-between gap-2"><span className="hint">{rule.when.length ? '同时满足以下条件' : '始终生效，适合放在末尾作默认值'}</span>
            <button type="button" className="text-button" disabled={!fields.length} onClick={() => update({ when: [...rule.when, testFor(fields[0])] })}>添加条件</button></div>
          {rule.when.map((test, j) => <Condition key={j} test={test} fields={fields} remove={() => update({ when: rule.when.filter(t => t !== test) })} change={next => update({ when: rule.when.map(t => t === test ? next : t) })} />)}
          {!!scenes.length && <label>套用方案<select value={rule.scene ?? ''} onChange={e => update({ scene: e.target.value || undefined })}>
            <option value="">不套用</option>{scenes.map((s, j) => <option key={j} value={s.name}>{s.name}</option>)}
          </select></label>}
          {rule.scene && <p className="hint">下方指定的项目会覆盖方案中的同一项。</p>}
          <LookFields environment={!!sceneMemberFields} value={rule.set} library={library} change={set => update({ set })} />
        </>
      }} />
  </div>
}
