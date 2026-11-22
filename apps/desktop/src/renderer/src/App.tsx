import { useEffect, useRef, useState } from 'react'
import { Check, Database, FlaskConical, Play, Save, ShieldCheck, Square } from 'lucide-react'
import type { ProbeConfig, ProbeRecord, ProbeState } from '@chatsupi/core/contracts'
import { Button } from './components/ui/button'
import { isKeyless } from '@chatsupi/core/model'
import { ModelCapabilitiesEditor } from './chat/ModelCapabilitiesEditor'

const statusLabels = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }

export function App() {
  const [state, setState] = useState<ProbeState | null>(null)
  const [config, setConfig] = useState<ProbeConfig | null>(null)
  const [key, setKey] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)
  const [stream, setStream] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const lastCompleted = useRef<string | null>(null)

  useEffect(() => {
    let mounted = true
    void window.chatsupi.load().then((value) => {
      if (mounted) {
        setState(value); setConfig(value.config)
        setRunId(value.records.find((record) => record.status === 'running')?.id ?? null)
      }
    }).catch(() => { if (mounted) setError('无法读取应用数据，请检查主进程启动状态') })
    const unsubscribe = window.chatsupi.subscribe((event) => {
      if (event.type === 'text') setStream(event.text)
      else {
        lastCompleted.current = event.runId
        setRunId(null)
        setStream('')
        setState((current) => current && {
          ...current,
          records: [event.record, ...current.records.filter((record) => record.id !== event.runId)],
        })
      }
    })
    return () => { mounted = false; unsubscribe() }
  }, [])

  function update(change: Partial<ProbeConfig>) {
    setConfig((current) => current && { ...current, ...change })
    setDirty(true)
    setNotice('')
  }

  async function save() {
    if (!config) return
    setBusy(true); setError(''); setNotice('')
    try {
      const value = await window.chatsupi.save({ config, ...(key.trim() ? { apiKey: key.trim() } : {}) })
      setState(value); setConfig(value.config); setKey(''); setDirty(false); setNotice('已保存，可退出并重新打开验证持久化。')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败') }
    finally { setBusy(false) }
  }

  async function loadMoreHistory() {
    if (!state?.historyNext) return
    setBusy(true); setError('')
    try {
      const page = await window.chatsupi.history(state.historyNext)
      setState((current) => current && { ...current, records: [...current.records, ...page.records], historyNext: page.next })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '历史记录读取失败') }
    finally { setBusy(false) }
  }

  async function start() {
    setBusy(true); setError(''); setStream('')
    try {
      const result = await window.chatsupi.start()
      if (lastCompleted.current !== result.runId) setRunId(result.runId)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '启动失败') }
    finally { setBusy(false) }
  }

  async function stop() {
    if (!runId) return
    try { await window.chatsupi.stop(runId) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '停止失败') }
  }

  if (!state || !config) return <main className="p-8" role="status">{error || '正在打开本地数据库…'}</main>
  return <main className="mx-auto flex max-w-7xl flex-col gap-6 p-5 sm:p-8">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><div className="mb-2 flex items-center gap-2 text-primary"><FlaskConical size={20} /><span className="text-sm">ChatsuPi · 阶段 0</span></div>
        <h1 className="text-2xl font-semibold">技术验证台</h1>
        <p className="mt-2 text-sm text-muted-foreground">先证明执行、存储与安装包可用。这还不是正式聊天界面。</p></div>
      <div className="flex flex-col gap-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-2"><Database size={15} />SQLite 已连接</span>
        <span className="flex items-center gap-2"><ShieldCheck size={15} />凭据保护：{state.encryptionAvailable ? '可用' : '不可用'}</span>
        <span>Electron {state.versions.electron} · Node {state.versions.node} · pi {state.versions.pi}</span>
      </div>
    </header>
    <div className="rounded-xl border border-border bg-primary-soft p-4 text-sm leading-6">
      每次点击仅请求一次响应，可能产生费用。无自动重试、裁剪或补写“继续”。真实供应商能力仍待逐项验证。
    </div>
    {error && <p role="alert" className="rounded-xl border border-danger-border bg-danger-soft p-3 text-sm text-danger">{error}</p>}
    {notice && <p role="status" className="flex items-center gap-2 text-sm text-success"><Check size={16} />{notice}</p>}
    <div className="flex flex-col items-start gap-6 lg:flex-row">
      <section className="panel flex w-full flex-col gap-4 lg:w-1/2">
        <h2 className="text-lg font-medium">接入与输入</h2>
        <fieldset disabled={busy || runId !== null} className="flex min-w-0 flex-col gap-4 disabled:opacity-70">
          <label>接入路径<select value={config.provider.kind} onChange={(event) => update({ provider: event.target.value === 'anthropic'
            ? { kind: 'anthropic', modelId: state.models[0].id }
            : event.target.value === 'google-gemini' ? { kind: 'google-gemini', modelId: 'gemini-2.5-flash' }
              : { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', modelId: 'local-model' } })}>
            <option value="anthropic">Anthropic · 顶层 system 字段</option><option value="google-gemini">Google Gemini 官方接口</option><option value="openai-compatible">自定义 OpenAI 兼容接口</option>
          </select></label>
          {config.provider.kind === 'anthropic' ? <label>模型<input list="probe-models" value={config.provider.modelId} onChange={(e) => update({ provider: { ...config.provider, modelId: e.target.value } })} /><datalist id="probe-models">
            {state.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </datalist></label> : config.provider.kind === 'openai-compatible' ? <>
            <label>接口地址<input value={config.provider.baseUrl} onChange={(e) => update({ provider: { ...config.provider, kind: 'openai-compatible', baseUrl: e.target.value } })} /></label>
            <label>模型 ID<input value={config.provider.modelId} onChange={(e) => update({ provider: { ...config.provider, modelId: e.target.value } })} /></label>
            <label className="!flex-row items-center"><input type="checkbox" checked={config.provider.allowInsecureHttp === true} onChange={(e) => update({ provider: { ...config.provider, kind: 'openai-compatible', baseUrl: config.provider.kind === 'openai-compatible' ? config.provider.baseUrl : '', allowInsecureHttp: e.target.checked } })} />明确允许远程 HTTP（内容与凭据未加密传输）</label>
            <label className="!flex-row items-center"><input type="checkbox" checked={isKeyless(config.provider)} onChange={(e) => { setKey(''); update({ provider: { ...config.provider, kind: 'openai-compatible', baseUrl: config.provider.kind === 'openai-compatible' ? config.provider.baseUrl : '', authMode: e.target.checked ? 'none' : 'api-key' } }) }} />此接口不需要 API Key</label>
            <p className="text-xs leading-5 text-muted-foreground">仅验证文本 Chat Completions。HTTP 风险授权只作用于当前配置，不会自动复用其他接口的凭据。</p>
          </> : <label>模型 ID<input value={config.provider.modelId} onChange={(e) => update({ provider: { ...config.provider, modelId: e.target.value } })} /></label>}
          <label>API Key<input type="password" autoComplete="off" disabled={isKeyless(config.provider)} value={key} placeholder="留空保留当前接口已保存的凭据" onChange={(e) => { setKey(e.target.value); setDirty(true) }} /></label>
          <p data-testid="credential-status" className="text-xs text-muted-foreground">{dirty ? '保存后检查当前接口凭据' : isKeyless(config.provider) ? '已明确选择无鉴权，不发送 Authorization 请求头' : state.hasCredential ? '当前接口凭据已加密保存，不回传明文' : '当前接口尚未保存凭据'}</p>
          <label className="!flex-row items-center"><input type="checkbox" checked={config.systemEnabled} onChange={(e) => update({ systemEnabled: e.target.checked })} />启用系统指令</label>
          <label>系统指令<textarea value={config.system} onChange={(e) => update({ system: e.target.value })} /></label>
          <label>历史形态<select value={config.history} onChange={(e) => update({ history: e.target.value as ProbeConfig['history'] })}>
            <option value="user">user 结尾</option><option value="assistant">assistant 结尾</option><option value="empty">无普通历史消息</option>
          </select></label>
          {config.history !== 'empty' && <>
            <label>用户文本<textarea value={config.user} onChange={(e) => update({ user: e.target.value })} /></label>
            <label>历史内注入（可空）<textarea value={config.annotation} onChange={(e) => update({ annotation: e.target.value })} /></label>
          </>}
          {config.history === 'assistant' && <label>助手历史文本<textarea value={config.assistant} onChange={(e) => update({ assistant: e.target.value })} /></label>}
          <label>最大输出 Token<input type="number" min={1} step={1} value={config.maxTokens} onChange={(e) => update({ maxTokens: Number(e.target.value) })} /></label>
          <ModelCapabilitiesEditor value={config.capabilities} providerKind={config.provider.kind} change={(capabilities) => update({ capabilities })} />
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void save()} disabled={busy || runId !== null}><Save size={16} />保存设置</Button>
          <Button onClick={() => void start()} disabled={dirty || busy || runId !== null || (!state.hasCredential && !isKeyless(config.provider))}><Play size={16} />发起一次真实请求</Button>
          {runId && <Button className="bg-foreground text-surface" onClick={() => void stop()}><Square size={16} />停止</Button>}
        </div>
        {dirty && <p className="text-xs text-warning">设置未保存，请先保存。此验证入口不自动提交编辑内容。</p>}
      </section>
      <section className="panel flex w-full flex-col gap-4 lg:w-1/2" aria-label="运行结果">
        <h2 className="text-lg font-medium">输出与请求检查</h2>
        <p className="text-xs leading-5 text-muted-foreground">每页加载 20 次运行，可继续查看更早记录。输入与实际请求字段只读，不包含鉴权请求头。数据库中的文本未加密。</p>
        {runId && <div role="status" className="rounded-xl bg-primary-soft p-4"><p className="mb-2 text-sm text-primary">生成中…</p><p className="whitespace-pre-wrap break-words">{stream}</p></div>}
        {state.records.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">尚未发起请求。先保存模型与接入设置。</p>}
        {state.records.map((record) => <Record key={record.id} record={record} />)}
        {state.historyNext && <Button className="secondary-button" disabled={busy} onClick={() => void loadMoreHistory()}>加载更早记录</Button>}
      </section>
    </div>
  </main>
}

function Record({ record }: { record: ProbeRecord }) {
  return <article data-testid="run-record" className="min-w-0 rounded-2xl border border-border p-4">
    <div className="mb-3 flex flex-wrap justify-between gap-2 text-xs"><strong>{statusLabels[record.status]}</strong><time>{new Date(record.createdAt).toLocaleString()}</time></div>
    <p className="whitespace-pre-wrap break-words text-sm leading-7">{record.text}</p>
    {record.error && <p className="mt-2 text-sm text-danger">{record.error}</p>}
    <details className="mt-4 text-sm"><summary>查看本次冻结输入</summary><pre>{record.inputJson}</pre></details>
    <details className="mt-3 text-sm"><summary>查看实际请求字段</summary><pre>{record.payloadJson ?? '未捕获请求字段，不能据此声称模型已收到输入。'}</pre></details>
  </article>
}
