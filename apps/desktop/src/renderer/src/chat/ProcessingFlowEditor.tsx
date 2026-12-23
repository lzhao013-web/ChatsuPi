import { useState } from 'react'
import { ChevronDown, ChevronRight, Circle, MessageSquare, Plus } from 'lucide-react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import type { ModuleField } from '@chatsupi/core/preset-contracts'
import { copyFlow } from '@chatsupi/core/presets'
import { destinations, flowNodes, processingFlowSchema, type FieldRef, type ProcessingFlow, type ProcessingNode, type ProcessingStage, type ProcessingStep } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { OrderActions } from '../components/ui/settings'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ProcessorEditor, triggers, type ProcessorPeer } from './ProcessorEditor'
import { FlowTrialPanel } from './FlowTrialPanel'
import './processing.css'

type FlowField = Extract<ModuleField, { kind: 'processor' }>
type Trigger = ProcessingStep['triggers'][number]

export function ProcessingFlowEditor({ flow, field, peers, currentId, global, contentDraft, change }: {
  flow: ProcessingFlow; field: FlowField; peers: ProcessorPeer[]; currentId?: string; global: GlobalConfiguration
  contentDraft?: ContentDraft; change: (flow: ProcessingFlow) => void
}) {
  const [editing, edit] = useState<string | null>(null)
  const [adding, add] = useState<ProcessingStage | null>(null)
  const [trigger, preview] = useState<Trigger>('send')
  const { ask, confirmDialog } = useConfirm()
  const nodes = flowNodes(flow), enabled = nodes.filter(n => n.enabled && n.step.triggers.includes(trigger))
  const provider = (ref: FieldRef) => nodes.find(n => n.id === ref.source.$instance)
  const label = (ref: FieldRef) => `${ref.previous ? '上次 · ' : ''}${provider(ref)?.name ?? '来源已移除'} / ${ref.key}`
  const linked = (id: string, key?: string) => nodes.flatMap(n => {
    const matches = (f: FieldRef) => f.source.$instance === id && (!key || f.key === key)
    return [n.step.condition && matches(n.step.condition) && `${n.name}的运行条件`, n.step.fields.some(matches) && n.name].filter((s): s is string => !!s)
  })
  const warnings = (node: ProcessingNode) => {
    const { step } = node
    const issues = [...step.fields, ...(step.condition ? [step.condition] : [])].flatMap(ref => {
      const source = provider(ref), result = source?.step.outputs.find(o => o.key === ref.key)
      if (!source || !result || (ref.previous && !result.retain) || (ref === step.condition && result.type !== 'boolean')) return [`${label(ref)} 不可用，请重新选择`]
      if (!ref.previous && nodes.findIndex(n => n.id === source.id) >= nodes.findIndex(n => n.id === node.id)) return [`请将「${source.name}」移到这一步前面`]
      if (!ref.previous && !source.enabled) return [`来源「${source.name}」已停用`]
      return []
    })
    if (step.model && !global.models.some(m => m.id === step.model)) issues.push('处理模型已移除')
    if (step.modules.some(m => !peers.some(p => p.id === m.$instance && p.material))) issues.push('引用的模块资料已移除')
    return [...new Set(issues)].join('、')
  }
  const replace = (stage: ProcessingStage, items: ProcessingNode[]) => change({ ...flow, [stage]: items })
  const remove = async (stage: ProcessingStage, node: ProcessingNode) => {
    const impactItems = linked(node.id)
    if (await ask({ title: `移除「${node.name}」？`, description: '保存后，使用这份流程的会话将不再运行此步。历史记录不变。',
      impactItems, impactListLabel: '以下引用需要重新选择', confirmLabel: '移除步骤' })) {
      replace(stage, flow[stage].filter(n => n.id !== node.id)); edit(null)
    }
  }
  const allPeers = [...peers, ...nodes.map(n => ({ id: n.id, name: n.name, stage: n.stage, enabled: n.enabled, material: false, outputs: n.step.outputs }))]
  const count = enabled.filter(n => n.step.condition).length
  const invalid = processingFlowSchema.safeParse(flow).error
  const flowEnabled = peers.find(p => p.id === currentId)?.enabled ?? true
  const rows = (stage: ProcessingStage) => flow[stage].map((node, index) => {
    const { step, name, id } = node, open = editing === id
    const update = (patch: Partial<ProcessingNode>) => replace(stage, flow[stage].map(n => n.id === id ? { ...n, ...patch } : n))
    const move = (offset: number) => {
      const items = [...flow[stage]]
      items.splice(index, 1); items.splice(index + offset, 0, node); replace(stage, items)
    }
    const model = global.models.find(m => m.id === step.model)
    const condition = !node.enabled ? '已停用' : !step.triggers.includes(trigger) ? `${triggers[trigger]}时跳过` : step.condition ? `仅当「${label(step.condition)}」为是` : ''
    const inputs = [step.user && '用户原话', step.history > 0 && `最近 ${step.history} 条`, step.raw && '模型原答', step.draft && '当前稿', ...step.fields.map(label),
      ...step.modules.map(m => peers.find(p => p.id === m.$instance)?.name), ...(step.contentInputs ?? []).map(r => r.key), step.privateText && '专用资料'].filter(Boolean)
    const issue = warnings(node)
    return <li className="processor-row flow-step" key={id} data-state={issue ? 'failed' : node.enabled ? 'ready' : 'pending'}>
      <div className="flow-heading">
        <button type="button" className="flow-open" aria-label={`编辑步骤：${name}`} aria-expanded={open} onClick={() => edit(open ? null : id)}>
          <Circle size={13} className="processor-node" /><strong>{name || '未命名步骤'}</strong>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <div className="settings-inline-actions">
          {flow[stage].length > 1 && <OrderActions name={name} index={index} count={flow[stage].length} move={move} keepFocus />}
          <input type="checkbox" className="settings-switch" role="switch" aria-label={`启用步骤：${name}`} checked={node.enabled} onChange={e => update({ enabled: e.target.checked })} />
        </div>
      </div>
      <div className="processor-row-body">
        {condition && <p className="flow-condition">{condition}</p>}
        {issue && <p role="alert" className="error-box">{issue}</p>}
        {open ? <>
          <label>步骤名称<input value={name} maxLength={120} onChange={e => update({ name: e.target.value })} /></label>
          <ProcessorEditor {...{ step, stage, global, contentDraft }} peers={allPeers} currentId={id} change={step => update({ step })} />
          <div className="settings-inline-actions"><Button type="button" size="sm" variant="secondary" onClick={() => edit(null)}>收起步骤</Button>
            <Button type="button" size="sm" variant="danger-quiet" onClick={() => void remove(stage, node)}>移除步骤</Button></div>
        </> : <>
          <p className="processor-metrics">{inputs.join('、') || '仅处理指令'} → {model ? `${model.name} · ${global.connections.find(c => c.id === model.connectionId)?.name}` : step.model ? '模型不可用' : '会话模型'}</p>
          {step.outputs.map((o, i) => {
            const targets = [...(o.to === 'field' ? [] : [destinations[o.to]]), ...linked(id, o.key), ...(o.publish ? ['公开给其他模块'] : []), ...(o.retain ? ['供以后回合引用'] : [])]
            return <p className="processor-metrics" key={i}>{o.key} → {targets.join('、') || '仅本步记录'}</p>
          })}
        </>}
      </div>
    </li>
  })
  const insert = (stage: ProcessingStage) => {
    const title = stage === 'before' ? '在应答前添加步骤' : '在应答后添加步骤'
    return <li className="processor-row flow-insert">
      <Button type="button" variant="quiet" size="sm" aria-expanded={adding === stage} onClick={() => add(adding === stage ? null : stage)}><Plus size={14} />{title}</Button>
      {adding === stage && <div className="settings-inline-actions">{field.templates[stage].map(t => <Button type="button" size="sm" variant="secondary" key={t.name} onClick={() => {
        let name = t.name
        for (let i = 2; nodes.some(n => n.name === name); i++) name = `${t.name} #${i}`
        const node = { name, step: structuredClone(t.step), id: crypto.randomUUID(), enabled: true }
        replace(stage, [...flow[stage], node]); add(null); edit(node.id)
      }}>{t.name}</Button>)}</div>}
    </li>
  }
  return <div className="processing-flow">
    {!nodes.length && <div className="flow-templates"><p>从模板开始，或在主模型应答前后添加步骤。</p>
      <div className="settings-inline-actions">{field.flows.map(t => <Button key={t.name} type="button" variant="secondary" size="sm" onClick={() => { change(copyFlow(t.flow)); add(null) }}>{t.name}</Button>)}</div></div>}
    <div className="flow-preview"><label>预览操作<select value={trigger} onChange={e => preview(e.target.value as Trigger)}>{Object.entries(triggers).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <span className="hint">{!flowEnabled ? '流程默认停用，以下为启用后的配置' : `最多额外请求 ${enabled.length} 次${count ? `，其中 ${count} 步按条件执行` : ''}`} · 预览不调用模型</span></div>
    <div className="processor-trace"><ol aria-label="处理流程">
      <li className="processor-row flow-anchor"><Circle size={13} /><strong>{trigger === 'send' ? '用户输入' : triggers[trigger]}</strong></li>
      {rows('before')}{insert('before')}
      <li className="processor-row flow-anchor flow-main"><MessageSquare size={16} /><strong>主模型应答</strong><span className="hint">按会话设置生成回复</span></li>
      {rows('after')}{insert('after')}
      <li className="processor-row flow-anchor"><Circle size={13} /><strong>最终回复</strong><span className="hint">{enabled.some(n => n.step.outputs.some(o => o.to === 'draft')) ? '采用最后一次定稿，未改稿时保留原答' : '保留模型原答'}{enabled.some(n => n.step.outputs.some(o => o.to === 'display')) && ' · 另附说明'}</span></li>
    </ol></div>
    {invalid && <p className="error-box">{invalid.issues.map(i => i.message).join('、')}</p>}
    <FlowTrialPanel {...{ flow, global }} invalid={!!invalid || nodes.some(n => n.enabled && warnings(n))} />
    {confirmDialog}
  </div>
}
