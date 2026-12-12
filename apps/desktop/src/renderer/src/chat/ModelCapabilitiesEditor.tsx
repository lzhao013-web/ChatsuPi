import { useEffect, useState } from 'react'
import type { GlobalModelProfile } from '@chatsupi/core/configuration'
import { providerSchema, type AutomaticModelCapabilities, type AvailableModel, type ImageInputInfo, type ModelCapabilities, type ProviderSettings, type ThinkingLevel } from '@chatsupi/core/model'
import { ModelThinkingSettings } from './ModelThinkingSettings'

const numericFields = [
  { key: 'contextWindow', label: '上下文窗口 Token', integer: true },
  { key: 'maxOutputTokens', label: '模型输出能力上限 Token', integer: true },
  { key: 'temperatureMin', label: 'Temperature 能力下限', integer: false },
  { key: 'temperatureMax', label: 'Temperature 能力上限', integer: false },
] as const
type NumericCapabilityKey = (typeof numericFields)[number]['key']

function useAutomaticCapabilities(connectionId: string, provider: ProviderSettings, catalog: AvailableModel[] | null) {
  const key = JSON.stringify(provider)
  const [result, setResult] = useState<{ key: string; connectionId: string; catalog: AvailableModel[] | null; info: AutomaticModelCapabilities | null }>()
  useEffect(() => {
    const parsed = providerSchema.safeParse(JSON.parse(key))
    if (!parsed.success) return
    let current = true
    const lookup = async () => {
      const info = await window.chatsupiChat.modelCapabilities(connectionId, parsed.data).catch(() => null)
      if (current) setResult({ key, connectionId, catalog, info })
    }
    const timer = window.setTimeout(() => void lookup(), 150)
    return () => { current = false; window.clearTimeout(timer) }
  }, [connectionId, key, catalog])
  return result?.key === key && result.connectionId === connectionId && result.catalog === catalog ? result.info : undefined
}

function imageDescription(info: ImageInputInfo, manual: boolean) {
  if (info.supported === null) {
    const reason = info.source === 'ambiguous' ? '图片输入声明有冲突' : '图片输入能力未知'
    return manual ? `自动识别：${reason}。当前使用手动设置。` : `${reason}，按仅文本处理。确认接口能接收图片后，可手动选择「支持图片」。`
  }
  const source = { remote: '连接返回的模型列表', 'pi-endpoint': 'Pi 内置目录', 'pi-model-id': 'Pi 目录 · 按模型 ID 匹配', 'opencode-go': 'OpenCode Go 目录' }[info.source]
  return `自动识别：${info.supported ? '支持图片' : '仅文本'}（${source}）。${manual ? '当前使用手动设置。' : ''}`
}

export function ModelCapabilitiesEditor({ model, provider, catalog, change, changeLevel }: {
  model: GlobalModelProfile; provider: ProviderSettings; catalog: AvailableModel[] | null
  change: (value: ModelCapabilities | undefined) => void
  changeLevel: (level: ThinkingLevel | undefined) => void
}) {
  const value = model.capabilities, subscription = provider.kind === 'chatgpt-subscription'
  const automatic = useAutomaticCapabilities(model.connectionId, provider, catalog)
  const commit = (next: ModelCapabilities) => change(Object.keys(next).length ? next : undefined)
  const updateNumber = (key: NumericCapabilityKey, input: string) => {
    const next: ModelCapabilities = { ...value }
    if (input === '') delete next[key]
    else next[key] = Number(input)
    commit(next)
  }
  return <>
    <ModelThinkingSettings provider={provider} automatic={automatic && automatic.thinking} capabilities={value} level={model.thinkingLevel}
      temperature={model.temperature} changeCapabilities={change} changeLevel={changeLevel} />
    <details className="mt-2 text-sm"><summary>模型能力（可选）</summary>
      <p className="hint my-2">{subscription ? '可覆盖上下文窗口和图片输入能力。未指定时使用已识别的能力。' : '可覆盖图片输入、上下文窗口、输出能力和温度范围。未指定时按目录或接口规则处理。'}</p>
      <div className="grid gap-3">
        <div>
          <label>图片输入<select value={value?.imageInput === undefined ? 'auto' : value.imageInput ? 'yes' : 'no'} onChange={(event) => {
            const next = { ...value }, input = event.target.value
            if (input === 'auto') delete next.imageInput
            else next.imageInput = input === 'yes'
            commit(next)
          }}><option value="auto">自动识别</option><option value="yes">支持图片</option><option value="no">仅文本</option></select></label>
          <p className="hint" role="status">{automatic ? imageDescription(automatic.imageInput, value?.imageInput !== undefined)
            : automatic === null ? '无法读取图片输入能力。' : providerSchema.safeParse(provider).success ? '正在识别图片输入能力…' : '填写有效的连接和模型 ID 后识别图片输入能力。'}</p>
        </div>
        <div className="settings-field-grid">
          {numericFields.filter((field) => !subscription || field.key === 'contextWindow').map((field) => <label key={field.key}>{field.label}<input type="number" min={field.integer ? 1 : undefined} step={field.integer ? 1 : 'any'} placeholder="未指定" value={value?.[field.key] ?? ''} onChange={(event) => updateNumber(field.key, event.target.value)} /></label>)}
        </div>
      </div>
    </details>
  </>
}
