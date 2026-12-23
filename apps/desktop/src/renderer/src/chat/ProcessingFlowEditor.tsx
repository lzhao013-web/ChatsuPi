import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Circle, Diamond, MessageSquare, Plus } from 'lucide-react'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import type { ContentDraft } from '@chatsupi/core/entity-content'
import type { ModuleField } from '@chatsupi/core/preset-contracts'
import { copyFlow } from '@chatsupi/core/presets'
import { destinations, type ProcessingFlow, type ProcessingNode, type ProcessingStage } from '@chatsupi/core/processing'
import { Button } from '../components/ui/button'
import { OrderActions } from '../components/ui/settings'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ProcessorEditor } from './ProcessorEditor'
import { FlowTrialPanel, TrialFinal, TrialMain, TrialStep, type TrialRun } from './FlowTrialPanel'
import { budgetWarning, inspectFlow, previewFlow, refId, refLabel, selectedInputs, triggers, type FlowIssue, type ProcessorPeer, type Trigger } from './processing-preview'
import './processing.css'

type FlowField = Extract<ModuleField, { kind: 'processor' }>

function brief(items: string[], count: number) {
  return items.length > count ? `${items.slice(0, count).join('、')}等 ${items.length} 项` : items.join('、')
}

function StepSummary({ node, peers, global, outcome, linked }: {
  node: ProcessingNode; peers: ProcessorPeer[]; global: GlobalConfiguration; outcome: string; linked: (id: string, key?: string) => string[]
}) {
  const { step, id } = node
  const purpose = step.instruction.trim().split(/(?<=[。！？])|\n/)[0]
  const inputs = selectedInputs(step, peers).map(m => m.label)
  const model = global.models.find(m => m.id === step.model)
  return <>
    <p className="flow-purpose">{purpose || '尚未填写处理要求'}</p>
    <dl className="flow-summary">
      <dt>参考</dt><dd>{brief(inputs, 3) || '仅处理指令'}</dd>
      <dt>结果</dt><dd>{outcome}</dd>
    </dl>
    <details className="flow-data"><summary>详细数据流</summary>
      <p>参考内容：{inputs.join('、') || '仅处理指令'}</p>
      <p>处理模型：{model ? `${model.name} · ${global.connections.find(c => c.id === model.connectionId)?.name}` : step.model ? '模型不可用' : '跟随会话'}</p>
      <p>适用操作：{step.triggers.map(t => triggers[t]).join('、') || '未选择'}</p>
      {step.outputs.map((o, i) => {
        const targets = [...(o.to === 'field' ? [] : [destinations[o.to]]), ...linked(id, o.key), ...(o.publish ? ['公开给其他模块'] : []), ...(o.retain ? ['供以后回合引用'] : [])]
        return <p key={i}>{o.key} → {targets.join('、') || '仅本步记录'}</p>
      })}
    </details>
  </>
}

