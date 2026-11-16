import type { ModelCapabilities } from '@chatsupi/core/model'

const fields = [
  { key: 'contextWindow', label: '上下文窗口 Token', integer: true },
  { key: 'maxOutputTokens', label: '模型输出能力上限 Token', integer: true },
  { key: 'temperatureMin', label: 'Temperature 能力下限', integer: false },
  { key: 'temperatureMax', label: 'Temperature 能力上限', integer: false },
] as const

export function ModelCapabilitiesEditor({ value, change }: { value: ModelCapabilities | undefined; change: (value: ModelCapabilities | undefined) => void }) {
  const update = (key: keyof ModelCapabilities, input: string) => {
    const next = { ...value }
    if (input === '') delete next[key]
    else next[key] = Number(input)
    change(Object.keys(next).length ? next : undefined)
  }
  return <details className="mt-3 text-sm"><summary>模型能力（可选）</summary>
    <p className="hint my-2">上下文窗口留空时，按接口地址和模型 ID 自动匹配 Pi 模型目录。同名模型的容量不一致时保留未知，手动填写优先。自定义中转的目录值仅供参考。兼容接口的输出上限与温度范围由服务校验，填写后按指定能力校验。Anthropic 的 Temperature 仍遵守 0–1。</p>
    <div className="grid gap-3">{fields.map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => update(field.key, event.target.value)} /></label>)}</div>
  </details>
}
