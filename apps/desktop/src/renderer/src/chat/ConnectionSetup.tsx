import { useEffect, useState } from 'react'
import { Cable, ChevronRight, KeyRound, Laptop, LogIn } from 'lucide-react'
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

type AddConnection = (name: string, kind: GlobalConnection['kind'], address?: string) => void
const choices = [
  { path: 'subscription', name: 'ChatGPT 订阅', help: '用已有的 ChatGPT 账号登录', icon: LogIn },
  { path: 'api', name: 'API 服务商', help: 'OpenAI、Gemini、Anthropic 等', icon: KeyRound },
  { path: 'local', name: '本地模型', help: 'Ollama、LM Studio 或 llama.cpp', icon: Laptop },
  { path: 'custom', name: '自定义兼容接口', help: '填写 OpenAI 兼容接口的地址', icon: Cable },
] as const
export type ConnectionPath = typeof choices[number]['path']

export function ConnectionChoices({ choose, expanded }: { choose: (path: ConnectionPath) => void; expanded?: boolean }) {
  return <div className="connection-choices">{choices.map(({ path, name, help, icon: Icon }) =>
    <button key={path} type="button" data-path={path} className="home-tile" aria-label={name} aria-description={help} onClick={() => choose(path)} aria-expanded={path === 'api' ? expanded : undefined}>
      <span className="home-tile-glyph"><Icon size={21} aria-hidden="true" /></span>
      <span className="home-tile-copy"><strong>{name}</strong><span>{help}</span></span>
      {expanded === undefined && <ChevronRight className="home-tile-arrow" size={17} />}
    </button>)}</div>
}

export function ApiProviders({ add, selected }: { add: AddConnection; selected?: string }) {
  return <div className="flex flex-wrap gap-2" role="group" aria-label="选择服务商">{providers.map(([name, kind, address]) =>
    <Button key={name} size={selected === undefined ? 'md' : 'lg'} variant={selected === name ? 'tinted' : 'secondary'} aria-pressed={selected === undefined ? undefined : selected === name} onClick={() => add(name, kind, address)}>{name}</Button>)}</div>
}

export function ConnectionSetup({ add }: { add: AddConnection }) {
  const [api, setApi] = useState(false)
  const choose = (path: ConnectionPath) => {
    if (path === 'api') setApi(!api)
    else if (path === 'subscription') add('ChatGPT 订阅', 'chatgpt-subscription')
    else if (path === 'local') add('本地模型', 'openai-compatible', templates[0][1])
    else add('兼容接口', 'openai-compatible', '')
  }
  return <section className="connection-setup" aria-label="选择接入方式">
    <h3>选择接入方式</h3>
    <ConnectionChoices choose={choose} expanded={api} />
    {api && <ApiProviders add={add} />}
    <p className="hint">保存连接后，可从列表选择模型或手动填写模型 ID。</p>
  </section>
}

export function LocalAddresses({ select, value }: { select: (address: string) => void; value?: string }) {
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label="本地地址模板">{value === undefined && <span className="hint">本地地址模板</span>}
    {templates.map(([name, address]) => <Button key={name} size={value === undefined ? 'sm' : 'lg'} variant={address === value ? 'tinted' : 'secondary'} aria-pressed={value === undefined ? undefined : value === address} title={address} onClick={() => select(address)}>{name}</Button>)}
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
