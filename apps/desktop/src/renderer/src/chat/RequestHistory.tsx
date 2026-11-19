import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { RunPage, RunRecord } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { runStatusTones } from './ExecutionTrace'
import { runStatusNames, triggerNames } from './transcript'
import './inspector-dialogs.css'

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

function summarizePayload(payloadJson: string): { meta: string | null; formatted: string } {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>
    const parts: string[] = []
    if (typeof parsed.model === 'string' && parsed.model) parts.push(parsed.model)
    if (Array.isArray(parsed.messages)) parts.push(`${parsed.messages.length} 条消息`)
    if (Array.isArray(parsed.tools) && parsed.tools.length > 0) parts.push(`${parsed.tools.length} 个工具`)
    return { meta: parts.length ? parts.join(' · ') : null, formatted: JSON.stringify(parsed, null, 2) }
  } catch {
    return { meta: null, formatted: payloadJson }
  }
}

export function RequestHistory({ sessionId, recent, close }: { sessionId: string; recent: RunRecord[]; close: () => void }) {
  const [page, setPage] = useState<RunPage | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [filter, setFilter] = useState<'all' | 'issues'>('all')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedKey((current) => current === key ? null : current), 1600)
    }).catch(() => undefined)
  }

  const load = useCallback(async (before: string | null) => {
    setBusy(true); setError('')
    try {
      const value = await window.chatsupiChat.history({ sessionId, before })
      setPage((current) => before === null ? value : { runs: [...(current?.runs ?? []), ...value.runs], next: value.next })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '历史请求读取失败') }
    finally { setBusy(false) }
  }, [sessionId])
  useEffect(() => { void load(null) }, [load])

  const updates = new Map(recent.map((run) => [run.id, run]))
  const allRuns = (page?.runs ?? []).map((record) => updates.get(record.id) ?? record)
  const issueCount = allRuns.filter((run) => run.status !== 'succeeded' || !!run.error).length
  const visibleRuns = filter === 'issues' ? allRuns.filter((run) => run.status !== 'succeeded' || !!run.error) : allRuns

  return <Dialog title="历史请求 · 只读" className="inspector-dialog request-history-dialog" closeOnBackdrop onClose={close}
    footer={<div className="inspector-dialog-footer">
      <div className="flex flex-wrap items-center gap-2">
        {page && page.runs.length > 0 && !page.next && <span className="hint">已显示全部 {page.runs.length} 次运行。</span>}
        {page?.next && <>
          <span className="hint">已加载 {page.runs.length} 次运行</span>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void load(page.next)}>加载更早记录</Button>
        </>}
      </div>
      <Button type="button" variant="secondary" onClick={close}>关闭</Button>
    </div>}>
    <p className="hint mb-3">按每页 20 次加载，可继续查看更早记录。冻结输入保留当时的配置、来源、覆盖和排除原因，实际请求字段单独列出。</p>
    {error && <p role="alert" className="error-box mb-3">{error}</p>}
    {!page && !busy && error && <Button type="button" onClick={() => void load(null)}>重新读取</Button>}

    {allRuns.length > 0 && <div className="inspector-filter-bar" role="group" aria-label="按运行结果筛选">
      <button type="button" className={`inspector-filter-chip ${filter === 'all' ? 'is-active' : ''}`} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部（{allRuns.length}）</button>
      <button type="button" className={`inspector-filter-chip ${filter === 'issues' ? 'is-active' : ''}`} aria-pressed={filter === 'issues'} onClick={() => setFilter('issues')}>未成功或异常（{issueCount}）</button>
    </div>}

    {page?.runs.length === 0 && <p className="inspector-empty">尚无运行记录。</p>}
    {allRuns.length > 0 && visibleRuns.length === 0 && <p className="inspector-empty">当前筛选条件下没有运行记录。</p>}

    <div className="inspector-stack">
      {visibleRuns.map((run) => {
        const inputKey = `${run.id}:input`
        return <article data-testid="request-run" data-run-id={run.id} className={`inspector-card ${run.status === 'failed' ? 'has-issue' : ''}`} key={run.id}>
          <div className="inspector-card-head">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`inspector-pill ${runStatusTones[run.status]}`}>{runStatusNames[run.status]}</span>
              <strong>{triggerNames[run.trigger]}</strong>
              <span className="inspector-pill">{run.result.kind === 'replace' ? '替换既有回复' : '追加回复'}</span>
              {run.retriedRunId && <span className="inspector-pill" title={`重试来源运行：${run.retriedRunId}`}>重试运行</span>}
            </div>
            <time className="hint" dateTime={run.createdAt}>{dateTimeFormat.format(new Date(run.createdAt))}</time>
          </div>
          <p className="hint mt-1.5" title={run.result.kind === 'replace' ? `目标消息 ID：${run.result.messageId}` : undefined}>
            {run.requests.length} 次模型请求 · 输出 {run.text.length} 字
          </p>
          {run.error && <p className="error-box mt-2">{run.error}</p>}

          <details className="inspector-disclosure mt-3">
            <summary>本次输出（失败或取消时可能不完整）</summary>
            <pre>{run.text || '（没有保存的输出）'}</pre>
          </details>

          <details className="inspector-disclosure mt-2">
            <summary>
              <span>当时的冻结输入与逻辑来源</span>
            </summary>
            <div className="inspector-code-toolbar">
              <Button type="button" variant="quiet" className="inspector-copy-button" onClick={() => copyText(inputKey, run.inputJson)}>
                {copiedKey === inputKey ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制 JSON</>}
              </Button>
            </div>
            <pre>{run.inputJson}</pre>
          </details>

          {run.requests.map((request) => {
            const payload = summarizePayload(request.payloadJson)
            const reqKey = `${run.id}:req:${request.sequence}`
            return <details key={request.sequence} className="inspector-disclosure mt-2">
              <summary>
                <span>实际请求字段 #{request.sequence}</span>
                {payload.meta && <span className="inspector-summary-meta">{payload.meta}</span>}
              </summary>
              <div className="inspector-code-toolbar">
                <Button type="button" variant="quiet" className="inspector-copy-button" onClick={() => copyText(reqKey, payload.formatted)}>
                  {copiedKey === reqKey ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制 JSON</>}
                </Button>
              </div>
              <pre>{payload.formatted}</pre>
            </details>
          })}
          {!run.requests.length && <p className="hint mt-2">没有捕获请求字段，不代表已发送到模型。</p>}
        </article>
      })}
    </div>
    {busy && <p className="hint mt-3" role="status">正在读取历史请求…</p>}
  </Dialog>
}
