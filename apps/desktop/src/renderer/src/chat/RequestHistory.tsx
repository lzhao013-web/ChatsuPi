import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { HistoryIndex, RunSummary, SessionChatState } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { AttemptTrace, runStatusTones } from './ExecutionTrace'
import { RequestDetails } from './RequestDetails'
import { runStatusNames, triggerNames } from './transcript'
import './inspector-dialogs.css'

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

function HistoryTrace({ run, state }: { run: RunSummary; state: SessionChatState }) {
  const [open, setOpen] = useState(false)
  return <details className="inspector-disclosure mt-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>生成记录</summary>
    {open && <AttemptTrace run={run} state={state} showProcessing />}
  </details>
}

function FrozenInput({ run, copied, copy }: { run: RunSummary; copied: boolean; copy: (json: string) => void }) {
  const [open, setOpen] = useState(false)
  const [json, setJson] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    setError('')
    void window.chatsupiChat.historyInput(run.sessionId, run.id).then(value => {
      if (current) setJson(value)
    }, cause => { if (current) setError(cause instanceof Error ? cause.message : '读取冻结输入失败') })
    return () => { current = false; setJson(undefined) }
  }, [open, run.id, run.sessionId, run.status])
  return <details className="inspector-disclosure mt-2" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>当时的冻结输入与逻辑来源</span></summary>
    {open && (error ? <p role="alert" className="error-box">{error}</p> : json === undefined ? <p role="status">正在读取…</p> : <>
      <div className="inspector-code-toolbar">
        <Button type="button" variant="quiet" className="inspector-copy-button" onClick={() => copy(json)}>
          {copied ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制 JSON</>}
        </Button>
      </div>
      <pre>{json}</pre>
    </>)}
  </details>
}

export function RequestHistory({ state, close }: { state: SessionChatState; close: () => void }) {
  const sessionId = state.session.id
  const [page, setPage] = useState<HistoryIndex | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [filter, setFilter] = useState<'all' | 'issues'>('all')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

  const copyText = async (key: string, text: string) => {
    setError('')
    try {
      await window.chatsupiChat.copyText(text)
      setCopiedKey(key)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedKey((current) => current === key ? null : current), 1600)
    } catch { setError('无法写入系统剪贴板，请重试。') }
  }

  const load = useCallback(async (before: string | null) => {
    setBusy(true); setError('')
    try {
      const value = await window.chatsupiChat.historyIndex({ sessionId, before })
      setPage((current) => {
        if (!current) return value
        if (before !== null) return current.next === before ? { runs: [...current.runs, ...value.runs], next: value.next } : current
        const overlap = current.runs.findIndex((run) => run.id === value.runs.at(-1)?.id)
        return overlap < 0 ? value : { runs: [...value.runs, ...current.runs.slice(overlap + 1)], next: current.next }
      })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '历史请求读取失败') }
    finally { setBusy(false) }
  }, [sessionId])
  useEffect(() => {
    void load(null)
    return window.chatsupiChat.subscribe((event) => {
      if ((event.type === 'history.changed' || event.type === 'finished') && event.sessionId === sessionId) void load(null)
    })
  }, [load, sessionId])

  const allRuns = page?.runs ?? []
  const issueCount = allRuns.filter((run) => run.status !== 'succeeded' || !!run.error || !!run.processing?.recovery).length
  const visibleRuns = filter === 'issues' ? allRuns.filter((run) => run.status !== 'succeeded' || !!run.error || !!run.processing?.recovery) : allRuns

  return <Dialog title="历史请求 · 只读" className="inspector-dialog request-history-dialog" closeLabel="关闭历史请求" closeOnBackdrop onClose={close}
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
              <span className={`ui-pill ${runStatusTones[run.status]}`}>{runStatusNames[run.status]}</span>
              <strong>{triggerNames[run.trigger]}</strong>
              <span className="ui-pill">{run.result.kind === 'replace' ? '替换既有回复' : run.result.kind === 'extend' ? '续写末尾回复' : '追加回复'}</span>
              {run.retriedRunId && <span className="ui-pill" title={`来源运行：${run.retriedRunId}`}>{run.trigger === 'resume' ? '断点续跑' : '重试运行'}</span>}
            </div>
            <time className="hint" dateTime={run.createdAt}>{dateTimeFormat.format(new Date(run.createdAt))}</time>
          </div>
          <p className="hint mt-1.5" title={run.result.kind === 'replace' || run.result.kind === 'extend' ? `目标消息 ID：${run.result.messageId}` : undefined}>
            {run.sequences.length} 次模型请求 · 输出 {run.text.length} 字
          </p>
          {run.error && <p className="error-box mt-2">{run.error}</p>}
          {run.processing?.recovery === 'extra' && <p className="warning-box mt-2">正文已完成，附加处理未完成：{run.processing.issue}</p>}

          {run.processing || (run.status !== 'running' && run.outputMessageId === null && !run.text)
            ? <HistoryTrace run={run} state={state} />
            : <details className="inspector-disclosure mt-3">
              <summary>本次输出（失败或取消时可能不完整）</summary>
              <pre>{run.text || '（没有保存的输出）'}</pre>
            </details>}

          <FrozenInput run={run} copied={copiedKey === inputKey} copy={text => void copyText(inputKey, text)} />
          {run.sequences.map(sequence => {
            const key = `${run.id}:req:${sequence}`
            return <RequestDetails key={key} request={{ sessionId, runId: run.id, sequence }} copied={copiedKey === key} copy={(text) => void copyText(key, text)} />
          })}
          {!run.sequences.length && <p className="hint mt-2">没有捕获请求字段，不代表已发送到模型。</p>}
        </article>
      })}
    </div>
    {busy && <p className="hint mt-3" role="status">正在读取历史请求…</p>}
  </Dialog>
}
