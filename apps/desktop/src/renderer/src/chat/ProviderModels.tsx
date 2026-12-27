import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove } from '../components/ui/settings'
import { ConnectionSetup, CredentialWarning, LocalAddresses, type useCredentialStorage } from './ConnectionSetup'
import { ApiKeyHint, ApiKeyInput, ChangeAddress, CompatibleAuth, ProxyField, VertexFields, withConnectionKind } from './ConnectionFields'
import { configuredModels, emptyModelsIssue, modelLabel, usesConnectionKey } from './model-readiness'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Plus, Search } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { privateTokenizerBase, type GlobalConfiguration, type GlobalConnection, type GlobalModelProfile } from '@chatsupi/core/configuration'
import { unknownModelOutputTokens, type AvailableModel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ModelCheck, useModelRequest } from './ModelCheck'
import { ModelProfileEditor } from './ModelProfileEditor'
import { RemoveConnectionDialog } from './RemoveConnectionDialog'
import { outputTokenPresets, type useModelOutputDefaults } from './model-output-defaults'
import './provider-models.css'

const outputOptions = outputTokenPresets.map((value) => <option key={value} value={value}>{value / 1024}K</option>)

export function ProviderModels({ state, config, outputs, storage, storageBlocked, keys, changeKey, save, act, loginChatGpt, requestList, clearRequest, showConnection, initialConnectionId }: {
  state: ChatState; config: GlobalConfiguration; outputs: ReturnType<typeof useModelOutputDefaults>
  storage: ReturnType<typeof useCredentialStorage>; storageBlocked: boolean
  keys: Record<string, string>; changeKey: (id: string, key: string) => void
  loginChatGpt: (id: string) => void
  save: (command: ChatCommand) => Promise<void>; act: (action: () => Promise<void>) => Promise<void>; requestList: string; clearRequest: () => void; showConnection?: boolean; initialConnectionId?: string
}) {
  const [selected, setSelected] = useState(() => (initialConnectionId && config.connections.some((item) => item.id === initialConnectionId) ? initialConnectionId : undefined)
    ?? '')
  const [browsing, setBrowsing] = useState(!selected)
  const [catalog, setCatalog] = useState<{ connectionId: string; models: AvailableModel[] } | null>(null)
  const [query, setQuery] = useState(''), [modelFilter, setModelFilter] = useState(''), [checked, setChecked] = useState<string[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState<boolean | undefined>(showConnection || undefined)
  const editor = useRef<HTMLDivElement>(null)
  const [batchOutput, setBatchOutput] = useState(unknownModelOutputTokens)
  const { ask, confirmDialog } = useConfirm()
  const { change } = outputs
  const connection = config.connections.find((item) => item.id === selected)
  const saved = state.global.connections.find((item) => item.id === selected)
  const connectionDirty = !saved || JSON.stringify(saved) !== JSON.stringify(connection)
  const vertex = connection?.vertex
  const subscription = connection?.kind === 'chatgpt-subscription'
  const loginNeedsSave = !saved || saved.proxyUrl !== connection?.proxyUrl?.trim()
  const signedIn = state.connectionCredentials[selected] === true
  const go = connection?.kind === 'opencode-go'
  const localCatalog = subscription || !!vertex
  const usesApiKey = connection && usesConnectionKey(connection)
  const models = config.models.filter((model) => model.connectionId === selected)
  const movingModels = !saved && models.some(model => state.global.models.some(original => original.id === model.id))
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
  useLayoutEffect(() => {
    editor.current?.closest('.settings-content')?.scrollTo(0, 0)
  }, [selected])
  const choose = (id: string) => {
    setBrowsing(false); setEditing(undefined); setSelected(id); setCatalog(null); setChecked([]); setQuery(''); setModelFilter(''); setBatchOutput(unknownModelOutputTokens)
  }
  const updateConnection = (changes: Partial<GlobalConnection>) => change({ ...config, connections: config.connections.map((item) => item.id === selected ? { ...item, ...changes } : item) })
  const setAddress = (baseUrl: string) => {
    if (baseUrl === connection?.baseUrl) return
    changeKey(selected, '')
    updateConnection({ baseUrl, authMode: 'api-key', allowInsecureHttp: false, tokenizeWithService: undefined })
  }
  const removeModel = (id: string) => change({
    ...config,
    models: config.models.filter((item) => item.id !== id),
    defaultModelProfileId: config.defaultModelProfileId === id ? '' : config.defaultModelProfileId,
    ...(config.modelPicker && { modelPicker: config.modelPicker.filter((item) => item.modelProfileId !== id) }),
  })
  const addModels = (items: AvailableModel[], unknownTokens?: number) => act(async () => {
    const added = await outputs.addModels(items, selected, unknownTokens)
    if (added.length === 1 && !added[0].modelId) setExpanded(current => ({ ...current, [added[0].id]: true }))
    setModelFilter(''); setChecked([])
  })
  const copyModel = (model: GlobalModelProfile) => {
    const copy = { ...structuredClone(model), id: crypto.randomUUID(), name: model.name.slice(0, 115) + ' 副本' }
    change({ ...config, models: [...config.models, copy] })
    setExpanded(current => ({ ...current, [copy.id]: true }))
    setModelFilter('')
  }
  const list = useModelRequest(JSON.stringify([browsing, connection, state.global.revision, !!keys[selected]]))
  const fetchModels = () => list.run(async id => {
    const models = await window.chatsupiChat.connectionModels(selected, id)
    await outputs.loadLimits(go)
    return models
  }, models => { setCatalog({ connectionId: selected, models }); setChecked([]); setQuery('') })
  const addConnection = (name = '新连接', kind: GlobalConnection['kind'] = 'openai-compatible', address?: string) => {
    const id = crypto.randomUUID()
    const draft = withConnectionKind({ id, name, kind }, kind)
    if (address !== undefined) draft.baseUrl = address
    change({ ...config, connections: [...config.connections, draft] })
    choose(id)
  }
  const [removingConnection, setRemovingConnection] = useState(false)
  const removalIssue = models.length > 0 && models.length === config.models.length ? emptyModelsIssue(state, config) : undefined
  const replaceAddress = (next: GlobalConnection) => {
    changeKey(selected, '')
    change({ ...config,
      connections: config.connections.map(item => item.id === selected ? next : item),
      models: config.models.map(model => model.connectionId === selected ? { ...model, connectionId: next.id } : model),
    })
    choose(next.id)
  }
  const showFields = !saved || (editing ?? ((subscription || usesApiKey) && !signedIn))
  const needsSecret = !localCatalog && !go && usesApiKey && !signedIn
  const tokenizerAvailable = connection && privateTokenizerBase(connection)
  const keyPending = !!keys[selected]?.trim()
  const saveKeyBeforeFetch = needsSecret || (!localCatalog && !go && keyPending)
  useEffect(() => {
    if (!requestList) return
    clearRequest()
    if (requestList === selected && !browsing && !connectionDirty && !saveKeyBeforeFetch) void fetchModels()
  }, [requestList])
  const manual = () => void addModels([{ id: '', name: '新模型配置' }])
  const status = (item: GlobalConnection) => {
    if (keys[item.id]?.trim()) return { text: '凭据待保存', tone: 'is-accent' }
    if (JSON.stringify(state.global.connections.find(c => c.id === item.id)) !== JSON.stringify(item)) return { text: '未保存', tone: 'is-accent' }
    if (item.vertex?.mode === 'adc') return { text: '使用本机 ADC', tone: 'is-muted' }
    if (item.authMode === 'none') return { text: '无需鉴权', tone: 'is-muted' }
    const chatGpt = item.kind === 'chatgpt-subscription'
    return state.connectionCredentials[item.id]
      ? { text: chatGpt ? '已连接 ChatGPT' : 'Key 已保存', tone: 'is-success' }
      : { text: chatGpt ? '未登录' : '未配置 Key', tone: 'is-warning' }
  }
  const connectionStatus = connection && status(connection)
  const readyModels = configuredModels(config, state.connectionCredentials)
  const defaultReady = readyModels.some(model => model.id === config.defaultModelProfileId)
  const firstModel = !state.global.defaultModelProfileId && config.models.length === 1 ? config.models[0] : undefined
  return <>
    {browsing && !defaultReady && readyModels.length > 0 && <section className="connection-setup">
      <h3>请选择新会话默认模型</h3>
      <p className="hint">在上方选择模型，或点下面的推荐项。保存后只对新会话生效。</p>
      {readyModels.slice(0, 3).map(model => <Button key={model.id} variant="tinted" onClick={() => change({ ...config, defaultModelProfileId: model.id })}><span className="truncate">{modelLabel(config, model)}</span></Button>)}
    </section>}
    {browsing && !defaultReady && !readyModels.length && <ConnectionSetup add={addConnection} />}
    {(config.connections.length > 0 || !browsing) && <ResourceBrowser label="连接列表" library="连接列表" back={browsing ? undefined : () => setBrowsing(true)}
      items={config.connections.map(item => {
        const profiles = config.models.filter(model => model.connectionId === item.id)
        return <ResourceLink key={item.id} onClick={() => choose(item.id)}>
          <strong>{item.name || '未命名连接'}{profiles.some(model => model.id === config.defaultModelProfileId) && <span className="ui-pill is-accent ml-2">新会话默认</span>}</strong>
          <small>{profiles.length} 个模型 · {status(item).text}{item.baseUrl && ` · ${item.baseUrl}`}</small>
        </ResourceLink>
      })} actions={<>
        <select aria-label="选择连接" className="connection-select" value={browsing ? '' : selected} onChange={event => choose(event.target.value)}>
          <option value="" disabled>选择连接</option>
          {config.connections.map(item => <option key={item.id} value={item.id}>{item.name || '未命名连接'}</option>)}
        </select>
        <ResourceAdd onClick={() => addConnection()}>添加连接</ResourceAdd>
      </>}>
      {!browsing && connection && <div className="provider-editor" ref={editor} key={connection.id}>
        <header className="provider-heading">
          <div className="connection-title">
            <h3>{saved ? connection.name || '未命名连接' : movingModels ? '更换地址' : '添加连接'}</h3>
            {saved && connectionStatus && <span className={'connection-status ' + connectionStatus.tone}>{connectionStatus.text}</span>}
          </div>
          {!saved && !movingModels && <button type="button" className="text-button" disabled={!!removalIssue} onClick={() => setRemovingConnection(true)}>移除此草稿</button>}
          {saved && <>
            <Button type="button" variant="quiet" size="sm" className="connection-toggle" aria-expanded={showFields} onClick={() => setEditing(!showFields)}>
              <ChevronRight size={16} aria-hidden="true" />连接与凭据
            </Button>
            <p className="hint">{connection.kind === 'anthropic' ? 'Anthropic 官方接口' : connection.kind === 'google-gemini' ? 'Google Gemini 官方接口' : vertex ? 'Google Cloud Vertex AI' : subscription ? 'ChatGPT 订阅 · OpenAI Responses' : go ? 'OpenCode Go' : `OpenAI 兼容接口 · ${connection.baseUrl}`}</p>
          </>}
        </header>
        <div className="connection-fields" hidden={!showFields}>
          <div className={saved || movingModels ? 'connection-name' : 'settings-field-grid'}>
            <label>连接名称<input value={connection.name} onChange={(event) => updateConnection({ name: event.target.value })} /></label>
            {!saved && !movingModels && <label>接入方式<select className="settings-choice" disabled={subscription && models.length > 0} value={connection.kind} onChange={(event) => {
              const kind = event.target.value as GlobalConnection['kind']
              changeKey(selected, '')
              change({ ...config, connections: config.connections.map((item) => item.id === selected ? withConnectionKind(item, kind) : item) })
            }}><option value="chatgpt-subscription" disabled={!subscription && models.length > 0}>ChatGPT 订阅</option><option value="opencode-go">OpenCode Go</option><option value="anthropic">Anthropic</option><option value="google-gemini">Google Gemini</option><option value="google-vertex">Vertex AI</option><option value="openai-compatible">OpenAI 兼容接口</option></select></label>}
          </div>
          {saved && !signedIn && usesApiKey && <p className="hint">此连接的接入方式固定。使用 ChatGPT 订阅或其他接口，请点「添加连接」。</p>}
          {connection.kind === 'openai-compatible' && <>
            {movingModels && <p className="hint break-all">新地址待保存 · {connection.baseUrl}</p>}
            {saved || movingModels ? <ChangeAddress connection={connection} models={models.length} replace={replaceAddress} /> : <>
              <LocalAddresses select={setAddress} />
              <label>接口地址<input value={connection.baseUrl ?? ''} onChange={event => setAddress(event.target.value)} /></label>
            </>}
            <CompatibleAuth connection={connection} updateConnection={updateConnection} clearKey={() => changeKey(selected, '')} />
          </>}
          {vertex && <VertexFields vertex={vertex} saved={!!saved} updateConnection={updateConnection} clearKey={() => changeKey(selected, '')} />}
          {showFields && (subscription || usesApiKey) && !storageBlocked && <CredentialWarning storage={storage} />}
          {subscription && <>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant={signedIn ? 'secondary' : 'tinted'} disabled={loginNeedsSave || !storage.ready} onClick={() => loginChatGpt(selected)}>{signedIn ? '重新登录 ChatGPT' : '登录 ChatGPT'}</Button>
              {signedIn && <Button type="button" variant="danger-soft" onClick={() => void (async () => {
                if (await ask({ title: '断开 ChatGPT 连接？', description: '将删除这条连接的本机登录凭据，模型配置和聊天记录会保留。', confirmLabel: '断开连接' })) {
                  await act(() => save({ type: 'connection.chatgpt', connectionId: selected, action: 'disconnect' }))
                }
              })()}>断开连接</Button>}
            </div>
            <p className="hint">{loginNeedsSave ? '先点击“保存并继续”，再登录 ChatGPT。' : '在系统浏览器中授权。此连接使用账户的 ChatGPT 订阅额度，本机加密保存登录凭据。'}</p>
          </>}
          {usesApiKey && <>
            <div className="settings-credential-row">
              <ApiKeyInput signedIn={signedIn} value={keys[selected] ?? ''} change={value => changeKey(selected, value)} />
              {saved && <Button type="button" variant="secondary" disabled={!storage.ready || connectionDirty || !keys[selected]?.trim()} onClick={() => void act(async () => {
                if (!await storage.check()) return
                await save({ type: 'connection.key', connectionId: selected, key: keys[selected].trim() })
                changeKey(selected, '')
              })}>保存凭据</Button>}
              {saved && signedIn && <Button type="button" variant="danger-quiet" onClick={() => void (async () => {
                if (await ask({
                  title: '删除连接凭据？',
                  description: `确定删除“${connection.name || '当前连接'}”的 API Key 吗？`,
                  impact: '关联会话将无法继续使用该凭据，直至重新保存。',
                  confirmLabel: '删除凭据',
                  destructiveIcon: true,
                })) await act(async () => { await save({ type: 'connection.key', connectionId: selected, key: '' }); changeKey(selected, '') })
              })()}>删除凭据</Button>}
            </div>
            <ApiKeyHint connection={connection} />
          </>}
          <details className="settings-disclosure settings-fold advanced-connection">
            <summary><span>高级连接设置</span><small>{[connection.proxyUrl && '已设置代理', tokenizerAvailable && connection.tokenizeWithService && '服务端计数'].filter(Boolean).join(' · ')}</small></summary>
            <ProxyField connection={connection} updateConnection={updateConnection} />
            {tokenizerAvailable && <div className="grid gap-1">
              <label className="check-label"><input type="checkbox" checked={connection.tokenizeWithService === true} aria-describedby="service-tokenizer-description" onChange={(event) => updateConnection({ tokenizeWithService: event.target.checked || undefined })} />使用该服务估算上下文</label>
              <p id="service-tokenizer-description" className="hint">启用后，应用会将参与上下文的文本（含预览中的未发送草稿）提交给此本机或私网服务的分词接口。服务无法计数时改用本地估算。</p>
            </div>}
            {vertex && <p className="hint">已保存连接的接入方式、鉴权方式和项目固定。更换时请新建连接。</p>}
          </details>
          <ModelCheck scope={JSON.stringify(connection)} label="测试连接" hint="仅检查服务是否可达，不发送凭据或生成内容。"
            request={async id => {
              const status = await window.chatsupiChat.testConnection(connection, id)
              const detail = status === 401 || status === 403 ? '，未通过鉴权（未发送凭据）' : status >= 500 ? '，服务端异常' : status >= 400 ? '，请检查接口路径' : status >= 300 ? '，未跟随重定向' : ''
              return `服务可达（HTTP ${status}）${detail}`
            }} />
          {saved && <div className="connection-remove">
            {removalIssue && <p id="last-model-connection" className="hint">{removalIssue}</p>}
            <ResourceRemove disabled={!!removalIssue} aria-describedby={removalIssue ? 'last-model-connection' : undefined} onClick={() => setRemovingConnection(true)}>删除连接</ResourceRemove>
          </div>}
        </div>
        {!saved && !models.length ? <div className="connection-next hint">
          <span>{subscription ? '使用账户的订阅额度，无需 API Key。' : localCatalog ? '保存后可查看内置模型。' : '保存后可获取模型列表。'}</span>
          {!go && <button type="button" className="text-button" onClick={manual}>手动添加模型</button>}
        </div> : <>
          <div className="provider-model-actions">
            <h4>模型 <span>{models.length}</span></h4>
            {!go && <Button variant="quiet" onClick={manual}><Plus size={14} aria-hidden="true" />手动添加模型</Button>}
            <Button variant={models.length ? 'secondary' : 'tinted'} disabled={!list.pending && (connectionDirty || saveKeyBeforeFetch)}
              onClick={list.pending ? list.cancel : () => void fetchModels()}>{list.pending ? '取消获取' : localCatalog ? '查看内置模型' : '获取模型列表'}</Button>
          </div>
          {firstModel && firstModel.connectionId === selected && <label className="check-label my-3">
            <input type="checkbox" checked={firstModel.id === config.defaultModelProfileId} onChange={event => change({ ...config, defaultModelProfileId: event.target.checked ? firstModel.id : '' })} />
            设为新会话默认模型
          </label>}
          {!firstModel && !defaultReady && models.length > 0 && <p className="hint">请在上方选择新会话默认模型，已有会话不会跟着切换。</p>}
          {list.pending ? <p className="hint" role="status">正在读取模型列表…</p> : list.feedback}
          {connectionDirty ? <p className="hint mb-3">先保存连接，再读取模型列表。</p>
            : saveKeyBeforeFetch ? <p className="hint mb-3">先保存凭据，再获取模型列表。</p>
            : go ? <p className="hint mb-3">从 OpenCode Go 获取公开模型，不验证当前账户的模型权限。</p>
            : subscription ? <p className="hint mb-3">内置目录不验证当前 ChatGPT 账户有权使用哪些模型。</p>
            : vertex && <p className="hint mb-3">{vertex.mode === 'express' ? '内置目录不验证 Express 模式是否开放该模型。' : '内置目录不验证模型在当前项目和区域的可用性或权限。'}</p>}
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
                <Button type="button" variant="tinted" size="sm" disabled={!selectedModels.length} onClick={() => void addModels(selectedModels, hasUnknownOutput ? batchOutput : undefined)}>添加所选模型{selectedModels.length ? ` (${selectedModels.length})` : ''}</Button>
              </div>
            </div>
          </section>}
          {(models.length >= 6 || modelFilter.length > 0) && <label className="ui-search settings-inline-search">
            <Search size={14} aria-hidden="true" />
            <input type="search" aria-label="筛选已配模型" placeholder="按名称或模型 ID 筛选已配模型…" value={modelFilter} onChange={(event) => setModelFilter(event.target.value)} />
          </label>}
          <div className="provider-model-list">
            {visibleModels.map(model => <ModelProfileEditor key={model.id} model={model} connection={connection} state={state} config={config}
              connectionPending={connectionDirty || keyPending} outputs={outputs} catalog={available} expanded={expanded[model.id] ?? false}
              toggle={() => setExpanded(current => ({ ...current, [model.id]: !current[model.id] }))}
              removalIssue={config.models.length === 1 ? removalIssue : undefined} copy={() => copyModel(model)} remove={() => removeModel(model.id)} />)}
          </div>
          {models.length > 0 && visibleModels.length === 0 && <p className="hint py-3">没有匹配的模型配置。<button type="button" className="text-button ml-1" onClick={() => setModelFilter('')}>清空筛选</button></p>}
          {!models.length && !available && !saveKeyBeforeFetch && !connectionDirty && <p className="hint py-4">{go ? '从公开目录选择需要的模型。' : '此连接还没有模型。可从列表添加，或手动填写模型 ID。'}</p>}
        </>}
      </div>}
    </ResourceBrowser>}
    {removingConnection && connection && <RemoveConnectionDialog config={config} connection={connection} close={() => setRemovingConnection(false)} remove={next => {
      change(next); changeKey(connection.id, ''); choose(''); setBrowsing(true); setRemovingConnection(false)
    }} />}
    {confirmDialog}
  </>
}
