import { useEffect, useState } from 'react'
import { Cable, KeyRound, Laptop, LogIn } from 'lucide-react'
import type { GlobalConnection } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'

const templates = [
  ['llama.cpp', 'http://127.0.0.1:8080/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
  ['LM Studio', 'http://127.0.0.1:1234/v1'],
] as const
const providers = [
  ['OpenAI', 'openai-compatible', 'https://api.openai.com/v1'],
  ['Google Gemini', 'google-gemini'], ['Anthropic', 'anthropic'], ['Vertex AI', 'google-vertex'], ['OpenCode Go', 'opencode-go'],
] as const

export function ConnectionSetup({ add }: { add: (name: string, kind: GlobalConnection['kind'], address?: string) => void }) {
  const [api, setApi] = useState(false)
  const choices = [
    { name: 'ChatGPT 订阅', help: '用浏览器登录已有订阅', icon: LogIn, open: () => add('ChatGPT 订阅', 'chatgpt-subscription') },
    { name: 'API 服务商', help: '选择服务商，使用 API Key 或 ADC', icon: KeyRound, open: () => setApi(!api) },
    { name: '本地模型', help: 'llama.cpp、Ollama 或 LM Studio', icon: Laptop, open: () => add('本地模型', 'openai-compatible', templates[0][1]) },
    { name: '自定义兼容接口', help: '填写 OpenAI 兼容接口地址', icon: Cable, open: () => add('兼容接口', 'openai-compatible', '') },
  ]
  return <section className="connection-setup" aria-label="选择接入方式">
    <h3>选择接入方式</h3>
    <div className="connection-choices">{choices.map(({ name, help, icon: Icon, open }) =>
      <button key={name} type="button" className="home-tile" aria-label={name} aria-description={help} onClick={open} aria-expanded={name === 'API 服务商' ? api : undefined}>
        <span className="home-tile-glyph"><Icon size={21} aria-hidden="true" /></span>
        <span className="home-tile-copy"><strong>{name}</strong><span>{help}</span></span>
      </button>)}</div>
    {api && <div className="flex flex-wrap gap-2" role="group" aria-label="选择服务商">{providers.map(([name, kind, address]) =>
      <Button key={name} type="button" variant="secondary" onClick={() => add(name, kind, address)}>{name}</Button>)}</div>}
    <p className="hint">保存连接后，可从列表选择模型或手动填写模型 ID。</p>
  </section>
}

export function LocalAddresses({ select }: { select: (address: string) => void }) {
  return <div className="flex flex-wrap items-center gap-2"><span className="hint">本地地址模板</span>
    {templates.map(([name, address]) => <Button key={name} type="button" size="sm" variant="secondary" title={address} onClick={() => select(address)}>{name}</Button>)}
  </div>
}

export function CredentialWarning() {
  const [version, setVersion] = useState(0)
  const [warning, setWarning] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void window.chatsupiChat.credentialStorage().then(message => { if (active) setWarning(message) }, () => {
      if (active) setWarning('无法检查系统凭据存储。请确认系统密钥环可用。')
    })
    return () => { active = false }
  }, [version])
  return warning && <div role="status" className="warning-box">{warning} <button type="button" className="text-button" onClick={() => setVersion(v => v + 1)}>重新检测</button></div>
}
