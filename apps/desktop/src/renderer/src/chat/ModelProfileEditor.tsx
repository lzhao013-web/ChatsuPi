import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Copy } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { connectionProvider, type GlobalConfiguration, type GlobalConnection, type GlobalModelProfile } from '@chatsupi/core/configuration'
import { thinkingCapabilityForControl, type AvailableModel, type ThinkingLevel } from '@chatsupi/core/model'
import { ResourceRemove } from '../components/ui/settings'
import { ModelCheck } from './ModelCheck'
import { ModelCapabilitiesEditor } from './ModelCapabilitiesEditor'
import { outputTokenPresets, type useModelOutputDefaults } from './model-output-defaults'
import { thinkingLevelLabel } from './thinking'

function thinkingSummary(model: GlobalModelProfile, saved: GlobalModelProfile | undefined, state: ChatState) {
  if (!model.thinkingLevel) return null
  const control = model.capabilities?.thinkingControl
  const matches = saved && saved.modelId === model.modelId && saved.connectionId === model.connectionId && !saved.capabilities?.thinkingControl
  const mode = control ? thinkingCapabilityForControl(control).mode : matches ? state.modelThinking[model.id]?.mode : undefined
  return `思考：${thinkingLevelLabel(model.thinkingLevel, mode)}`
}

export function ModelProfileEditor({ model, connectionPending, connection, config, state, outputs, catalog, expanded, toggle, copy, remove, removalIssue }: {
  connectionPending: boolean; model: GlobalModelProfile; connection: GlobalConnection; config: GlobalConfiguration; state: ChatState
  outputs: ReturnType<typeof useModelOutputDefaults>; catalog: AvailableModel[] | null
  expanded: boolean; toggle: () => void; copy: () => void; remove: () => void; removalIssue?: string
}) {
  const [showCapabilities, setShowCapabilities] = useState(false)
  const row = useRef<HTMLElement>(null)
  const saved = state.global.models.find(item => item.id === model.id)
  const subscription = connection.kind === 'chatgpt-subscription'
  const isDefault = config.defaultModelProfileId === model.id
  const blocked = removalIssue ?? (isDefault && config.models.length > 1 ? '请先更换或取消新会话默认模型' : undefined)
  const pending = connectionPending || JSON.stringify(saved) !== JSON.stringify(model)
  const thinking = thinkingSummary(model, saved, state)
  const max = model.maxTokens
  const output = max && max % 1024 === 0 ? `${max / 1024}K` : max
  const temperature = model.temperature === null ? null : `温度 ${model.temperature}`
  const nonStreaming = model.requestMode === 'non-streaming'
  const summary = [subscription ? '服务端决定输出' : `${output} 输出`, thinking ?? temperature, nonStreaming && '非流式'].filter(Boolean).join(' · ')
  const parameters = subscription ? '输出上限与 Temperature 由服务端决定' : `${max?.toLocaleString()} Token · ${temperature ?? '默认温度'} · ${nonStreaming ? '非流式' : '流式'}`

  const update = (patch: Partial<GlobalModelProfile>) => outputs.change({
    ...config, models: config.models.map(item => item.id === model.id ? { ...item, ...patch } : item),
  })
  const updateThinking = (level: ThinkingLevel | undefined) => update({ thinkingLevel: level })

  useLayoutEffect(() => {
    if (expanded) row.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])

  return <section ref={row} className="model-profile" aria-label={`模型配置 ${model.name}`}>
    <button type="button" className="model-profile-summary" aria-expanded={expanded} onClick={toggle}>
      <ChevronRight size={16} aria-hidden="true" />
      <span className="model-profile-identity">
        <strong>{model.name || '未命名模型'}</strong>
        {isDefault && <span className="ui-pill is-accent">新会话默认</span>}
        <small>{model.modelId || '请填写模型 ID'}</small>
      </span>
      {!expanded && <span className="model-profile-info">{summary}</span>}
    </button>
    {expanded && <div className="model-profile-body">
      <div className="model-profile-fields">
        <label>模型配置名称<input value={model.name} onChange={event => update({ name: event.target.value })} /></label>
        <label>供应商模型 ID<input readOnly={connection.kind === 'opencode-go'} value={model.modelId} onChange={event => update({ modelId: event.target.value })} /></label>
      </div>
      <details className="settings-disclosure settings-fold">
        <summary><span>生成参数</span><small>{parameters}</small></summary>
        <div className="settings-rows pt-2">
          {!subscription && <>
            <label className="setting-row">最大输出 Token<input type="number" min={1} step={1} value={max ?? ''} onChange={event => outputs.setMaxTokens(model.id, Number(event.target.value))} /></label>
            <label className="setting-row">Temperature（留空使用供应商默认）<input placeholder="默认" type="number" step="any" value={model.temperature ?? ''} onChange={event => update({ temperature: event.target.value === '' ? null : Number(event.target.value) })} /></label>
          </>}
          {!saved && max !== null && outputs.isUnknown(model) && <label className="setting-row">最大输出 Token 快选
            <select className="settings-choice" value={outputTokenPresets.includes(max) ? max : ''} onChange={event => outputs.setMaxTokens(model.id, Number(event.target.value))}>
              <option value="" disabled>自定义</option>
              {outputTokenPresets.map(value => <option key={value} value={value}>{value / 1024}K</option>)}
            </select>
          </label>}
          <div>
            <label className="setting-row">请求方式<select className="settings-choice" value={model.requestMode ?? 'streaming'}
              onChange={event => update({ requestMode: event.target.value === 'non-streaming' ? 'non-streaming' : undefined })}>
              <option value="streaming">流式</option><option value="non-streaming">非流式</option>
            </select></label>
            <p className="hint">非流式会等接口返回完整响应。接口不支持时不会自动切回流式。</p>
          </div>
          <label className="setting-row">使用连接<select value={model.connectionId} onChange={event => update({ connectionId: event.target.value })}>
            {config.connections.map(item => <option key={item.id} value={item.id} disabled={(item.kind === 'chatgpt-subscription') !== subscription}>{item.name}</option>)}
          </select></label>
          {config.connections.some(item => (item.kind === 'chatgpt-subscription') !== subscription) && <p className="hint">在 ChatGPT 订阅和 API 接口之间切换时，请在目标连接下新建模型配置。</p>}
        </div>
      </details>
      <details className="settings-disclosure settings-fold" onToggle={event => setShowCapabilities(event.currentTarget.open)}>
        <summary><span>模型能力与思考</span><small>{thinking ?? (model.capabilities ? '自定义' : '自动识别')}</small></summary>
        {showCapabilities && <ModelCapabilitiesEditor provider={connectionProvider(connection, model.modelId)} model={model} catalog={catalog}
          change={capabilities => update({ capabilities })} changeLevel={updateThinking} />}
      </details>
      <ModelCheck label="测试模型" scope={`${state.global.revision}-${pending}`} disabled={pending} cancelled="已取消等待，已提交的请求仍可能计费。"
        hint={pending ? '请先保存模型、连接和凭据。' : '发送“请只回复 OK。”，不带对话历史，可能产生费用。'}
        request={id => window.chatsupiChat.testModel(model.id, state.global.revision, id)} />
      <div className="model-profile-actions">
        <span className="hint">{saved ? '修改会影响使用此配置的后续请求。' : '待保存'}</span>
        <button type="button" className="text-button" onClick={copy}><Copy size={14} aria-hidden="true" />复制配置</button>
        <ResourceRemove disabled={!!blocked} title={blocked} onClick={remove}>删除模型配置</ResourceRemove>
      </div>
    </div>}
  </section>
}
