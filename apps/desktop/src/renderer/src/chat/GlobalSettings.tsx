import { useState } from 'react'
import type { ChatCommand, ChatState, SearchProvider } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration, GlobalConnection, RunBudget } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { ModelCapabilitiesEditor } from './ModelCapabilitiesEditor'
import { ImagePicker } from './Appearance'

export function GlobalSettings({ state, save, close }: { state: ChatState; save: (command: ChatCommand) => Promise<void>; close: () => void }) {
  const [config, setConfig] = useState<GlobalConfiguration>(structuredClone(state.global))
  const [tab, setTab] = useState<'models' | 'connections' | 'search' | 'personas' | 'budget' | 'appearance'>('models')
  const [key, setKey] = useState(''), [keyConnection, setKeyConnection] = useState(state.global.connections[0].id)
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('tavily'), [searchKey, setSearchKey] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [importing, setImporting] = useState(false)
  const dirty = JSON.stringify(config) !== JSON.stringify(state.global)
  const cancel = () => { if (!busy && !importing && ((!dirty && !key && !searchKey) || confirm('全局设置未保存，确认放弃？'))) close() }
  const submit = async () => {
    setBusy(true); setError('')
    try { await save({ type: 'global.save', config }); close() } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') } finally { setBusy(false) }
  }
  const saveSearchKey = async (value: string) => {
    setBusy(true); setError('')
    try { await save({ type: 'search.key', provider: searchProvider, key: value }); setSearchKey('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存搜索凭据失败') }
    finally { setBusy(false) }
  }
  const updateConnection = (id: string, changes: Partial<GlobalConnection>) => setConfig({ ...config, connections: config.connections.map((item) => item.id === id ? { ...item, ...changes } : item) })
  const updateBudget = (field: keyof RunBudget, value: string) => {
    const runBudget = { ...config.runBudget }
    if (value === '') delete runBudget[field]
    else runBudget[field] = field === 'requests' || field === 'calls' ? Number(value) : Math.round(Number(value) * 1000)
    const next = { ...config }
    if (Object.keys(runBudget).length) next.runBudget = runBudget
    else delete next.runBudget
    setConfig(next)
  }
  return <Dialog title="全局设置" onClose={cancel}>
    <p className="hint mb-3">作用范围：整个应用。会话只选择模型和人设。修改已使用的资源会影响后续请求，不改写历史消息和请求快照。</p>
    <div className="global-settings-tabs">{([['models', '模型配置'], ['connections', '模型连接与凭据'], ['search', '搜索服务'], ['personas', '用户人设'], ['budget', '运行预算'], ['appearance', '外观']] as const).map(([id, label]) => <Button key={id} disabled={busy || importing} className={tab === id ? '' : 'secondary-button'} onClick={() => {
      if (id === tab) return
      if (searchKey && !confirm('搜索 Key 尚未保存，确认放弃？')) return
      setSearchKey(''); setTab(id)
    }}>{label}</Button>)}</div>
    {error && <p role="alert" className="error-box">{error}</p>}
    <fieldset disabled={busy || importing} className="grid gap-4">
      {tab === 'search' && <>
        <p className="hint">Tavily 和 Exa 官方接口，可能产生费用。凭据供所有会话共用，搜索后端在 Web 模块中选择。不会自动切换服务，也不读取其他应用凭据。</p>
        <section className="editor-card">
          <strong>搜索服务凭据 · 独立保存</strong>
          <label className="mt-3">搜索服务<select value={searchProvider} onChange={(event) => { setSearchProvider(event.target.value as SearchProvider); setSearchKey('') }}><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
          <p className="hint my-2">{state.searchCredentials[searchProvider] ? '已加密保存，不回传明文' : '尚未配置'}</p>
          <label>搜索 API Key<input type="password" autoComplete="off" value={searchKey} onChange={(event) => setSearchKey(event.target.value)} /></label>
          <div className="mt-4 flex flex-wrap gap-2"><Button disabled={!searchKey.trim()} onClick={() => void saveSearchKey(searchKey)}>保存搜索 Key</Button><Button className="secondary-button" disabled={!state.searchCredentials[searchProvider]} onClick={() => { if (confirm('删除此搜索服务的 Key？')) void saveSearchKey('') }}>删除已保存 Key</Button></div>
        </section>
      </>}
      {tab === 'appearance' && <>
        <ImagePicker label="应用背景" value={config.appearance?.background ?? null} change={(background) => setConfig({ ...config, appearance: { background } })} importing={setImporting} />
        <p className="hint">作用于整个应用，同一张背景用于所有实体和会话。支持 PNG、JPEG、WebP，最大 16 MiB，导入副本最长边不超过 4096 像素。保存后生效，移除后恢复默认主题。</p>
        <p className="hint">图片会保存在应用数据目录，移动原文件不影响显示。背景经过浅色遮罩，消息和输入框保持实色。图片不会发送给模型。</p>
      </>}
      {tab === 'models' && <>
        <label>新会话默认模型<select value={config.defaultModelProfileId} onChange={(event) => setConfig({ ...config, defaultModelProfileId: event.target.value })}>{config.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        {config.models.map((model) => <section className="editor-card" key={model.id}>
          <label>模型配置名称<input value={model.name} onChange={(event) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, name: event.target.value } : item) })} /></label>
          <label className="mt-2">使用连接<select value={model.connectionId} onChange={(event) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, connectionId: event.target.value } : item) })}>{config.connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>
          <label className="mt-2">供应商模型 ID<input value={model.modelId} onChange={(event) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, modelId: event.target.value } : item) })} /></label>
          <label className="mt-2">最大输出 Token<input type="number" min={1} step={1} value={model.maxTokens} onChange={(event) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, maxTokens: Number(event.target.value) } : item) })} /></label>
          <label className="mt-2">Temperature（留空使用供应商默认）<input type="number" step="any" value={model.temperature ?? ''} onChange={(event) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, temperature: event.target.value === '' ? null : Number(event.target.value) } : item) })} /></label>
          <ModelCapabilitiesEditor value={model.capabilities} change={(capabilities) => setConfig({ ...config, models: config.models.map((item) => item.id === model.id ? { ...item, capabilities } : item) })} />
          <Button className="secondary-button mt-2" onClick={() => setConfig({ ...config, models: config.models.filter((item) => item.id !== model.id) })}>删除模型配置</Button>
        </section>)}
        <Button className="secondary-button" disabled={!config.connections.length} onClick={() => setConfig({ ...config, models: [...config.models, { id: crypto.randomUUID(), name: '新模型配置', connectionId: config.connections[0].id, modelId: '', maxTokens: 1024, temperature: null }] })}>添加模型配置</Button>
      </>}
      {tab === 'connections' && <>
        <p className="hint">连接地址与服务类型在创建后固定。需要更换地址时新建连接，避免将已有 Key 发给其他服务。</p>
        {config.connections.map((connection) => {
          const existing = state.global.connections.some((item) => item.id === connection.id)
          return <section className="editor-card" key={connection.id}>
            <label>连接名称<input value={connection.name} onChange={(event) => updateConnection(connection.id, { name: event.target.value })} /></label>
            <label className="mt-2">接入方式<select disabled={existing} value={connection.kind} onChange={(event) => setConfig({ ...config, connections: config.connections.map((item) => item.id !== connection.id ? item : event.target.value === 'anthropic' ? { id: item.id, name: item.name, kind: 'anthropic' } : { id: item.id, name: item.name, kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }) })}><option value="anthropic">Anthropic</option><option value="openai-compatible">OpenAI 兼容接口</option></select></label>
            {connection.kind === 'openai-compatible' && <>
              <label className="mt-2">接口地址<input disabled={existing} value={connection.baseUrl ?? ''} onChange={(event) => updateConnection(connection.id, { baseUrl: event.target.value })} /></label>
              <label className="check-label mt-2"><input type="checkbox" checked={connection.authMode === 'none'} onChange={(event) => updateConnection(connection.id, { authMode: event.target.checked ? 'none' : 'api-key' })} />此接口不需要 API Key</label>
              <label className="check-label mt-2"><input type="checkbox" checked={connection.allowInsecureHttp === true} onChange={(event) => updateConnection(connection.id, { allowInsecureHttp: event.target.checked })} />明确允许远程 HTTP（未加密传输）</label>
            </>}
            <Button className="secondary-button mt-2" onClick={() => setConfig({ ...config, connections: config.connections.filter((item) => item.id !== connection.id) })}>删除连接</Button>
          </section>
        })}
        <Button className="secondary-button" onClick={() => setConfig({ ...config, connections: [...config.connections, { id: crypto.randomUUID(), name: '新连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }] })}>添加连接</Button>
        <section className="editor-card"><strong>全局连接凭据 · 独立保存</strong><p className="hint">新连接请先保存全局设置。Key 不写入配置 JSON，也不回传明文。</p>
          <label>凭据所属连接<select value={keyConnection} onChange={(event) => { setKeyConnection(event.target.value); setKey('') }}>{state.global.connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>
          <p className="hint">{state.connectionCredentials[keyConnection] ? '已保存加密凭据' : '尚未保存凭据'}</p>
          <label>API Key<input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} /></label>
          <div className="mt-2 flex gap-2">{[false, true].map((remove) => <Button key={String(remove)} className="secondary-button" disabled={!remove && !key.trim()} onClick={() => {
            if (remove && !confirm('删除此全局连接的 Key？关联会话将无法使用该凭据。')) return
            setBusy(true); setError(''); void save({ type: 'connection.key', connectionId: keyConnection, key: remove ? '' : key.trim() }).then(() => setKey('')).catch((cause) => setError(cause instanceof Error ? cause.message : '保存失败')).finally(() => setBusy(false))
          }}>{remove ? '删除凭据' : '保存凭据'}</Button>)}</div>
        </section>
      </>}
      {tab === 'personas' && <>
        <label>新会话默认用户人设<select value={config.defaultUserPersonaId ?? ''} onChange={(event) => setConfig({ ...config, defaultUserPersonaId: event.target.value || null })}><option value="">不选择</option>{config.personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}</select></label>
        {config.personas.map((persona) => <section className="editor-card" key={persona.id}>
          <label>用户称呼<input value={persona.name} onChange={(event) => setConfig({ ...config, personas: config.personas.map((item) => item.id === persona.id ? { ...item, name: event.target.value } : item) })} /></label>
          <label className="mt-2">用户身份与背景<textarea value={persona.description} onChange={(event) => setConfig({ ...config, personas: config.personas.map((item) => item.id === persona.id ? { ...item, description: event.target.value } : item) })} /></label>
          <Button className="secondary-button mt-2" onClick={() => setConfig({ ...config, personas: config.personas.filter((item) => item.id !== persona.id) })}>删除用户人设</Button>
        </section>)}
        <Button className="secondary-button" onClick={() => setConfig({ ...config, personas: [...config.personas, { id: crypto.randomUUID(), name: '新人设', description: '' }] })}>添加用户人设</Button>
      </>}
      {tab === 'budget' && <>
        <p className="hint">每次运行独立计数，默认不限制总量。每项留空即不限制，长任务可能持续产生费用，可随时停止。保存后仅影响新启动的运行。</p>
        <label>模型请求上限（次）<input type="number" min={1} step={1} placeholder="不限制" value={config.runBudget?.requests ?? ''} onChange={(event) => updateBudget('requests', event.target.value)} /></label>
        <label>工具调用上限（次）<input type="number" min={1} step={1} placeholder="不限制" value={config.runBudget?.calls ?? ''} onChange={(event) => updateBudget('calls', event.target.value)} /></label>
        <label>运行时间上限（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.milliseconds === undefined ? '' : config.runBudget.milliseconds / 1000} onChange={(event) => updateBudget('milliseconds', event.target.value)} /></label>
        <p className="hint">模型请求包含工具执行后的继续请求。工具调用按进入处理计数，包含拒绝、失败或取消的调用，批量调用逐个计数。运行时间包含等待授权。</p>
        <p className="hint">启用任意预算后，每次模型请求都会附带上限和当前用量。时间仅为请求发出时的快照。超限会报告具体原因，已发生的工具操作不会回滚。</p>
        <label>单次模型请求超时（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.requestMilliseconds === undefined ? '' : config.runBudget.requestMilliseconds / 1000} onChange={(event) => updateBudget('requestMilliseconds', event.target.value)} /></label>
        <label>单工具执行超时（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.toolMilliseconds === undefined ? '' : config.runBudget.toolMilliseconds / 1000} onChange={(event) => updateBudget('toolMilliseconds', event.target.value)} /></label>
        <p className="hint">两项超时也默认关闭，留空即不限制。模型请求超时包含等待响应和流式输出，每次请求重新计时。工具执行超时从实际执行开始，不包含等待授权。手动停止和已配置的总运行预算仍有效。</p>
        <p className="hint">不设置超时可能一直等待，可手动停止。远端服务或网络仍可能自行断开连接。</p>
      </>}
      {tab === 'search'
        ? <div className="flex justify-end"><Button className="secondary-button" onClick={cancel}>关闭</Button></div>
        : <>
          <p className="hint">被会话引用的模型或人设不能直接删除，请先调整相关会话。默认选择只用于之后创建的会话。</p>
          <div className="flex justify-end gap-2"><Button className="secondary-button" onClick={cancel}>取消</Button><Button onClick={() => void submit()}>保存全局设置</Button></div>
        </>}
    </fieldset>
  </Dialog>
}
