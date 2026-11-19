import { useCallback, useEffect, useState } from 'react'
import type { RunPage, RunRecord } from '@chatsupi/core/chat-contracts'
import { Dialog } from '../components/ui/dialog'
import { Button } from '../components/ui/button'
import { runStatusNames, triggerNames } from './transcript'

export function RequestHistory({ sessionId, recent, close }: { sessionId: string; recent: RunRecord[]; close: () => void }) {
  const [page, setPage] = useState<RunPage | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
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
  return <Dialog title="历史请求 · 只读" closeOnBackdrop onClose={close}>
    <p className="hint mb-4">按每页 20 次加载，可继续查看更早记录。冻结输入保留当时的配置、来源、覆盖和排除原因，实际请求字段单独列出。</p>
    {error && <p role="alert" className="error-box mb-3">{error}</p>}
    {!page && !busy && error && <Button onClick={() => void load(null)}>重新读取</Button>}
    {page?.runs.length === 0 && <p>尚无运行记录。</p>}
    {page?.runs.map((record) => {
      const run = updates.get(record.id) ?? record
      return <article data-testid="request-run" data-run-id={run.id} className="editor-card mb-4" key={run.id}>
        <strong>{triggerNames[run.trigger]} · {runStatusNames[run.status]} · {new Date(run.createdAt).toLocaleString()}</strong>
        <p className="hint">{run.result.kind === 'replace' ? `替换消息：${run.result.messageId}` : '追加回复'}{run.retriedRunId && ` · 重试来源：${run.retriedRunId}`}</p>
        {run.error && <p className="error-box">{run.error}</p>}
        <details className="mt-3"><summary>本次输出（失败或取消时可能不完整）</summary><pre>{run.text || '（没有保存的输出）'}</pre></details>
        <details className="mt-3"><summary>当时的冻结输入与逻辑来源</summary><pre>{run.inputJson}</pre></details>
        {run.requests.map((request) => <details key={request.sequence} className="mt-3"><summary>实际请求字段 #{request.sequence}</summary><pre>{request.payloadJson}</pre></details>)}
        {!run.requests.length && <p className="hint">没有捕获请求字段，不代表已发送到模型。</p>}
      </article>
    })}
    {busy && <p role="status">正在读取历史请求…</p>}
    {page?.next && <Button className="secondary-button" disabled={busy} onClick={() => void load(page.next)}>加载更早记录</Button>}
    {page && page.runs.length > 0 && !page.next && <p className="hint">已显示全部 {page.runs.length} 次运行。</p>}
  </Dialog>
}
