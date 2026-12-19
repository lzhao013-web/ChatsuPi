import { useState } from 'react'
import type { SearchProvider } from '@chatsupi/core/chat-contracts'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { SettingsSection } from '../../components/ui/settings'
import type { ModuleSettingsProps } from './module-settings-props'

const providers = { tavily: 'Tavily', exa: 'Exa' } satisfies Record<SearchProvider, string>

export function NetworkSettings({ state, config, change, save, act, markDirty }: ModuleSettingsProps) {
  const [keys, setKeys] = useState({ tavily: '', exa: '' })
  const { ask, confirmDialog } = useConfirm()
  const update = (provider: SearchProvider, value: string) => {
    const next = { ...keys, [provider]: value }
    setKeys(next); markDirty(Object.values(next).some(Boolean))
  }
  const submit = (provider: SearchProvider, value: string) => act(async () => {
    await save({ type: 'search.key', provider, key: value })
    update(provider, '')
  }, `${providers[provider]} 凭据${value ? '已加密保存' : '已删除'}`)
  const remove = async (provider: SearchProvider) => {
    if (await ask({ title: '删除搜索凭据？', description: `确定删除 ${providers[provider]} 的已保存 API Key 吗？`,
      impact: '删除后，使用该后端的网页搜索工具将不可用，直至重新配置。', confirmLabel: '删除 Key', destructiveIcon: true })) await submit(provider, '')
  }
  return <>
    <SettingsSection title="网页搜索与读取">
      <label>网页工具代理<input value={config.webProxyUrl ?? ''} spellCheck={false} autoComplete="off" placeholder="http://127.0.0.1:7890"
        onChange={event => change({ ...config, webProxyUrl: event.target.value.trim() || undefined })} /></label>
      <p className="hint">支持不带账号密码的 HTTP(S) 代理，留空时直连。用于网页搜索与读取、云端绘图、云端语音、远程导图及分词词表下载；本机或内网服务保持直连。保存全局设置后生效，代理失败不会改走直连，也不影响模型连接。</p>
    </SettingsSection>
    <p className="settings-description">凭据按服务独立保存，供所有会话共用。实际使用的搜索后端在实体的 Web 工具模块中选择。</p>
    {(Object.keys(providers) as SearchProvider[]).map(id => <SettingsSection title={providers[id]} key={id}
      action={<span className="settings-tag">{state.searchCredentials[id] ? '已加密保存，不回传明文' : '尚未配置'}</span>}>
      <div className="settings-credential-row">
        <label><span className="sr-only">{providers[id]} API Key</span><input type="password" autoComplete="off" value={keys[id]} placeholder={state.searchCredentials[id] ? '输入新 Key 以替换已保存凭据' : '输入 API Key'} onChange={event => update(id, event.target.value)} /></label>
        <Button type="button" variant="secondary" disabled={!keys[id].trim()} onClick={() => void submit(id, keys[id])}>保存搜索 Key</Button>
        {state.searchCredentials[id] && <button type="button" className="text-button danger-button" onClick={() => void remove(id)}>删除已保存 Key</button>}
      </div>
    </SettingsSection>)}
    <p className="hint">搜索使用官方接口，可能产生费用。每次只请求实体选定的后端，不自动切换。网页读取不需要搜索 Key，不支持登录、脚本或内网，也不会读取其他应用凭据。</p>
    {confirmDialog}
  </>
}
