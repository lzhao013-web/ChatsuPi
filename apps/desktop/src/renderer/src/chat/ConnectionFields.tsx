import { useState } from 'react'
import type { GlobalConnection } from '@chatsupi/core/configuration'
import { requiresHttpConsent } from '@chatsupi/core/model'

export function withConnectionKind(connection: GlobalConnection, kind: GlobalConnection['kind']): GlobalConnection {
  const { id, name, proxyUrl } = connection
  const fields = { id, name, kind }
  if (kind === 'openai-compatible') return { ...fields, baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false, proxyUrl }
  if (kind === 'google-vertex') return { ...fields, vertex: { mode: 'express' }, proxyUrl }
  return { ...fields, proxyUrl }
}

const vertexLocations = [
  ['global', '全球'], ['us', '美国多区域'], ['eu', '欧盟多区域'],
  ['us-central1', '美国中部'], ['us-east4', '美国东部'], ['us-west1', '美国西部'],
  ['europe-west1', '比利时'], ['europe-west4', '荷兰'], ['asia-northeast1', '东京'], ['asia-southeast1', '新加坡'],
] as const

function VertexLocationField({ value, change }: { value: string; change: (value: string) => void }) {
  const [custom, setCustom] = useState(() => !vertexLocations.some(([id]) => id === value))
  return <div className="grid gap-2">
    <label>Vertex AI 区域<select className="settings-choice" value={custom ? 'custom' : value} onChange={(event) => {
      const next = event.target.value
      setCustom(next === 'custom')
      change(next === 'custom' ? '' : next)
    }}>
      {vertexLocations.map(([id, label]) => <option key={id} value={id}>{label}（{id}）</option>)}
      <option value="custom">输入其他区域</option>
    </select></label>
    {custom && <label>区域代码<input value={value} spellCheck={false} placeholder="例如 asia-east1" onChange={(event) => change(event.target.value.trim())} /></label>}
  </div>
}

interface ConnectionFieldProps {
  connection: GlobalConnection
  updateConnection: (patch: Partial<GlobalConnection>) => void
}

export function CompatibleAuth({ connection, updateConnection, clearKey }: ConnectionFieldProps & { clearKey: () => void }) {
  return <>
    <label className="setting-row">此接口不需要 API Key<input type="checkbox" className="settings-switch" checked={connection.authMode === 'none'} onChange={(event) => { updateConnection({ authMode: event.target.checked ? 'none' : 'api-key' }); if (event.target.checked) clearKey() }} /></label>
    {(connection.allowInsecureHttp || requiresHttpConsent(connection.baseUrl ?? '')) &&
      <label className="check-label"><input type="checkbox" checked={connection.allowInsecureHttp === true} onChange={(event) => updateConnection({ allowInsecureHttp: event.target.checked })} />明确允许远程 HTTP（未加密传输）</label>}
  </>
}

export function VertexFields({ vertex, saved, updateConnection, clearKey }: {
  vertex: NonNullable<GlobalConnection['vertex']>; saved: boolean; updateConnection: ConnectionFieldProps['updateConnection']; clearKey: () => void
}) {
  return <>
    <label className="setting-row">Vertex AI 鉴权方式<select className="settings-choice" disabled={saved} value={vertex.mode} onChange={(event) => {
      const mode = event.target.value
      updateConnection({ vertex: mode === 'adc' ? { mode, project: '', location: 'global' } : { mode: 'express' } })
      if (mode === 'adc') clearKey()
    }}>
      <option value="express">Express API Key</option>
      <option value="adc">应用默认凭据（ADC）</option>
    </select></label>
    {vertex.mode === 'adc' && <>
      <div className="settings-field-grid">
        <label>Google Cloud 项目 ID<input disabled={saved} value={vertex.project} onChange={(event) => updateConnection({ vertex: { ...vertex, project: event.target.value.trim() } })} /></label>
        <VertexLocationField value={vertex.location} change={(location) => updateConnection({ vertex: { ...vertex, location } })} />
      </div>
      <p className="hint">区域可随时修改，保存后用于该连接的下一次请求。请按模型与项目的实际可用区域选择。</p>
      <p className="hint">请先在本机配置 ADC，例如运行 <code>gcloud auth application-default login</code>。应用不保存 ADC 或访问令牌。</p>
    </>}
  </>
}

export function ApiKeyInput({ signedIn, value, change }: { signedIn: boolean; value: string; change: (key: string) => void }) {
  return <label>API Key<input type="password" autoComplete="off" placeholder={signedIn ? '输入新 Key 以替换已保存凭据' : '输入 API Key'} value={value} onChange={(event) => change(event.target.value)} /></label>
}

export function ApiKeyHint({ connection }: Pick<ConnectionFieldProps, 'connection'>) {
  return <p className="hint">{connection.kind === 'google-gemini' && '使用 Google AI Studio 创建的 Gemini API Key。'}{connection.vertex?.mode === 'express' && '使用 Google Cloud Vertex AI Express API Key，不使用 AI Studio Key。'}密钥在本机加密保存，同一连接下的模型共用。</p>
}

export function ProxyField({ connection, updateConnection }: ConnectionFieldProps) {
  return <div className="grid gap-1">
    <label>请求代理<input value={connection.proxyUrl ?? ''} spellCheck={false} autoComplete="off" placeholder="http://127.0.0.1:7890" onChange={(event) => updateConnection({ proxyUrl: event.target.value || undefined })} /></label>
    <p className="hint">留空使用默认网络。仅支持无账号密码的 HTTP(S) 代理。{connection.vertex?.mode === 'adc' ? '此设置不影响 ADC 获取或刷新令牌。' : connection.kind === 'chatgpt-subscription' ? '登录时换取令牌、自动刷新凭据和模型请求共用此代理。浏览器授权使用浏览器的网络设置。' : ''}</p>
  </div>
}
