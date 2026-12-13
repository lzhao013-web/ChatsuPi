import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { RequestLocation, RequestSnapshot, RequestSource } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'

const labels: Record<RequestSource['kind'], string> = { system: '系统指令', history: '对话消息', reference: '历史内资料', tools: '工具' }
const categories = ['system', 'reference', 'history', 'tools'] as const

function parsePayload(json: string): Record<string, unknown> | null {
  try { return JSON.parse(json) as Record<string, unknown> } catch { return null }
}

function pathLabel(path: RequestLocation['path']) {
  return path.map((part, index) => typeof part === 'number' ? `[${part}]` : index ? `.${part}` : part).join('')
}

function Field({ payload, location }: { payload: Record<string, unknown>; location: RequestLocation }) {
  const value = location.path.reduce<unknown>((current, part) => (current as Record<string | number, unknown>)[part], payload)
  const { range } = location
  const path = pathLabel(location.path)
  const [key, index] = location.path
  const messages = key === 'messages' || key === 'contents' ? payload[key] : undefined
  const role = range && typeof index === 'number' && Array.isArray(messages)
    ? (messages[index] as { role: string }).role : null
  const field = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    if (!range) return
    const pre = field.current!
    const target = pre.querySelector('mark')!
    const top = pre.scrollTop + target.getBoundingClientRect().top - pre.getBoundingClientRect().top
    pre.scrollTop = Math.max(0, top - 12)
  }, [range])
  return <div className="request-field">
    <code>{path}</code>{role && <span className="request-field-role">{role}</span>}
    <pre ref={field} tabIndex={0} aria-label={path}>{range && typeof value === 'string'
      ? <>{value.slice(0, range.start)}<mark>{value.slice(range.start, range.end)}</mark>{value.slice(range.end)}</>
      : JSON.stringify(value, null, 2)}</pre>
  </div>
}

type RequestRef = { sessionId: string; runId: string; sequence: number }

export function RequestDetails({ request, copied, copy }: { request: RequestSnapshot | RequestRef; copied: boolean; copy: (text: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [raw, setRaw] = useState(false)
  const [loaded, setLoaded] = useState<RequestSnapshot>()
  const [error, setError] = useState('')
  const { sessionId, runId } = 'runId' in request ? request : { sessionId: null, runId: null }
  const { sequence } = request
  useEffect(() => {
    if (!expanded || !sessionId || !runId) return
    let current = true
    setError('')
    void window.chatsupiChat.historyRequest(sessionId, runId, sequence).then(value => {
      if (current) setLoaded(value)
    }, cause => { if (current) setError(cause instanceof Error ? cause.message : '读取请求失败') })
    return () => { current = false; setLoaded(undefined) }
  }, [expanded, sessionId, runId, sequence])
  const snapshot = 'payloadJson' in request ? request : loaded
  const [sourceId, setSourceId] = useState('')
  const outputId = useId()
  const payload = useMemo(() => snapshot && parsePayload(snapshot.payloadJson), [snapshot])
  const sources = snapshot?.sources
  const initial = sources?.find((item) => item.locations.length > 0) ?? sources?.[0]
  const source = sources?.find((item) => item.id === sourceId) ?? initial
  const messages = payload?.contents ?? payload?.messages
  const toolCount = !Array.isArray(payload?.tools) ? 0 : payload.tools.reduce((count, tool) => (
    count + (Array.isArray(tool?.functionDeclarations) ? tool.functionDeclarations.length : 1)
  ), 0)
  const meta = [typeof payload?.model === 'string' ? payload.model : null,
    Array.isArray(messages) ? `${messages.length} 条消息` : null,
    toolCount > 0 ? `${toolCount} 个工具` : null].filter(Boolean).join(' · ')
  return <details className="inspector-disclosure request-details mt-2" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary><span>实际请求字段 #{request.sequence}</span>{meta && <span className="inspector-summary-meta">{meta}</span>}</summary>
    {expanded && !snapshot && (error ? <p role="alert" className="error-box">{error}</p> : <p role="status">正在读取…</p>)}
    {expanded && snapshot && <>
      {sources && source && payload ? <div className="request-source">
        <label>请求来源
          <select value={source.id} onChange={(event) => setSourceId(event.target.value)} aria-controls={outputId}>
            {categories.map((kind) => {
              const group = sources.filter((item) => item.kind === kind)
              return group.length > 0 && <optgroup label={labels[kind]} key={kind}>{group.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup>
            })}
          </select>
        </label>
        <div id={outputId} className="request-source-fields">
          <p className="hint">{source.origin}</p>
          {source.activation && <p className="hint">{source.activation}</p>}
          {source.locations.length > 0 ? source.locations.map((location) => <Field key={pathLabel(location.path)} payload={payload} location={location} />) : <p className="hint">未定位到请求字段</p>}
        </div>
      </div> : sources === null ? <p className="hint mt-2">旧请求没有来源映射。</p> : null}
      <details className="inspector-disclosure mt-2" onToggle={event => setRaw(event.currentTarget.open)}>
        <summary>原始请求 JSON</summary>
        <div className="inspector-code-toolbar">
          <Button type="button" variant="quiet" className="inspector-copy-button" onClick={() => copy(snapshot.payloadJson)}>
            {copied ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制 JSON</>}
          </Button>
        </div>
        {raw && <pre tabIndex={0}>{snapshot.payloadJson}</pre>}
      </details>
    </>}
  </details>
}
