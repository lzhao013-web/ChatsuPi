import { ResourceAdd, ResourceEditor, ResourceItem, ResourceRemove } from '../components/ui/settings'
import { useState } from 'react'
import { Copy, Plus, Search } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { connectionProvider, privateTokenizerBase, type GlobalConfiguration, type GlobalConnection, type GlobalModelProfile } from '@chatsupi/core/configuration'
import { thinkingCapabilityForControl, unknownModelOutputTokens, type AvailableModel, type ThinkingLevel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ModelCapabilitiesEditor } from './ModelCapabilitiesEditor'
import { RemoveConnectionDialog } from './RemoveConnectionDialog'
import { ModelOptions } from './ModelOptions'
import { outputTokenPresets, type useModelOutputDefaults } from './model-output-defaults'
import { thinkingLevelLabel } from './thinking'
import { ModelThinkingSettings } from './ModelThinkingSettings'

function withConnectionKind(connection: GlobalConnection, kind: GlobalConnection['kind']): GlobalConnection {
  const { id, name, proxyUrl } = connection
  const fields = { id, name, proxyUrl }
  if (kind === 'openai-compatible') return { ...fields, kind, baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }
  if (kind === 'google-vertex') return { ...fields, kind, vertex: { mode: 'express' } }
  return { ...fields, kind }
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

const outputOptions = outputTokenPresets.map((value) => <option key={value} value={value}>{value / 1024}K</option>)

export function ProviderModels({ state, config, outputs, keys, changeKey, save, act, loginChatGpt, showConnection, initialConnectionId }: {
  state: ChatState; config: GlobalConfiguration; outputs: ReturnType<typeof useModelOutputDefaults>
  keys: Record<string, string>; changeKey: (id: string, key: string) => void
  loginChatGpt: (id: string) => void
  save: (command: ChatCommand) => Promise<void>; act: (action: () => Promise<void>) => Promise<void>; showConnection?: boolean; initialConnectionId?: string
}) {
  const [selected, setSelected] = useState(() => (initialConnectionId && config.connections.some((item) => item.id === initialConnectionId) ? initialConnectionId : undefined)
    ?? config.models.find((model) => model.id === state.session?.settings.modelProfileId)?.connectionId
    ?? config.models.find((model) => model.id === config.defaultModelProfileId)!.connectionId)
  const [catalog, setCatalog] = useState<{ connectionId: string; models: AvailableModel[] } | null>(null)
  const [query, setQuery] = useState(''), [modelFilter, setModelFilter] = useState(''), [checked, setChecked] = useState<string[]>([]), [fetching, setFetching] = useState(false)
  const [openParameters, setOpenParameters] = useState<Record<string, boolean>>({})
  const [batchOutput, setBatchOutput] = useState(unknownModelOutputTokens)
  const { ask, confirmDialog } = useConfirm()
  const { change } = outputs
  const connection = config.connections.find((item) => item.id === selected)
  const saved = state.global.connections.find((item) => item.id === selected)
  const connectionDirty = !saved || JSON.stringify(saved) !== JSON.stringify(connection)
  const vertex = connection?.vertex
  const usesAdc = vertex?.mode === 'adc'
  const subscription = connection?.kind === 'chatgpt-subscription'
  const signedIn = state.connectionCredentials[selected] === true
  const go = connection?.kind === 'opencode-go'
  const localCatalog = subscription || !!vertex
  const usesApiKey = connection?.authMode !== 'none' && !usesAdc && !subscription
  const models = config.models.filter((model) => model.connectionId === selected)
  const filterWords = modelFilter.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const visibleModels = filterWords.length
    ? models.filter((model) => filterWords.every((word) => `${model.name} ${model.modelId}`.toLocaleLowerCase().includes(word)))
    : models
  const known = new Set(models.map((model) => model.modelId))
  const available = catalog?.connectionId === selected ? catalog.models : null
  const filtered = available?.filter((model) => `${model.name} ${model.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const checkedIds = new Set(checked)
  const selectedModels = available?.filter((model) => checkedIds.has(model.id) && !known.has(model.id)) ?? []
  const hasUnknownOutput = selectedModels.some((model) => outputs.isUnknown({ connectionId: selected, modelId: model.id }))
  const choose = (id: string) => { setSelected(id); setCatalog(null); setChecked([]); setQuery(''); setModelFilter(''); setBatchOutput(unknownModelOutputTokens) }
  const updateConnection = (changes: Partial<GlobalConnection>) => change({ ...config, connections: config.connections.map((item) => item.id === selected ? { ...item, ...changes } : item) })
  const updateModel = (id: string, changes: Partial<GlobalModelProfile>) => change({ ...config, models: config.models.map((model) => model.id === id ? { ...model, ...changes } : model) })
  const removeModel = (id: string) => change({
    ...config,
    models: config.models.filter((item) => item.id !== id),
    ...(config.modelPicker && { modelPicker: config.modelPicker.filter((item) => item.modelProfileId !== id) }),
  })
  const addModels = (items: AvailableModel[], unknownTokens?: number) => act(async () => {
    await outputs.addModels(items, selected, unknownTokens)
    setChecked([])
  })
  const fetchModels = async () => {
    setFetching(true)
    try {
      await act(async () => {
        const models = await window.chatsupiChat.connectionModels(selected)
        await outputs.loadLimits(go)
        setCatalog({ connectionId: selected, models }); setChecked([]); setQuery('')
      })
    } finally { setFetching(false) }
  }
  const addConnection = () => {
    const id = crypto.randomUUID()
    change({ ...config, connections: [...config.connections, { id, name: '新连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }] })
    choose(id)
  }
  const [removingConnection, setRemovingConnection] = useState(false)
  const lastModelConnection = models.length === config.models.length
  const connectionStatus = connectionDirty
    ? { text: '未保存', tone: 'is-accent' }
    : subscription ? signedIn ? { text: '已连接 ChatGPT', tone: 'is-success' } : { text: '未登录', tone: 'is-warning' }
    : usesAdc ? { text: '使用本机 ADC', tone: 'is-muted' }
    : connection?.authMode === 'none'
      ? { text: '无需鉴权', tone: 'is-muted' }
      : state.connectionCredentials[selected]
        ? { text: 'Key 已保存', tone: 'is-success' }
        : { text: '未配置 Key', tone: 'is-warning' }
  return <>
    <label>新会话默认模型<select value={config.defaultModelProfileId} onChange={(event) => change({ ...config, defaultModelProfileId: event.target.value })}><ModelOptions config={config} /></select></label>
    <ResourceEditor label="模型提供方" items={config.connections.map((item) => <ResourceItem key={item.id} aria-pressed={selected === item.id} onClick={() => choose(item.id)}>
          <strong>{item.name || '未命名连接'}</strong><small>{config.models.filter((model) => model.connectionId === item.id).length} 个模型配置</small>
        </ResourceItem>)} actions={<ResourceAdd onClick={addConnection}>添加连接</ResourceAdd>}>
      {connection && <div className="provider-editor" key={connection.id}>
        <header className="provider-heading"><div className="flex flex-wrap items-center justify-between gap-2"><h3>{connection.name || '新连接'}</h3>
          <ResourceRemove disabled={lastModelConnection} aria-describedby={lastModelConnection ? 'last-model-connection' : undefined} onClick={() => setRemovingConnection(true)}>删除连接</ResourceRemove>
        </div><p className="hint">{connection.kind === 'anthropic' ? 'Anthropic 官方接口' : connection.kind === 'google-gemini' ? 'Google Gemini 官方接口' : vertex ? 'Google Cloud Vertex AI' : subscription ? 'ChatGPT 订阅 · OpenAI Responses' : go ? 'OpenCode Go' : connection.baseUrl}</p>
          {lastModelConnection && <p id="last-model-connection" className="hint">要删除此连接，请先在其他连接下添加至少一个模型。</p>}
        </header>
        <details className="provider-connection" open={showConnection || !saved || (subscription && !signedIn)}>
          <summary className="provider-connection-summary">
            <span>连接与凭据</span>
            <span className={`ui-pill ${connectionStatus.tone}`}>{connectionStatus.text}</span>
          </summary>
          <div className="grid gap-3 pt-3">
            <div className="settings-field-grid">
              <label>连接名称<input value={connection.name} onChange={(event) => updateConnection({ name: event.target.value })} /></label>
              <label>接入方式<select className="settings-choice" disabled={!!saved || (subscription && models.length > 0)} value={connection.kind} onChange={(event) => {
                const kind = event.target.value as GlobalConnection['kind']
                if (kind === 'chatgpt-subscription') changeKey(selected, '')
                change({ ...config, connections: config.connections.map((item) => item.id === selected ? withConnectionKind(item, kind) : item) })
              }}><option value="chatgpt-subscription" disabled={!subscription && models.length > 0}>ChatGPT 订阅</option><option value="opencode-go">OpenCode Go</option><option value="anthropic">Anthropic</option><option value="google-gemini">Google Gemini</option><option value="google-vertex">Vertex AI</option><option value="openai-compatible">OpenAI 兼容接口</option></select></label>
            </div>
            {connection.kind === 'openai-compatible' && <>
              <label>接口地址<input disabled={!!saved} value={connection.baseUrl ?? ''} onChange={(event) => updateConnection({ baseUrl: event.target.value })} /></label>
              <label className="check-label"><input type="checkbox" checked={connection.authMode === 'none'} onChange={(event) => { updateConnection({ authMode: event.target.checked ? 'none' : 'api-key' }); if (event.target.checked) changeKey(selected, '') }} />此接口不需要 API Key</label>
              <label className="check-label"><input type="checkbox" checked={connection.allowInsecureHttp === true} onChange={(event) => updateConnection({ allowInsecureHttp: event.target.checked })} />明确允许远程 HTTP（未加密传输）</label>
              {privateTokenizerBase(connection) && <div className="grid gap-1">
                <label className="check-label"><input type="checkbox" checked={connection.tokenizeWithService === true} aria-describedby="service-tokenizer-description" onChange={(event) => updateConnection({ tokenizeWithService: event.target.checked || undefined })} />使用该服务估算上下文</label>
                <p id="service-tokenizer-description" className="hint">启用后，应用会将参与上下文的文本（含预览中的未发送草稿）提交给此本机或私网服务的分词接口。服务无法计数时改用本地估算。</p>
              </div>}
            </>}
            {vertex && <>
              <label>Vertex AI 鉴权方式<select className="settings-choice" disabled={!!saved} value={vertex.mode} onChange={(event) => {
                const mode = event.target.value
                updateConnection({ vertex: mode === 'adc' ? { mode, project: '', location: 'global' } : { mode: 'express' } })
                if (mode === 'adc') changeKey(selected, '')
              }}>
                <option value="express">Express API Key</option>
                <option value="adc">应用默认凭据（ADC）</option>
              </select></label>
              {vertex.mode === 'adc' && <>
                <div className="settings-field-grid">
                  <label>Google Cloud 项目 ID<input disabled={!!saved} value={vertex.project} onChange={(event) => updateConnection({ vertex: { ...vertex, project: event.target.value.trim() } })} /></label>
                  <VertexLocationField value={vertex.location} change={(location) => updateConnection({ vertex: { ...vertex, location } })} />
                </div>
                <p className="hint">区域可随时修改，保存后用于该连接的下一次请求。请按模型与项目的实际可用区域选择。</p>
                <p className="hint">请先在本机配置 ADC，例如运行 <code>gcloud auth application-default login</code>。应用不保存 ADC 或访问令牌。</p>
              </>}
            </>}
            {subscription ? <>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant={signedIn ? 'secondary' : 'primary'} disabled={!saved} onClick={() => loginChatGpt(selected)}>{signedIn ? '重新登录 ChatGPT' : '登录 ChatGPT'}</Button>
                {signedIn && <Button type="button" variant="secondary" onClick={() => void (async () => {
                  if (await ask({ title: '断开 ChatGPT 连接？', description: '将删除这条连接的本机登录凭据，模型配置和聊天记录会保留。', confirmLabel: '断开连接' })) {
                    await act(() => save({ type: 'connection.chatgpt', connectionId: selected, action: 'disconnect' }))
                  }
                })()}>断开连接</Button>}
              </div>
              <p className="hint">{saved ? '在系统浏览器中授权。此连接使用账户的 ChatGPT 订阅额度，本机加密保存登录凭据。' : '先点击“保存并继续”，再登录 ChatGPT。'}</p>
            </> : <p className="hint">{vertex ? '已保存连接的接入方式、鉴权方式和项目固定。更换时请新建连接。' : '已保存连接的地址与接入方式固定。更换地址请新建连接。'}</p>}
            <div className="grid gap-1">
              <label>请求代理<input value={connection.proxyUrl ?? ''} spellCheck={false} autoComplete="off" placeholder="http://127.0.0.1:7890" onChange={(event) => updateConnection({ proxyUrl: event.target.value || undefined })} /></label>
              <p className="hint">留空使用默认网络。仅支持无账号密码的 HTTP(S) 代理。{usesAdc ? '此设置不影响 ADC 获取或刷新令牌。' : subscription ? '此设置只用于模型请求，不用于 ChatGPT 登录或刷新凭据。' : ''}</p>
            </div>
            {usesApiKey && <>
              <label>API Key<input type="password" autoComplete="off" value={keys[selected] ?? ''} onChange={(event) => changeKey(selected, event.target.value)} /></label>
              <div className="flex flex-wrap gap-2">
                <Button className="secondary-button" disabled={connectionDirty || !keys[selected]?.trim()} onClick={() => void act(async () => { await save({ type: 'connection.key', connectionId: selected, key: keys[selected].trim() }); changeKey(selected, '') })}>保存凭据</Button>
                <Button type="button" variant="secondary" disabled={!saved || !state.connectionCredentials[selected]} onClick={() => void (async () => {
                  if (await ask({
                    title: '删除连接凭据？',
                    description: `确定删除“${connection.name || '当前连接'}”的 API Key 吗？`,
                    impact: '关联会话将无法继续使用该凭据，直至重新保存。',
                    confirmLabel: '删除凭据',
                    destructiveIcon: true,
                  })) await act(async () => { await save({ type: 'connection.key', connectionId: selected, key: '' }); changeKey(selected, '') })
                })()}>删除凭据</Button>
              </div>
              <p className="hint">{connection.kind === 'google-gemini' && '使用 Google AI Studio 创建的 Gemini API Key。'}{vertex?.mode === 'express' && '使用 Google Cloud Vertex AI Express API Key，不使用 AI Studio Key。'}凭据独立加密保存，同一连接下的模型共用。Key 不写入配置 JSON。</p>
            </>}
          </div>
        </details>
        <div className="provider-model-actions">
          <h4>模型配置 <span>{models.length}</span></h4>
          {!go && <Button className="secondary-button" onClick={() => void addModels([{ id: '', name: '新模型配置' }])}><Plus size={13} aria-hidden="true" />手动添加模型</Button>}
          <Button className="secondary-button" disabled={fetching || connectionDirty || (!localCatalog && !go && (!!keys[selected]?.trim() || (usesApiKey && !state.connectionCredentials[selected])))} onClick={() => void fetchModels()}>{fetching ? '正在读取…' : localCatalog ? '查看内置模型' : '获取模型列表'}</Button>
        </div>
        {go ? <p className="hint mb-3">{connectionDirty ? '先保存连接，再获取模型列表。' : '从 OpenCode Go 获取公开模型，不验证当前账户的模型权限。'}</p> : subscription ? <p className="hint mb-3">内置目录不验证当前 ChatGPT 账户有权使用哪些模型。</p> : vertex ? <p className="hint mb-3">{vertex.mode === 'express' ? '内置目录不验证 Express 模式是否开放该模型。' : '内置目录不验证模型在当前项目和区域的可用性或权限。'}</p> : <>
          {connectionDirty && <p className="hint mb-3">可填写 Key 后点击“保存并继续”，再获取模型列表。</p>}
          {!connectionDirty && keys[selected]?.trim() && <p className="hint mb-3">先保存凭据，再获取模型列表。</p>}
        </>}
        {available && <section className="available-models" aria-label="可用模型">
          <label>筛选可用模型<input type="search" value={query} placeholder="模型名称或 ID" onChange={(event) => setQuery(event.target.value)} /></label>
          <div className="available-model-list">{filtered!.map((model) => <label className="check-label" key={model.id}>
            <input type="checkbox" disabled={known.has(model.id)} checked={known.has(model.id) || checkedIds.has(model.id)} onChange={(event) => setChecked(event.target.checked ? [...checked, model.id] : checked.filter((id) => id !== model.id))} />
            <span><strong>{model.name}</strong>{model.name !== model.id && <span>{model.id}</span>}</span>{known.has(model.id) && <small>已添加</small>}
          </label>)}</div>
          {!filtered!.length && <p className="hint py-3">{available.length ? '没有匹配的模型。' : '接口未返回可用模型，可手动添加模型 ID。'}</p>}
          <div className="available-model-footer">
            <button type="button" className="text-button" disabled={!filtered!.some((model) => !known.has(model.id))} onClick={() => setChecked([...new Set([...checked, ...filtered!.filter((model) => !known.has(model.id)).map((model) => model.id)])])}>全选筛选结果</button>
            <div className="available-model-import">
              {hasUnknownOutput && <label className="available-model-output">
                上限未知时
                <select aria-label="上限未知时的最大输出" value={batchOutput} onChange={(event) => setBatchOutput(Number(event.target.value))}>{outputOptions}</select>
              </label>}
              <Button type="button" className="available-model-add" disabled={!selectedModels.length} onClick={() => void addModels(selectedModels, hasUnknownOutput ? batchOutput : undefined)}>添加所选模型{selectedModels.length ? ` (${selectedModels.length})` : ''}</Button>
            </div>
          </div>
        </section>}
        {(models.length >= 6 || modelFilter.length > 0) && <label className="ui-search settings-inline-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="筛选已配模型" placeholder="按名称或模型 ID 筛选已配模型…" value={modelFilter} onChange={(event) => setModelFilter(event.target.value)} />
        </label>}
        <div className="provider-model-list">{visibleModels.map((model) => {
          const savedModel = state.global.models.find((item) => item.id === model.id)
          const savedConnection = savedModel ? state.global.connections.find((item) => item.id === savedModel.connectionId) : undefined
          const matchesSavedTarget = !!savedModel && savedModel.modelId === model.modelId && savedModel.connectionId === model.connectionId
            && savedConnection?.kind === connection.kind && savedConnection?.baseUrl === connection.baseUrl
          const manualControl = model.capabilities?.thinkingControl
          const thinkingMode = manualControl === undefined
            ? (matchesSavedTarget && savedModel.capabilities?.thinkingControl === undefined ? state.modelThinking[model.id]?.mode : undefined)
            : thinkingCapabilityForControl(manualControl).mode
          const updateThinking = (level: ThinkingLevel | undefined) => {
            const next = { ...model }
            if (level === undefined) delete next.thinkingLevel
            else next.thinkingLevel = level
            change({ ...config, models: config.models.map((item) => item.id === model.id ? next : item) })
          }
          const paramSummary = [
            ...(subscription ? ['输出上限与 Temperature 由服务端决定'] : [
              `${model.maxTokens} Token`, model.temperature === null ? 'Temp 默认' : `Temp ${model.temperature}`,
            ]),
            ...(model.requestMode === 'non-streaming' ? ['非流式'] : []),
            ...(model.thinkingLevel ? [`思考：${thinkingLevelLabel(model.thinkingLevel, thinkingMode)}`] : []),
          ].join(' · ')
          return <section className="model-profile" key={model.id} aria-label={`模型配置 ${model.name}`}>
          <div className="model-profile-fields">
            <label>模型配置名称<input value={model.name} onChange={(event) => updateModel(model.id, { name: event.target.value })} /></label>
            <label>供应商模型 ID<input readOnly={go} value={model.modelId} onChange={(event) => updateModel(model.id, { modelId: event.target.value })} /></label>
          </div>
          <details className="model-parameters" open={openParameters[model.id] === true} onToggle={(event) => {
            const open = event.currentTarget.open
            setOpenParameters((current) => (current[model.id] === true) === open ? current : { ...current, [model.id]: open })
          }}>
            <summary className="model-parameters-head">
              <span>生成参数与模型能力</span>
              <span className="model-parameters-summary">{paramSummary}</span>
            </summary>
            <div className="grid gap-3 pt-3">
              {!subscription && <div className="settings-field-grid">
                <label>最大输出 Token<input type="number" min={1} step={1} value={model.maxTokens ?? ''} onChange={(event) => outputs.setMaxTokens(model.id, Number(event.target.value))} /></label>
                <label>Temperature（留空使用供应商默认）<input type="number" step="any" value={model.temperature ?? ''} onChange={(event) => updateModel(model.id, { temperature: event.target.value === '' ? null : Number(event.target.value) })} /></label>
              </div>}
              <div>
                <label>请求方式<select className="settings-choice" value={model.requestMode ?? 'streaming'}
                  onChange={(event) => updateModel(model.id, { requestMode: event.target.value === 'non-streaming' ? 'non-streaming' : undefined })}>
                  <option value="streaming">流式</option>
                  <option value="non-streaming">非流式</option>
                </select></label>
                <p className="hint">非流式会等接口返回完整响应。接口不支持时不会自动切回流式。</p>
              </div>
              {!savedModel && model.maxTokens !== null && outputs.isUnknown(model) && <label>最大输出 Token 快选<select className="settings-choice" value={outputTokenPresets.includes(model.maxTokens) ? model.maxTokens : ''} onChange={(event) => outputs.setMaxTokens(model.id, Number(event.target.value))}>
                <option value="" disabled>自定义</option>{outputOptions}
              </select></label>}
              {openParameters[model.id] && <ModelThinkingSettings provider={connectionProvider(connection, model.modelId)}
                capabilities={model.capabilities} level={model.thinkingLevel} temperature={model.temperature}
                changeCapabilities={(capabilities) => updateModel(model.id, { capabilities })} changeLevel={updateThinking} />}
              <ModelCapabilitiesEditor contextWindowOnly={subscription} value={model.capabilities} change={(capabilities) => updateModel(model.id, { capabilities })} />
              <label>使用连接<select value={model.connectionId} onChange={(event) => updateModel(model.id, { connectionId: event.target.value })}>{config.connections.map((item) => <option key={item.id} value={item.id} disabled={(item.kind === 'chatgpt-subscription') !== subscription}>{item.name}</option>)}</select></label>
              {config.connections.some((item) => (item.kind === 'chatgpt-subscription') !== subscription) && <p className="hint">在 ChatGPT 订阅和 API 接口之间切换时，请在目标连接下新建模型配置。</p>}
            </div>
          </details>
          <div className="model-profile-actions">
            {config.defaultModelProfileId === model.id && <span className="ui-pill is-accent">新会话默认</span>}
            <button type="button" className="text-button" onClick={() => change({ ...config, models: [...config.models, { ...structuredClone(model), id: crypto.randomUUID(), name: `${model.name.slice(0, 115)} 副本` }] })}><Copy size={12} aria-hidden="true" />复制配置</button>
            <ResourceRemove disabled={config.defaultModelProfileId === model.id} title={config.defaultModelProfileId === model.id ? '先更换新会话默认模型' : undefined} onClick={() => removeModel(model.id)}>删除模型配置</ResourceRemove>
          </div>
        </section>})}</div>
        {models.length > 0 && visibleModels.length === 0 && <p className="hint py-3">没有匹配的模型配置。<button type="button" className="text-button ml-1" onClick={() => setModelFilter('')}>清空筛选</button></p>}
        {!models.length && <p className="hint py-4">{go ? '此连接还没有模型，可从内置目录添加。' : '此连接还没有模型。获取列表批量添加，或手动填写模型 ID。'}</p>}
      </div>}
    </ResourceEditor>
    {removingConnection && connection && <RemoveConnectionDialog config={config} connection={connection} close={() => setRemovingConnection(false)} remove={next => {
      change(next); changeKey(connection.id, ''); choose(next.connections[0].id); setRemovingConnection(false)
    }} />}
    {confirmDialog}
  </>
}
