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
    <p className="hint my-2">留空使用内置目录中的能力。未知模型不假定上下文大小，参数交由接口校验。手动填写可更新目录中的上下文和输出上限，Anthropic 的 Temperature 仍遵守 0–1。</p>
    <div className="grid gap-3">{fields.map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => update(field.key, event.target.value)} /></label>)}</div>
  </details>
}
