import { useState } from 'react'
import { Copy, Plus, Trash2 } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration, GlobalConnection, GlobalModelProfile } from '@chatsupi/core/configuration'
import type { AvailableModel, ThinkingLevel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ModelCapabilitiesEditor } from './ModelCapabilitiesEditor'
import { ModelOptions } from './ModelOptions'
import { fallbackThinkingLevels, resolveDraftThinking, thinkingCapabilitySummary, thinkingLevelLabel } from './thinking'

export function ProviderModels({ state, config, change, keys, changeKey, save, act, showConnection }: {
  state: ChatState; config: GlobalConfiguration; change: (config: GlobalConfiguration) => void
  keys: Record<string, string>; changeKey: (id: string, key: string) => void
  save: (command: ChatCommand) => Promise<void>; act: (action: () => Promise<void>) => Promise<void>; showConnection?: boolean
}) {
  const [selected, setSelected] = useState(() => config.models.find((model) => model.id === state.session?.settings.modelProfileId)?.connectionId
    ?? config.models.find((model) => model.id === config.defaultModelProfileId)!.connectionId)
  const [catalog, setCatalog] = useState<{ connectionId: string; models: AvailableModel[] } | null>(null)
  const [query, setQuery] = useState(''), [checked, setChecked] = useState<string[]>([]), [fetching, setFetching] = useState(false)
  const { ask, confirmDialog } = useConfirm()
  const connection = config.connections.find((item) => item.id === selected)
  const saved = state.global.connections.find((item) => item.id === selected)
  const connectionDirty = !saved || JSON.stringify(saved) !== JSON.stringify(connection)
  const models = config.models.filter((model) => model.connectionId === selected)
  const known = new Set(models.map((model) => model.modelId))
  const available = catalog?.connectionId === selected ? catalog.models : null
  const filtered = available?.filter((model) => `${model.name} ${model.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const choose = (id: string) => { setSelected(id); setCatalog(null); setChecked([]); setQuery('') }
  const updateConnection = (changes: Partial<GlobalConnection>) => change({ ...config, connections: config.connections.map((item) => item.id === selected ? { ...item, ...changes } : item) })
  const updateModel = (id: string, changes: Partial<GlobalModelProfile>) => change({ ...config, models: config.models.map((model) => model.id === id ? { ...model, ...changes } : model) })
  const addModels = (items: AvailableModel[]) => {
    change({ ...config, models: [...config.models, ...items.map((model) => ({ id: crypto.randomUUID(), name: model.name, connectionId: selected, modelId: model.id, maxTokens: 8192, temperature: null }))] })
    setChecked([])
  }
  const fetchModels = async () => {
    setFetching(true)
    try {
      await act(async () => {
        const models = await window.chatsupiChat.connectionModels(selected)
        setCatalog({ connectionId: selected, models }); setChecked([]); setQuery('')
      })
    } finally { setFetching(false) }
  }
  const addConnection = () => {
    const id = crypto.randomUUID()
    change({ ...config, connections: [...config.connections, { id, name: '新连接', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }] })
    choose(id)
  }
  return <>
    <label>新会话默认模型<select value={config.defaultModelProfileId} onChange={(event) => change({ ...config, defaultModelProfileId: event.target.value })}><ModelOptions config={config} /></select></label>
    <div className="provider-workbench">
      <aside className="provider-navigation" aria-label="模型提供方">
        <div className="provider-navigation-list">{config.connections.map((item) => <button type="button" key={item.id} className="provider-nav-item" aria-pressed={selected === item.id} onClick={() => choose(item.id)}>
          <strong>{item.name || '未命名连接'}</strong><span>{config.models.filter((model) => model.connectionId === item.id).length} 个模型配置</span>
        </button>)}</div>
        <button type="button" className="navigation-action" onClick={addConnection}><Plus size={14} aria-hidden="true" />添加连接</button>
      </aside>
      {connection && <div className="provider-editor" key={connection.id}>
        <header className="provider-heading"><h3>{connection.name || '新连接'}</h3><p className="hint">{connection.kind === 'anthropic' ? 'Anthropic 官方接口' : connection.baseUrl}</p></header>
        <details className="provider-connection" open={showConnection || !saved}>
          <summary>连接与凭据<span>{connectionDirty ? '未保存' : connection.authMode === 'none' ? '无需鉴权' : state.connectionCredentials[selected] ? 'Key 已保存' : '未配置 Key'}</span></summary>
          <div className="grid gap-3 pt-3">
            <label>连接名称<input value={connection.name} onChange={(event) => updateConnection({ name: event.target.value })} /></label>
            <label>接入方式<select disabled={!!saved} value={connection.kind} onChange={(event) => change({ ...config, connections: config.connections.map((item) => item.id !== selected ? item : event.target.value === 'anthropic' ? { id: item.id, name: item.name, kind: 'anthropic' } : { id: item.id, name: item.name, kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'api-key', allowInsecureHttp: false }) })}><option value="anthropic">Anthropic</option><option value="openai-compatible">OpenAI 兼容接口</option></select></label>
            {connection.kind === 'openai-compatible' && <>
              <label>接口地址<input disabled={!!saved} value={connection.baseUrl ?? ''} onChange={(event) => updateConnection({ baseUrl: event.target.value })} /></label>
              <label className="check-label"><input type="checkbox" checked={connection.authMode === 'none'} onChange={(event) => { updateConnection({ authMode: event.target.checked ? 'none' : 'api-key' }); if (event.target.checked) changeKey(selected, '') }} />此接口不需要 API Key</label>
              <label className="check-label"><input type="checkbox" checked={connection.allowInsecureHttp === true} onChange={(event) => updateConnection({ allowInsecureHttp: event.target.checked })} />明确允许远程 HTTP（未加密传输）</label>
            </>}
            <p className="hint">已保存连接的地址与接入方式固定。更换地址请新建连接。</p>
            {connection.authMode !== 'none' && <>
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
              <p className="hint">凭据独立加密保存，同一连接下的模型共用。Key 不写入配置 JSON。</p>
            </>}
            <button type="button" className="text-button danger-button justify-self-start" disabled={!!models.length || config.connections.length === 1} onClick={() => {
              change({ ...config, connections: config.connections.filter((item) => item.id !== selected) }); changeKey(selected, ''); choose(config.connections.find((item) => item.id !== selected)!.id)
            }}>删除连接{models.length ? '（请先移除关联模型）' : ''}</button>
          </div>
        </details>
        <div className="provider-model-actions">
          <h4>模型配置 <span>{models.length}</span></h4>
          <Button className="secondary-button" onClick={() => addModels([{ id: '', name: '新模型配置' }])}><Plus size={13} aria-hidden="true" />手动添加模型</Button>
          <Button className="secondary-button" disabled={connectionDirty || !!keys[selected]?.trim() || (connection.authMode !== 'none' && !state.connectionCredentials[selected])} onClick={() => void fetchModels()}>{fetching ? '正在获取…' : '获取模型列表'}</Button>
        </div>
        {connectionDirty && <p className="hint mb-3">可填写 Key 后点击“保存并继续”，再获取模型列表。</p>}
        {!connectionDirty && keys[selected]?.trim() && <p className="hint mb-3">先保存凭据，再获取模型列表。</p>}
        {available && <section className="available-models" aria-label="可用模型">
          <label>筛选可用模型<input type="search" value={query} placeholder="模型名称或 ID" onChange={(event) => setQuery(event.target.value)} /></label>
          <div className="available-model-list">{filtered!.map((model) => <label className="check-label" key={model.id}>
            <input type="checkbox" disabled={known.has(model.id)} checked={known.has(model.id) || checked.includes(model.id)} onChange={(event) => setChecked(event.target.checked ? [...checked, model.id] : checked.filter((id) => id !== model.id))} />
            <span><strong>{model.name}</strong>{model.name !== model.id && <span>{model.id}</span>}</span>{known.has(model.id) && <small>已添加</small>}
          </label>)}</div>
          {!filtered!.length && <p className="hint py-3">{available.length ? '没有匹配的模型。' : '接口未返回可用模型，可手动添加模型 ID。'}</p>}
          <div className="flex flex-wrap items-center gap-3 mt-3">
            <button type="button" className="text-button" disabled={!filtered!.some((model) => !known.has(model.id))} onClick={() => setChecked([...new Set([...checked, ...filtered!.filter((model) => !known.has(model.id)).map((model) => model.id)])])}>全选筛选结果</button>
            <Button disabled={!checked.length} onClick={() => addModels(available.filter((model) => checked.includes(model.id) && !known.has(model.id)))}>添加所选模型{checked.length ? ` (${checked.length})` : ''}</Button>
          </div>
        </section>}
        <div className="provider-model-list">{models.map((model) => {
          const savedModel = state.global.models.find((item) => item.id === model.id)
          const savedConnection = savedModel ? state.global.connections.find((item) => item.id === savedModel.connectionId) : undefined
          const matchesSavedTarget = !!savedModel && savedModel.modelId === model.modelId && savedModel.connectionId === model.connectionId
            && savedConnection?.kind === connection.kind && savedConnection?.baseUrl === connection.baseUrl
          const draftThinking = resolveDraftThinking(state.modelThinking[model.id], model.capabilities?.thinkingControl, connection.kind, matchesSavedTarget)
          const thinkingMode = draftThinking?.mode ?? 'levels'
          const availableLevels = draftThinking ? draftThinking.levels : [...fallbackThinkingLevels()]
          const unsupportedSelected = model.thinkingLevel !== undefined && !availableLevels.includes(model.thinkingLevel)
          const thinkingDisabled = draftThinking !== null && !draftThinking.supported && model.thinkingLevel === undefined
          const updateThinking = (value: string) => {
            const next = { ...model }
            if (value === '') delete next.thinkingLevel
            else next.thinkingLevel = value as ThinkingLevel
            change({ ...config, models: config.models.map((item) => item.id === model.id ? next : item) })
          }
          return <section className="model-profile" key={model.id} aria-label={`模型配置 ${model.name}`}>
          <div className="model-profile-fields">
            <label>模型配置名称<input value={model.name} onChange={(event) => updateModel(model.id, { name: event.target.value })} /></label>
            <label>供应商模型 ID<input value={model.modelId} onChange={(event) => updateModel(model.id, { modelId: event.target.value })} /></label>
          </div>
          <details className="model-parameters">
            <summary>生成参数与模型能力</summary>
            <div className="grid gap-3 pt-3">
              <label>最大输出 Token<input type="number" min={1} step={1} value={model.maxTokens} onChange={(event) => updateModel(model.id, { maxTokens: Number(event.target.value) })} /></label>
              <label>Temperature（留空使用供应商默认）<input type="number" step="any" value={model.temperature ?? ''} onChange={(event) => updateModel(model.id, { temperature: event.target.value === '' ? null : Number(event.target.value) })} /></label>
              <label>默认思考强度（留空跟随服务端默认）<select disabled={thinkingDisabled} value={model.thinkingLevel ?? ''} onChange={(event) => updateThinking(event.target.value)}>
                <option value="">跟随服务端默认</option>
                {unsupportedSelected && <option value={model.thinkingLevel}>{thinkingLevelLabel(model.thinkingLevel!, thinkingMode)}（当前协议不支持）</option>}
                {availableLevels.map((level) => <option key={level} value={level}>{thinkingLevelLabel(level, thinkingMode)}</option>)}
              </select></label>
              <p className="hint">{draftThinking ? thinkingCapabilitySummary(draftThinking) : '保存后自动匹配该模型的思考协议；使用 llama.cpp 或特定平台格式时，可在下方「模型能力」中手动指定。'}{connection.kind === 'anthropic' && model.thinkingLevel && model.thinkingLevel !== 'off' && model.temperature !== null ? ' Anthropic 开启思考时须留空 Temperature。' : ''}</p>
              <ModelCapabilitiesEditor value={model.capabilities} providerKind={connection.kind} change={(capabilities) => updateModel(model.id, { capabilities })} />
              <label>使用连接<select value={model.connectionId} onChange={(event) => updateModel(model.id, { connectionId: event.target.value })}>{config.connections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            </div>
          </details>
          <div className="model-profile-actions">
            {config.defaultModelProfileId === model.id && <span className="hint">新会话默认</span>}
            <button type="button" className="text-button" onClick={() => change({ ...config, models: [...config.models, { ...structuredClone(model), id: crypto.randomUUID(), name: `${model.name.slice(0, 115)} 副本` }] })}><Copy size={12} aria-hidden="true" />复制配置</button>
            <button type="button" className="text-button danger-button" disabled={config.defaultModelProfileId === model.id} onClick={() => change({ ...config, models: config.models.filter((item) => item.id !== model.id) })}><Trash2 size={12} aria-hidden="true" />删除模型配置</button>
          </div>
        </section>})}</div>
        {!models.length && <p className="hint py-4">此连接还没有模型。获取列表批量添加，或手动填写模型 ID。</p>}
      </div>}
    </div>
    {confirmDialog}
  </>
}
