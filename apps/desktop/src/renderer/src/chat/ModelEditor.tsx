import { useState } from 'react'
import type { ModelSettings, ProviderSettings } from '@chatsupi/core/model'
import type { ChatState } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

export function ModelEditor({ initial, models, hasCredential, scope, save, close }: {
  initial: ModelSettings; models: ChatState['models']; hasCredential: boolean; scope: string
  save: (settings: ModelSettings, key: string) => Promise<void>; close: () => void
}) {
  const [settings, setSettings] = useState(structuredClone(initial))
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const provider = settings.provider
  const setProvider = (provider: ProviderSettings) => setSettings((current) => ({ ...current, provider }))
  const dirty = JSON.stringify(settings) !== JSON.stringify(initial) || key !== ''
  const cancel = () => { if (!dirty || confirm('模型设置未保存，确认放弃？')) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save(settings, key.trim()); setKey(''); close() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }
  const keyless = provider.kind === 'openai-compatible' && provider.authMode === 'none'
  return <Dialog title="模型设置" onClose={cancel}>
    <p className="hint mb-4">作用范围：{scope}。保存不会自动请求模型。</p>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4">
      <label>接入路径<select value={provider.kind} onChange={(event) => { setKey(''); setProvider(event.target.value === 'anthropic'
        ? { kind: 'anthropic', modelId: models[0].id }
        : { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', modelId: 'local-model', authMode: 'api-key', allowInsecureHttp: false }) }}>
        <option value="anthropic">Anthropic</option><option value="openai-compatible">自定义 OpenAI 兼容接口</option>
      </select></label>
      {provider.kind === 'anthropic' ? <label>模型<select value={provider.modelId} onChange={(event) => setProvider({ ...provider, modelId: event.target.value })}>
        {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        : <>
          <label>接口地址<input value={provider.baseUrl} onChange={(event) => { setKey(''); setProvider({ ...provider, baseUrl: event.target.value }) }} /></label>
          <label>模型 ID<input value={provider.modelId} onChange={(event) => setProvider({ ...provider, modelId: event.target.value })} /></label>
          <label className="check-label"><input type="checkbox" checked={provider.allowInsecureHttp === true} onChange={(event) => setProvider({ ...provider, allowInsecureHttp: event.target.checked })} />明确允许远程 HTTP（内容和凭据未加密传输）</label>
          <label className="check-label"><input type="checkbox" checked={keyless} onChange={(event) => { setKey(''); setProvider({ ...provider, authMode: event.target.checked ? 'none' : 'api-key' }) }} />此接口不需要 API Key</label>
          {provider.baseUrl.startsWith('http:') && <p className="warning-box">HTTP 不提供传输加密。只连接你信任的接口。无鉴权模式不会发送 Authorization 请求头。</p>}
        </>}
      <label>API Key<input type="password" autoComplete="off" disabled={keyless} value={key} placeholder="留空保留此接口已保存的 Key" onChange={(event) => setKey(event.target.value)} /></label>
      <p className="hint">{keyless ? '明确使用无鉴权连接，不读取其他接口的凭据。' : dirty ? '保存时按接口身份检查凭据，不复用其他地址的 Key。' : hasCredential ? '此接口已保存加密凭据，不提供明文读取。' : '尚未保存此接口的凭据。'}</p>
      <label>最大输出 Token<input type="number" min={1} max={4096} value={settings.maxTokens} onChange={(event) => setSettings({ ...settings, maxTokens: Number(event.target.value) })} /></label>
      <label>Temperature（留空使用供应商默认）<input type="number" min={0} max={1} step={0.1} value={settings.temperature ?? ''} onChange={(event) => setSettings({ ...settings, temperature: event.target.value === '' ? null : Number(event.target.value) })} /></label>
      <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存模型设置</Button></div>
    </fieldset>
  </Dialog>
}
