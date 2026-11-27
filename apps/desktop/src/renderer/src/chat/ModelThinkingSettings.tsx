import { useEffect, useState } from 'react'
import { chatTemplateThinkingSchema, isThinkingControlForProvider, providerSchema, thinkingCapabilityForControl, thinkingControlsForProvider, type ModelCapabilities, type ProviderSettings, type ThinkingCapabilityInfo, type ThinkingControl, type ThinkingLevel } from '@chatsupi/core/model'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ChatTemplateEditor } from './ChatTemplateEditor'
import { thinkingCapabilitySummary, thinkingControlLabels, thinkingLevelLabel } from './thinking'

export function ThinkingProtocolField({ kind, value, change }: {
  kind: ProviderSettings['kind']; value: ModelCapabilities | undefined; change: (value: ModelCapabilities | undefined) => void
}) {
  const controls = thinkingControlsForProvider(kind)
  const selected = value?.thinkingControl
  const { ask, confirmDialog } = useConfirm()
  const update = async (input: string) => {
    const next: ModelCapabilities = { ...value }
    if (input !== 'chat-template' && next.chatTemplateThinking && !chatTemplateThinkingSchema.safeParse(next.chatTemplateThinking).success) {
      if (!await ask({ title: '放弃这次模板编辑？', description: '模板还有未填写或无效的参数。放弃后将切换思考控制协议。', confirmLabel: '放弃并切换', cancelLabel: '继续编辑' })) return
      delete next.chatTemplateThinking
    }
    if (input === '') delete next.thinkingControl
    else next.thinkingControl = input as ThinkingControl
    change(Object.keys(next).length ? next : undefined)
  }
  return <><label>思考控制协议<select value={selected ?? ''} onChange={(event) => void update(event.target.value)}>
    <option value="">自动识别</option>
    {selected && !controls.includes(selected) && <option value={selected}>{thinkingControlLabels[selected]}（与当前连接类型不匹配）</option>}
    {controls.map((control) => <option key={control} value={control}>{thinkingControlLabels[control]}</option>)}
  </select></label>{confirmDialog}</>
}

function useAutomaticThinking(provider: ProviderSettings, enabled: boolean) {
  const key = JSON.stringify(provider)
  const [result, setResult] = useState<{ key: string; info: ThinkingCapabilityInfo | null }>()
  useEffect(() => {
    if (!enabled) return
    const parsed = providerSchema.safeParse(JSON.parse(key))
    if (!parsed.success) return
    let current = true
    const lookup = async () => {
      try {
        const info = await window.chatsupiChat.thinkingCapability(parsed.data)
        if (current) setResult({ key, info })
      } catch {
        if (current) setResult({ key, info: null })
      }
    }
    const timer = window.setTimeout(() => void lookup(), 150)
    return () => { current = false; window.clearTimeout(timer) }
  }, [enabled, key])
  return result?.key === key ? result.info : undefined
}

export function ModelThinkingSettings({ provider, capabilities, level, temperature, changeCapabilities, changeLevel }: {
  provider: ProviderSettings; capabilities: ModelCapabilities | undefined; level: ThinkingLevel | undefined; temperature: number | null
  changeCapabilities: (value: ModelCapabilities | undefined) => void; changeLevel: (level: ThinkingLevel | undefined) => void
}) {
  const control = capabilities?.thinkingControl
  const automatic = useAutomaticThinking(provider, control === undefined)
  const mismatch = control !== undefined && !isThinkingControlForProvider(control, provider.kind)
  const info = control === undefined ? automatic : mismatch ? null : thinkingCapabilityForControl(control)
  const mode = info?.mode ?? 'levels'
  const levels = info?.levels ?? []
  const unavailable = level !== undefined && !levels.includes(level)
  const description = mismatch ? '所选协议不适用于当前连接，请更换协议或恢复自动识别。'
    : info ? thinkingCapabilitySummary(info)
      : !provider.modelId.trim() ? '填写模型 ID 后识别思考协议。'
        : !providerSchema.safeParse(provider).success ? '填写有效的连接地址和模型 ID 后识别。'
          : automatic === null ? '无法读取本地思考协议目录。请重启应用后再试，也可手动选择协议。' : '正在匹配本地目录…'
  return <section className="thinking-settings" aria-label="思考控制">
    <div>
      <h4>思考控制</h4>
      <p className="hint thinking-settings-result" role="status">{description}</p>
    </div>
    <div className="settings-field-grid">
      <ThinkingProtocolField kind={provider.kind} value={capabilities} change={changeCapabilities} />
      <label>默认思考强度<select className="settings-choice" aria-label="默认思考强度（留空跟随服务端默认）" value={level ?? ''} disabled={levels.length === 0 && level === undefined} onChange={(event) => changeLevel(event.target.value === '' ? undefined : event.target.value as ThinkingLevel)}>
        <option value="">跟随服务端默认</option>
        {unavailable && <option value={level}>{thinkingLevelLabel(level, mode)}{info || mismatch ? '（当前协议不支持）' : ''}</option>}
        {levels.map((item) => <option key={item} value={item}>{thinkingLevelLabel(item, mode)}</option>)}
      </select></label>
    </div>
    {provider.kind === 'anthropic' && level && level !== 'off' && temperature !== null && <p className="hint">Anthropic 开启思考时须留空 Temperature。</p>}
    {provider.kind === 'openai-compatible' && control === 'chat-template' && <ChatTemplateEditor value={capabilities?.chatTemplateThinking} change={(value) => {
      const next = { ...capabilities }
      if (value === undefined) delete next.chatTemplateThinking
      else next.chatTemplateThinking = value
      changeCapabilities(next)
    }} />}
  </section>
}
