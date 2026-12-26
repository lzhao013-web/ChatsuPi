import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import type { ChatApi } from '@chatsupi/core/chat-contracts'
import type { GlobalConnection } from '@chatsupi/core/configuration'
import type { AvailableModel } from '@chatsupi/core/model'
import { Button } from '../components/ui/button'
import { useModelRequest } from './ModelCheck'

type ModelList = Awaited<ReturnType<ChatApi['initialConnectionModels']>>
export interface ModelChoice {
  manual: boolean
  manualId: string
  id: string
  asDefault: boolean
}

export function FirstModel({ connection, assistant, choice, change, finish }: {
  connection: GlobalConnection; assistant?: string; choice: ModelChoice
  change: (choice: ModelChoice) => void
  finish: (model: AvailableModel, start: boolean) => void
}) {
  const [list, setList] = useState<ModelList>()
  const [query, setQuery] = useState('')
  const request = useModelRequest(connection.id, '已取消获取模型。')
  const body = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const fetchModels = () => {
    setQuery(''); setList(undefined)
    void request.run(id => window.chatsupiChat.initialConnectionModels(connection.id, id), result => setList(result))
  }
  // 只在用户提交连接后进入本步。返回配置页时，useModelRequest 会取消未完成的请求。
  useEffect(() => { if (!choice.manual) fetchModels() }, [connection.id])
  useLayoutEffect(() => {
    const area = body.current
    const active = document.activeElement
    if (!area || (active !== document.body && active !== retry.current && active !== toggle.current)) return
    const field = area.querySelector<HTMLElement>('input[type="text"], input[type="search"], input:checked')
      ?? area.querySelector<HTMLElement>('input[type="radio"]') ?? retry.current ?? toggle.current
    field?.focus({ preventScroll: true })
  }, [list, choice.manual, request.pending])
  const manual = choice.manual
  const models = list?.models ?? []
  const text = query.trim().toLocaleLowerCase()
  const filtered = text ? models.filter(item => `${item.name} ${item.id}`.toLocaleLowerCase().includes(text)) : models
  const id = manual ? choice.manualId.trim() : choice.id
  const selected = manual ? (id ? { id, name: id.slice(0, 120) } : undefined) : filtered.find(item => item.id === id)
  const builtin = list?.source === 'builtin'
  const toggleManual = () => {
    if (request.pending) request.cancel()
    change({ ...choice, manual: !manual })
    if (manual && !list) fetchModels()
  }
  return <div className="setup-section">
    <div className="home-header">
      <div className="setup-identity"><strong>{connection.name}</strong>{connection.baseUrl && <span className="hint">{connection.baseUrl}</span>}</div>
      {!manual && <div className="home-actions">
        {list && <span role="status">{builtin ? '内置目录' : '接口发现'} · {models.length} 个模型</span>}
        {!builtin && <button ref={retry} type="button" className="text-button" onClick={request.pending ? request.cancel : () => {
          change({ ...choice, id: '' }); fetchModels()
        }}>{request.pending ? '取消获取' : '重新获取'}</button>}
      </div>}
    </div>
    <div ref={body} className="setup-models">
      {manual ? <label>供应商模型 ID<input type="text" spellCheck={false} autoComplete="off" maxLength={200} value={choice.manualId}
        onChange={event => change({ ...choice, manualId: event.target.value })} placeholder="填写服务商提供的完整模型 ID" /></label>
        : request.pending ? <p className="setup-loading hint" role="status"><LoaderCircle size={20} />正在读取模型列表…</p>
        : list ? <>
          {builtin && <p className="hint">内置目录不验证账号权限。请选择你有权使用的模型。</p>}
          {models.length > 4 && <input type="search" aria-label="筛选可用模型" placeholder="按名称或 ID 搜索模型" value={query} onChange={event => setQuery(event.target.value)} />}
          {filtered.length ? <div className="setup-model-list" role="radiogroup" aria-label="选择聊天模型">
            {filtered.map(model => <label key={model.id} className="setup-model">
              <input type="radio" name="first-model" checked={id === model.id} onChange={() => change({ ...choice, id: model.id })} />
              <span><strong>{model.name}</strong>{model.name !== model.id && <small>{model.id}</small>}</span>
            </label>)}
          </div> : <p className="hint" role="status">{models.length ? '没有匹配的模型。请更换搜索词。' : builtin ? '内置目录中没有可选模型。' : '接口没有返回模型。你可以重新获取或手动添加模型。'}</p>}
        </> : request.feedback}
    </div>
    {connection.kind !== 'opencode-go' && <button ref={toggle} type="button" className="text-button justify-self-start" onClick={toggleManual}>{manual ? '返回模型列表' : '手动添加模型'}</button>}
    <label className="check-label"><input type="checkbox" checked={choice.asDefault} onChange={event => change({ ...choice, asDefault: event.target.checked })} />设为新会话默认模型</label>
    <div className="setup-footer">
      <p className="hint">{assistant ? `开始聊天会创建「${assistant}」。第一条消息由你发送。` : '保存后，你可以从主页创建自己的助手或角色。'}</p>
      <div className="home-actions">
        <Button size="lg" variant={assistant ? 'quiet' : 'primary'} disabled={!selected} onClick={() => selected && finish(selected, false)}>只保存配置</Button>
        {assistant && <Button size="lg" className="setup-next" disabled={!selected} onClick={() => selected && finish(selected, true)}>保存并开始聊天<ArrowRight size={16} /></Button>}
      </div>
    </div>
  </div>
}