export function ProcessingFlowEditor({ flow, field, peers, currentId, global, contentDraft, change }: {
  flow: ProcessingFlow; field: FlowField; peers: ProcessorPeer[]; currentId?: string; global: GlobalConfiguration
  contentDraft?: ContentDraft; change: (flow: ProcessingFlow) => void
}) {
  const [editing, edit] = useState<string | null>(null)
  const [adding, add] = useState<ProcessingStage | null>(null)
  const [trigger, preview] = useState<Trigger>('send')
  const [answers, simulate] = useState<Record<string, boolean>>({})
  const [trial, show] = useState<TrialRun>()
  const timeline = useRef<HTMLOListElement>(null)
  const { ask, confirmDialog } = useConfirm()
  const { issues, linked, outcome, nodes, peers: allPeers } = inspectFlow(flow, peers, global.models)
  const { active, skipped } = previewFlow(flow, trigger, answers)
  const budget = budgetWarning(active, global.runBudget?.requests)
  const checks = budget ? [...issues, budget] : issues
  const invalid = issues.some(i => i.blocking)
  const replace = (stage: ProcessingStage, items: ProcessingNode[]) => change({ ...flow, [stage]: items })
  const remove = async (stage: ProcessingStage, node: ProcessingNode) => {
    const impactItems = linked(node.id)
    if (await ask({ title: `移除「${node.name}」？`, description: '保存后，使用这份流程的会话将不再运行此步。历史记录不变。',
      impactItems, impactListLabel: '以下引用需要重新选择', confirmLabel: '移除步骤' })) {
      replace(stage, flow[stage].filter(n => n.id !== node.id)); edit(null)
    }
  }
  const jump = ({ id, section }: FlowIssue) => {
    if (!id) return
    edit(id)
    requestAnimationFrame(() => {
      const row = timeline.current?.querySelector(`[data-step="${id}"]`)
      const target = row?.querySelector<HTMLElement>(section ? `[data-section="${section}"]` : '.flow-open')
      if (!target) return
      if (target.parentElement instanceof HTMLDetailsElement) target.parentElement.open = true
      target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'center' })
    })
  }
  const flowEnabled = peers.find(p => p.id === currentId)?.enabled ?? true
  const rows = (stage: ProcessingStage) => (trial?.flow ?? flow)[stage].map((node, index) => {
    const { step, name, id } = node, open = editing === id
    if (trial) return <TrialStep key={id} {...{ node, trial }} />
    const update = (patch: Partial<ProcessingNode>) => replace(stage, flow[stage].map(n => n.id === id ? { ...n, ...patch } : n))
    const move = (offset: number) => {
      const items = [...flow[stage]]
      items.splice(index, 1); items.splice(index + offset, 0, node); replace(stage, items)
    }
    const reason = skipped.get(id), condition = step.condition
    const label = condition && refLabel(condition, allPeers)
    const key = condition && refId(condition)
    const blocked = issues.some(i => i.blocking && i.id === id)
    const canSimulate = !blocked && node.enabled && step.triggers.includes(trigger) && condition && (condition.previous || !skipped.has(condition.source.$instance))
    return <li className="processor-row flow-step" key={id} data-step={id} data-state={blocked ? 'failed' : reason ? 'pending' : 'ready'}>
      {key && <div className="flow-condition">
        <span><Diamond size={13} aria-hidden="true" />{canSimulate && '模拟 · '}{label}？</span>
        {canSimulate ? <div className="ui-segments" role="group" aria-label={`模拟条件：${label}`}>
          {[true, false].map(value => <button type="button" key={String(value)} aria-pressed={answers[key] === value} onClick={() => simulate({ ...answers, [key]: value })}>{value ? '是 → 执行' : '否 → 跳过'}</button>)}
        </div> : <span>是 → 执行 · 否 → 跳过</span>}
      </div>}
      <div className={condition ? 'flow-branch' : undefined}>
        <div className="flow-heading">
          <button type="button" className="flow-open" aria-label={`编辑步骤：${name}`} aria-expanded={open} onClick={() => edit(open ? null : id)}>
            <Circle size={13} className="processor-node" /><strong>{name || '未命名步骤'}</strong>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <div className="settings-inline-actions">
            {flow[stage].length > 1 && <OrderActions name={name} index={index} count={flow[stage].length} move={move} keepFocus />}
            <input type="checkbox" className="settings-switch" role="switch" data-section="enable" aria-label={`启用步骤：${name}`} checked={node.enabled} onChange={e => update({ enabled: e.target.checked })} />
          </div>
        </div>
        <div className="processor-row-body">
          {reason && <p className="processor-metrics">{reason}</p>}
          {open ? <>
            <label>步骤名称<input data-section="name" value={name} maxLength={120} onChange={e => update({ name: e.target.value })} /></label>
            <ProcessorEditor {...{ step, stage, global, contentDraft }} peers={allPeers} currentId={id} change={step => update({ step })} />
            <div className="settings-inline-actions"><Button type="button" size="sm" variant="secondary" onClick={() => edit(null)}>收起步骤</Button>
              <Button type="button" size="sm" variant="danger-quiet" onClick={() => void remove(stage, node)}>移除步骤</Button></div>
          </> : <StepSummary node={node} peers={allPeers} global={global} outcome={outcome(node)} linked={linked} />}
        </div>
      </div>
    </li>
  })
  const insert = (stage: ProcessingStage) => {
    const title = stage === 'before' ? '在应答前添加步骤' : '在应答后添加步骤'
    return !trial && <li className="processor-row flow-insert">
      <Button type="button" variant="quiet" size="sm" aria-expanded={adding === stage} onClick={() => add(adding === stage ? null : stage)}><Plus size={14} />{title}</Button>
      {adding === stage && <div className="settings-inline-actions">{field.templates[stage].map(t => <Button type="button" size="sm" variant="secondary" key={t.name} onClick={() => {
        let name = t.name
        for (let i = 2; nodes.some(n => n.name === name); i++) name = `${t.name} #${i}`
        const node = { name, step: structuredClone(t.step), id: crypto.randomUUID(), enabled: true }
        replace(stage, [...flow[stage], node]); add(null); edit(node.id)
      }}>{t.name}</Button>)}</div>}
    </li>
  }
  const count = active.filter(n => n.step.condition && answers[refId(n.step.condition)] === undefined).length
  return <div className="processing-flow">
    {!trial && !nodes.length && <div className="flow-templates"><p>从模板开始，或在主模型应答前后添加步骤。</p>
      <div className="settings-inline-actions">{field.flows.map(t => <Button key={t.name} type="button" variant="secondary" size="sm" onClick={() => { change(copyFlow(t.flow)); add(null) }}>{t.name}</Button>)}</div></div>}
    {!trial && <>
      <div className="flow-preview"><label>预览操作<select value={trigger} onChange={e => { preview(e.target.value as Trigger); simulate({}) }}>{Object.entries(triggers).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <span className="hint">{!flowEnabled && '流程默认停用，启用后'}最多额外请求 {active.length} 次{count ? `，其中 ${count} 步按条件执行` : ''} · 预览不调用模型</span>
        {!!Object.keys(answers).length && <button type="button" className="text-button" onClick={() => simulate({})}>重置模拟</button>}
      </div>
      {!!checks.length && <div className="flow-checks" role={invalid ? 'alert' : 'status'}>
        {checks.map((issue, index) => <div key={index} className={issue.blocking ? 'flow-error' : 'flow-warning'}>
          <span>{issue.blocking ? '需修正' : '提醒'} · {issue.message}</span>
          {issue.id && <button type="button" className="text-button" onClick={() => jump(issue)}>{issue === budget ? '查看预算影响' : '前往'}「{nodes.find(n => n.id === issue.id)?.name || '未命名步骤'}」</button>}
        </div>)}
      </div>}
    </>}
    <FlowTrialPanel {...{ flow, global, trial, show, invalid }} />
    <div className="processor-trace"><ol ref={timeline} key={trial?.id} aria-label="处理流程">
      <li className="processor-row flow-anchor"><Circle size={13} /><strong>{trial ? '模拟用户消息' : trigger === 'send' ? '用户输入' : triggers[trigger]}</strong></li>
      {rows('before')}{insert('before')}
      {trial ? <TrialMain trial={trial} /> : <li className="processor-row flow-anchor flow-main"><MessageSquare size={16} /><strong>主模型应答</strong><span className="hint">按会话设置生成回复</span></li>}
      {rows('after')}{insert('after')}
      {trial ? <TrialFinal trial={trial} /> : <li className="processor-row flow-anchor"><Circle size={13} /><strong>最终回复</strong><span className="hint">{active.some(n => n.step.outputs.some(o => o.to === 'draft')) ? '采用最后一次定稿，未改稿时保留原答' : '保留模型原答'}{active.some(n => n.step.outputs.some(o => o.to === 'display')) && ' · 另附说明'}</span></li>}
    </ol></div>
    {confirmDialog}
  </div>
}
