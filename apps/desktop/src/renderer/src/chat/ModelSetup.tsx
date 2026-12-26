import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronRight } from 'lucide-react'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { globalConnectionSchema, type GlobalConnection } from '@chatsupi/core/configuration'
import { requiresHttpConsent, type AvailableModel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'
import { ApiProviders, ConnectionChoices, CredentialWarning, LocalAddresses, type ConnectionPath } from './ConnectionSetup'
import { ApiKeyHint, ApiKeyInput, CompatibleAuth, ProxyField, VertexFields, withConnectionKind } from './ConnectionFields'
import { firstChatCommand, needsCredential, saveConnectionKey, usesConnectionKey } from './model-readiness'
import { newModelProfile } from './model-output-defaults'
import { FirstModel, type ModelChoice } from './FirstModel'
import './model-setup.css'

type Path = ConnectionPath | 'saved'
interface Draft {
  connection: GlobalConnection
  key: string
  original: GlobalConnection
  choice: ModelChoice
}
const steps = ['选择接入方式', '配置连接', '选择模型']
const headings = {
  subscription: ['登录 ChatGPT', '在浏览器中授权后，就可以选择聊天模型。'],
  api: ['连接 API 服务商', '请选择你使用的服务商，再填写连接信息。'],
  local: ['连接本地模型', '请先启动本地服务，再选择地址模板或填写接口地址。'],
  custom: ['连接兼容接口', '请填写服务商提供的 OpenAI 兼容接口地址。'],
  saved: ['继续配置连接', '请确认连接信息，再获取模型列表。'],
}

export function ModelSetup({ state, busy, save, report, skip, create, practice }: {
  state: ChatState; busy: boolean; save: (command: ChatCommand) => Promise<void>; report: (message: string) => void
  skip: () => void; create: () => void; practice: () => void
}) {
  const { global } = state
  const assistant = state.presets.find(item => item.id === 'assistant')
  const [path, setPath] = useState<Path>()
  const [slot, setSlot] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [selecting, setSelecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const [error, setError] = useState('')
  const { discard, confirmDialog } = useConfirm()
  const panel = useRef<HTMLElement>(null)
  const previous = useRef('')
  const draft = drafts[slot]
  const connection = draft?.connection
  const saved = global.connections.find(item => item.id === connection?.id)
  const signedIn = !!connection && !!state.connectionCredentials[connection.id]
  const step = selecting ? 3 : path ? 2 : 1
  const [title, help] = selecting ? ['选择聊天模型', '选择一个模型，用它开始第一次对话。']
    : path ? headings[path] : ['欢迎使用 ChatsuPi', '你打算用哪种方式接入模型？']
  const locked = busy || saving
  const open = (path: Path, connection: GlobalConnection) => {
    const slot = path === 'saved' ? connection.id : `${path}:${connection.name}`
    const stale = path === 'saved' && drafts[slot] && JSON.stringify(drafts[slot].original) !== JSON.stringify(connection)
    setDrafts(current => current[slot] && !stale ? current : { ...current, [slot]: {
      connection, key: '', original: connection, choice: { manual: false, manualId: '', id: '', asDefault: true },
    } })
    setSlot(slot); setPath(path); setError(stale ? '连接信息已更新，请检查后重新填写未保存的凭据。' : '')
  }
  const choose = (path: ConnectionPath) => {
    const id = crypto.randomUUID()
    if (path === 'api') { setPath(path); setSlot(''); setError(''); return }
    if (path === 'subscription') open(path, { id, name: 'ChatGPT 订阅', kind: 'chatgpt-subscription' })
    else open(path, { id, name: path === 'local' ? '本地模型' : '兼容接口', kind: 'openai-compatible', baseUrl: '', authMode: 'api-key' })
  }
  const edit = (patch: Partial<Draft>) => {
    setError('')
    setDrafts(current => ({ ...current, [slot]: { ...current[slot], ...patch } }))
  }
  const back = () => {
    setError('')
    if (selecting) setSelecting(false)
    else {
      previous.current = saved?.id ?? path ?? ''
      setPath(undefined); setSlot('')
    }
  }
  const leave = async (action: () => void) => {
    const dirty = Object.values(drafts).some(item => item.key || item.choice.id || item.choice.manualId || JSON.stringify(item.connection) !== JSON.stringify(item.original))
    if (dirty && !await discard('未保存的连接信息和模型选择会丢失。已保存的连接和凭据会保留。')) return
    action()
  }
  useLayoutEffect(() => {
    const area = panel.current!
    area.parentElement?.scrollTo(0, 0)
    if (step === 1) {
      const origin = previous.current && area.querySelector<HTMLElement>(`[data-path="${previous.current}"]`)
      if (origin) origin.focus()
      else area.querySelector('h2')?.focus({ preventScroll: true })
    } else if (step === 2) {
      const field = area.querySelector<HTMLElement>('.setup-fields :is(input:not([type="checkbox"]), select):not(details *):enabled, .setup-next:enabled')
      const target = field ?? area.querySelector<HTMLElement>('fieldset button:enabled')
      target?.focus({ preventScroll: true })
    }
  }, [step, slot])
  useLayoutEffect(() => { if (error) panel.current?.querySelector<HTMLElement>('[role="alert"]')?.focus() }, [error])

  const act = async (action: () => Promise<void>) => {
    if (locked) return
    setSaving(true); setError('')
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败，请检查配置后重试。') }
    finally { setSaving(false) }
  }
  const connect = () => act(async () => {
    const parsed = globalConnectionSchema.safeParse(connection)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    const next = parsed.data
    if (path === 'saved' && JSON.stringify(saved) !== JSON.stringify(draft.original)) throw new Error('这条连接已被修改或删除，请返回上一步重新选择。')
    if (!saved || JSON.stringify(saved) !== JSON.stringify(next)) {
      const connections = saved ? global.connections.map(item => item.id === next.id ? next : item) : [...global.connections, next]
      await save({ type: 'global.save', config: { ...global, connections } })
    }
    // 连接与凭据分开保存。凭据失败时保留输入，重试仍使用已保存的连接 ID。
    setDrafts(current => {
      const rest = { ...current }
      delete rest[slot]
      rest[next.id] = { ...draft, original: next, connection: next }
      return rest
    })
    setPath('saved'); setSlot(next.id)
    if (usesConnectionKey(next) && draft.key.trim()) {
      await saveConnectionKey(save, next, draft.key)
      setDrafts(current => ({ ...current, [next.id]: { ...current[next.id], key: '' } }))
    }
    if (next.kind === 'chatgpt-subscription' && !signedIn) {
      if (!panel.current) return
      setLoggingIn(true)
      try { await save({ type: 'connection.chatgpt', connectionId: next.id, action: 'login' }) }
      finally { setLoggingIn(false) }
    }
    setSelecting(true)
  })
  const cancelLogin = () => {
    void window.chatsupiChat.command({ type: 'connection.chatgpt', connectionId: connection.id, action: 'cancel' })
      .catch(() => setError('无法取消登录，请关闭浏览器授权页后重试。'))
  }
  const finish = (item: AvailableModel, start: boolean) => void act(async () => {
    if (!saved || JSON.stringify(saved) !== JSON.stringify(connection) || (needsCredential(saved) && !signedIn)) throw new Error('连接或凭据已更改，请返回上一步检查。')
    const model = newModelProfile(item, connection.id, global, await window.chatsupiChat.modelOutputLimits())
    await save({ type: 'global.save', config: { ...global, models: [...global.models, model], defaultModelProfileId: draft.choice.asDefault ? model.id : global.defaultModelProfileId } })
    if (start && assistant) {
      try { await save(firstChatCommand(assistant, model.id, global.defaultUserPersonaId)) }
      catch (cause) { report(`模型已保存，但未能开始聊天：${cause instanceof Error ? cause.message : '请在主页创建实体。'}`) }
    }
  })
  return <section className="home-container model-setup" aria-label="快速上手" ref={panel} onKeyDown={event => {
    if (event.key === 'Escape' && path && !locked && !confirmDialog && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); back()
    }
  }}>
    <div className="home-header">
      {path && <button className="home-link" disabled={locked} onClick={back}><ArrowLeft size={16} />上一步</button>}
      <button className="home-link ml-auto" disabled={locked} onClick={() => void leave(skip)}>{path ? '稍后再说' : '跳过引导'}</button>
    </div>
    <header className="home-hero">
      <div key={step} className="setup-enter" aria-live="polite"><h2 tabIndex={-1}>{title}</h2><p>{help}</p></div>
      <img src="./guide-welcome.webp" alt="" width={852} height={498} />
    </header>
    <ol className="setup-steps" aria-label="接入进度">{steps.map((label, index) => <li key={label} aria-current={index + 1 === step ? 'step' : undefined} className={index + 1 < step ? 'complete' : ''}>
      <span>{index + 1 < step ? <Check size={15} strokeWidth={2.5} /> : index + 1}</span>{label}
    </li>)}</ol>
    <fieldset key={step} className="setup-enter setup-section" disabled={locked}>
      {!path ? <>
        {global.connections.length > 0 && <div className="setup-resume"><strong>继续配置已保存的连接</strong>
          {global.connections.map(item => <button key={item.id} data-path={item.id} className="home-link" onClick={() => open('saved', item)}>
            <span>{item.name}{item.baseUrl && ` · ${item.baseUrl}`}</span><ChevronRight size={16} /></button>)}
        </div>}
        <ConnectionChoices choose={choose} />
        <div className="setup-footer">
          <div><strong>还没有模型？</strong><p className="hint">你可以先离线练习，也可以自己创建助手或角色。</p></div>
          <div className="home-actions"><Button variant="quiet" size="lg" onClick={create}>创建实体</Button>
            <Button variant="tinted" size="lg" onClick={() => void leave(practice)}>先做操作练习</Button></div>
        </div>
      </> : selecting ? <FirstModel connection={connection} choice={draft.choice} change={choice => edit({ choice })} assistant={assistant?.name} finish={finish} /> : <>
        {path === 'api' && !saved && <div className="grid gap-3"><strong>选择服务商</strong><ApiProviders selected={connection?.name ?? ''} add={(name, kind, address) => {
          const next = withConnectionKind({ id: crypto.randomUUID(), name, kind }, kind)
          if (address) next.baseUrl = address
          open('api', next)
        }} /></div>}
        {draft && <SetupFields key={connection.id} {...{ draft, path, signedIn, edit, saving }} saved={!!saved} connect={() => void connect()} />}
      </>}
      {error && <p role="alert" tabIndex={-1} className="error-box">{error}</p>}
    </fieldset>
    {loggingIn && <Dialog title="登录 ChatGPT" onClose={cancelLogin} className="context-compact-dialog" footer={<div className="app-dialog-actions"><Button variant="secondary" onClick={cancelLogin}>取消登录</Button></div>}>
      <p className="settings-description">请在系统浏览器中完成授权。授权完成后，应用会显示内置模型目录。</p>
      {error && <p role="alert" className="error-box">{error}</p>}
    </Dialog>}
    {confirmDialog}
  </section>
}

function SetupFields({ draft, path, signedIn, saved, edit, connect, saving }: {
  draft: Draft; path: Path; signedIn: boolean; saved: boolean; edit: (changes: Partial<Draft>) => void; connect: () => void; saving: boolean
}) {
  const { connection, key } = draft
  const { kind, vertex, baseUrl } = connection
  const address = useRef<HTMLInputElement>(null)
  const updateConnection = (patch: Partial<GlobalConnection>) => edit({ connection: { ...connection, ...patch } })
  const clearKey = () => edit({ key: '' })
  const setAddress = (value: string) => {
    if (value !== baseUrl) edit({ connection: { ...connection, baseUrl: value, authMode: 'api-key', allowInsecureHttp: false }, key: '' })
  }
  const needsKey = usesConnectionKey(connection)
  const addressReady = kind !== 'openai-compatible' || !!baseUrl?.trim() && (!requiresHttpConsent(baseUrl) || connection.allowInsecureHttp)
  const canContinue = addressReady && (!needsKey || signedIn || !!key.trim())
  const login = kind === 'chatgpt-subscription' && !signedIn
  return <div className="setup-fields setup-section setup-enter">
    {saved && <div className="setup-identity"><strong>{connection.name}</strong><span className="hint">已保存{baseUrl && ` · ${baseUrl}`}</span>
      {baseUrl && <p className="hint">如需更换地址，请返回上一步新建连接。</p>}</div>}
    {kind === 'openai-compatible' && <>
      {!saved && path === 'local' && <div className="grid gap-3"><strong>选择本地服务</strong><LocalAddresses value={baseUrl} select={value => { setAddress(value); address.current?.focus() }} /></div>}
      {!saved && path !== 'api' && <label>接口地址<input ref={address} autoComplete="off" spellCheck={false} value={baseUrl} placeholder={path === 'local' ? '选择上面的服务或直接填写地址' : 'https://…/v1'} onChange={event => setAddress(event.target.value)} /></label>}
      {!saved && path === 'api' && <p className="hint">接口地址：{baseUrl}</p>}
      {path !== 'api' && <div className="grid gap-1"><CompatibleAuth {...{ connection, updateConnection, clearKey }} />
        <p className="hint">请先确认服务允许免密访问，再开启这个开关。</p></div>}
    </>}
    {vertex && <VertexFields {...{ vertex, saved, updateConnection, clearKey }} />}
    {(needsKey || login) && <CredentialWarning />}
    {kind === 'chatgpt-subscription' && <p>{signedIn ? '已登录 ChatGPT。' : '使用现有订阅额度，无需 API Key。登录凭据在本机加密保存。'}</p>}
    {needsKey && <div className="grid gap-2"><ApiKeyInput signedIn={signedIn} value={key} change={key => edit({ key })} /><ApiKeyHint connection={connection} /></div>}
    <details className="advanced-connection"><summary>高级连接设置{connection.proxyUrl && ' · 已设置代理'}</summary><ProxyField {...{ connection, updateConnection }} /></details>
    <div className="setup-footer">
      <p className="hint">{login ? '保存连接后将打开系统浏览器。' : '优先使用内置目录，没有匹配的目录时再向接口获取模型。'}</p>
      <Button size="lg" className="setup-next" disabled={!canContinue} onClick={connect}>{saving ? '正在处理…' : login ? '保存并登录 ChatGPT' : '保存并获取模型'}<ArrowRight size={16} /></Button>
    </div>
  </div>
}
