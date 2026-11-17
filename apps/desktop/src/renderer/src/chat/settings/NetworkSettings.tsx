import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import type { SearchProvider } from '@chatsupi/core/chat-contracts'
import { Button } from '../../components/ui/button'
import type { ModuleSettingsProps } from './ModuleSettings'

export function NetworkSettings({ state, save, act, markDirty }: ModuleSettingsProps) {
  const [provider, setProvider] = useState<SearchProvider>('tavily')
  const [key, setKey] = useState('')
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const saveKey = (value: string) => act(async () => {
    await save({ type: 'search.key', provider, key: value })
    updateKey('')
  }, value ? '搜索凭据已加密保存' : '搜索凭据已删除')
  return <>
    <section className="settings-section" aria-label="搜索服务凭据">
      <div className="settings-section-heading"><KeyRound size={17} aria-hidden="true" /><h4>搜索服务</h4><span className="settings-tag">独立保存</span></div>
      <p className="settings-description">凭据供所有会话共用，不写入普通配置。</p>
      <label>搜索服务<select value={provider} onChange={(event) => {
        if (key && !confirm('搜索 Key 尚未保存，切换服务将放弃输入，确认？')) return
        setProvider(event.target.value as SearchProvider); updateKey('')
      }}><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
      <div className="credential-status"><strong>{provider === 'tavily' ? 'Tavily' : 'Exa'}</strong><span>{state.searchCredentials[provider] ? '已加密保存，不回传明文' : '尚未配置'}</span></div>
      <label>搜索 API Key<input type="password" autoComplete="off" value={key} placeholder={state.searchCredentials[provider] ? '输入新 Key 以替换已保存凭据' : '输入 API Key'} onChange={(event) => updateKey(event.target.value)} /></label>
      <div className="settings-inline-actions"><Button disabled={!key.trim()} onClick={() => void saveKey(key)}>保存搜索 Key</Button><button type="button" className="text-button danger-button" disabled={!state.searchCredentials[provider]} onClick={() => {
        if (confirm('删除此搜索服务的 Key？')) void saveKey('')
      }}>删除已保存 Key</button></div>
    </section>
    <section className="settings-section" aria-label="网络工具作用范围">
      <h4>在实体中选择如何使用</h4>
      <p className="settings-description">搜索后端、网页搜索和网页读取开关，仍在实体的 Web 工具模块中配置。更换这里的服务选项只切换凭据编辑对象。</p>
      <p className="hint">搜索使用 Tavily 和 Exa 官方接口，可能产生费用，每次只请求选定后端，不自动切换。不会读取其他应用凭据。网页读取不需要搜索 Key，不支持登录、脚本或内网。</p>
    </section>
  </>
}
