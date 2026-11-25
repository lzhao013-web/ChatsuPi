import type { ModelCapabilities, ProviderSettings } from '@chatsupi/core/model'
import { ThinkingProtocolField } from './ModelThinkingSettings'

const numericFields = [
  { key: 'contextWindow', label: '上下文窗口 Token', integer: true },
  { key: 'maxOutputTokens', label: '模型输出能力上限 Token', integer: true },
  { key: 'temperatureMin', label: 'Temperature 能力下限', integer: false },
  { key: 'temperatureMax', label: 'Temperature 能力上限', integer: false },
] as const
type NumericCapabilityKey = (typeof numericFields)[number]['key']

export function ModelCapabilitiesEditor({ value, change, providerKind, contextWindowOnly = false }: {
  value: ModelCapabilities | undefined
  change: (value: ModelCapabilities | undefined) => void
  providerKind?: ProviderSettings['kind']
  contextWindowOnly?: boolean
}) {
  const commit = (next: ModelCapabilities) => change(Object.keys(next).length ? next : undefined)
  const updateNumber = (key: NumericCapabilityKey, input: string) => {
    const next: ModelCapabilities = { ...value }
    if (input === '') delete next[key]
    else next[key] = Number(input)
    commit(next)
  }
  return <details className="mt-2 text-sm"><summary>模型能力（可选）</summary>
    <p className="hint my-2">{contextWindowOnly ? '可覆盖上下文窗口。留空时使用内置目录。' : '可覆盖模型的上下文窗口、输出能力和温度范围。留空时，按目录或接口规则处理。'}</p>
    <div className="grid gap-3">
      {providerKind && <ThinkingProtocolField kind={providerKind} value={value} change={change} />}
      <div className="settings-field-grid">
        {numericFields.filter((field) => !contextWindowOnly || field.key === 'contextWindow').map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => updateNumber(field.key, event.target.value)} /></label>)}
      </div>
    </div>
  </details>
}
