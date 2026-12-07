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
    <p className="hint my-2">{contextWindowOnly ? '可覆盖上下文窗口和图片输入能力。未指定时使用已识别的能力。' : '可覆盖图片输入、上下文窗口、输出能力和温度范围。未指定时按目录或接口规则处理。'}</p>
    <div className="grid gap-3">
      {providerKind && <ThinkingProtocolField kind={providerKind} value={value} change={change} />}
      <div>
        <label>图片输入<select value={value?.imageInput === undefined ? 'auto' : value.imageInput ? 'yes' : 'no'} onChange={(event) => {
          const next = { ...value }, input = event.target.value
          if (input === 'auto') delete next.imageInput
          else next.imageInput = input === 'yes'
          commit(next)
        }}><option value="auto">自动识别</option><option value="yes">支持图片</option><option value="no">仅文本</option></select></label>
        <p className="hint">确认接口能接收图片时，可手动选择「支持图片」，向导才能把面板截图发给未识别为视觉模型的接口。</p>
      </div>
      <div className="settings-field-grid">
        {numericFields.filter((field) => !contextWindowOnly || field.key === 'contextWindow').map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => updateNumber(field.key, event.target.value)} /></label>)}
      </div>
    </div>
  </details>
}
