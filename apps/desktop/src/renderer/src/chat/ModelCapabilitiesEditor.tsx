import type { ModelCapabilities, ProviderSettings, ThinkingControl } from '@chatsupi/core/model'
import { controlsForProvider, thinkingControlLabels } from './thinking'

const numericFields = [
  { key: 'contextWindow', label: '上下文窗口 Token', integer: true },
  { key: 'maxOutputTokens', label: '模型输出能力上限 Token', integer: true },
  { key: 'temperatureMin', label: 'Temperature 能力下限', integer: false },
  { key: 'temperatureMax', label: 'Temperature 能力上限', integer: false },
] as const
type NumericCapabilityKey = (typeof numericFields)[number]['key']

export function ModelCapabilitiesEditor({ value, change, providerKind = 'openai-compatible' }: {
  value: ModelCapabilities | undefined
  change: (value: ModelCapabilities | undefined) => void
  providerKind?: ProviderSettings['kind']
}) {
  const commit = (next: ModelCapabilities) => change(Object.keys(next).length ? next : undefined)
  const updateNumber = (key: NumericCapabilityKey, input: string) => {
    const next: ModelCapabilities = { ...value }
    if (input === '') delete next[key]
    else next[key] = Number(input)
    commit(next)
  }
  const updateThinkingControl = (input: string) => {
    const next: ModelCapabilities = { ...value }
    if (input === '') delete next.thinkingControl
    else next.thinkingControl = input as ThinkingControl
    commit(next)
  }
  const controls = controlsForProvider(providerKind)
  const currentControl = value?.thinkingControl
  const mismatchedControl = currentControl !== undefined && !controls.includes(currentControl)
  return <details className="mt-3 text-sm"><summary>模型能力（可选）</summary>
    <p className="hint my-2">上下文窗口与思考控制协议留空时，按接口地址和模型 ID 自动匹配 Pi 模型目录。自定义中转、llama.cpp 或未收录模型可在下方手动指定思考控制协议。兼容接口的输出上限与温度范围由服务校验，填写后按指定能力校验。Anthropic 的 Temperature 仍遵守 0–1。</p>
    <div className="grid gap-3">
      <label>思考控制协议<select value={currentControl ?? ''} onChange={(event) => updateThinkingControl(event.target.value)}>
        <option value="">自动识别</option>
        {mismatchedControl && <option value={currentControl}>{thinkingControlLabels[currentControl]}（与当前连接类型不匹配）</option>}
        {controls.map((control) => <option key={control} value={control}>{thinkingControlLabels[control]}</option>)}
      </select></label>
      {numericFields.map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => updateNumber(field.key, event.target.value)} /></label>)}
    </div>
  </details>
}
