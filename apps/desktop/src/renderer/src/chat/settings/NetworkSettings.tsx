import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import type { SearchProvider } from '@chatsupi/core/chat-contracts'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './ModuleSettings'

const providers: { id: SearchProvider; label: string; subtitle: string }[] = [
  { id: 'tavily', label: 'Tavily', subtitle: '通用网页搜索官方接口' },
  { id: 'exa', label: 'Exa', subtitle: '语义检索官方接口' },
]

export function NetworkSettings({ state, save, act, markDirty }: ModuleSettingsProps) {
  const [provider, setProvider] = useState<SearchProvider>('tavily')
  const [key, setKey] = useState('')
  const { ask, confirmDialog } = useConfirm()
  const updateKey = (value: string) => { setKey(value); markDirty(!!value) }
  const saveKey = (value: string) => act(async () => {
    await save({ type: 'search.key', provider, key: value })
    updateKey('')
  }, value ? '搜索凭据已加密保存' : '搜索凭据已删除')
  const switchProvider = async (next: SearchProvider) => {
    if (next === provider) return
    if (key && !await ask({
      title: '放弃未保存的搜索 Key？',
      description: '当前输入的搜索 Key 尚未保存，切换服务将清空已输入内容。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃输入',
    })) return
    setProvider(next); updateKey('')
  }
  const removeKey = async () => {
    const label = provider === 'tavily' ? 'Tavily' : 'Exa'
    if (!await ask({
      title: '删除搜索凭据？',
      description: `确定删除 ${label} 的已保存 API Key 吗？`,
      impact: '删除后，使用该后端的网页搜索工具将不可用，直至重新配置。',
      confirmLabel: '删除 Key',
      destructiveIcon: true,
    })) return
    await saveKey('')
  }
  return <>
    <section className="settings-section" aria-label="搜索服务凭据">
      <div className="settings-section-heading"><KeyRound size={17} aria-hidden="true" /><h4>搜索服务</h4><span className="settings-tag">独立保存</span></div>
      <p className="settings-description">凭据供所有会话共用，不写入普通配置。</p>
      <div className="search-provider-cards" role="group" aria-label="搜索服务状态概览">
        {providers.map((item) => {
          const configured = state.searchCredentials[item.id]
          const active = provider === item.id
          return <button key={item.id} type="button" className={`search-provider-card ${active ? 'is-active' : ''}`} aria-pressed={active} onClick={() => void switchProvider(item.id)}>
            <div className="search-provider-card-head">
              <strong>{item.label}</strong>
              <span className={`settings-status-pill ${configured ? 'is-success' : 'is-muted'}`}>{configured ? '已配置' : '未配置'}</span>
            </div>
            <span className="hint">{item.subtitle}</span>
          </button>
        })}
      </div>
      <label>搜索服务<select value={provider} onChange={(event) => void switchProvider(event.target.value as SearchProvider)}><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
      <div className="credential-status"><strong>{provider === 'tavily' ? 'Tavily' : 'Exa'}</strong><span className={`settings-status-pill ${state.searchCredentials[provider] ? 'is-success' : 'is-muted'}`}>{state.searchCredentials[provider] ? '已加密保存，不回传明文' : '尚未配置'}</span></div>
      <label>搜索 API Key<input type="password" autoComplete="off" value={key} placeholder={state.searchCredentials[provider] ? '输入新 Key 以替换已保存凭据' : '输入 API Key'} onChange={(event) => updateKey(event.target.value)} /></label>
      <div className="settings-inline-actions"><Button type="button" disabled={!key.trim()} onClick={() => void saveKey(key)}>保存搜索 Key</Button><button type="button" className="text-button danger-button" disabled={!state.searchCredentials[provider]} onClick={() => void removeKey()}>删除已保存 Key</button></div>
    </section>
    <section className="settings-section" aria-label="网络工具作用范围">
      <h4>在实体中选择如何使用</h4>
      <p className="settings-description">搜索后端、网页搜索和网页读取开关，仍在实体的 Web 工具模块中配置。更换这里的服务选项只切换凭据编辑对象。</p>
      <p className="hint">搜索使用 Tavily 和 Exa 官方接口，可能产生费用，每次只请求选定后端，不自动切换。不会读取其他应用凭据。网页读取不需要搜索 Key，不支持登录、脚本或内网。</p>
    </section>
    {confirmDialog}
  </>
}
