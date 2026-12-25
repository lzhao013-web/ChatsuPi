import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../components/ui/button'

export function useModelRequest(scope: string, cancelled = '已取消') {
  const job = useRef<string | null>(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>()
  const abort = () => {
    const id = job.current
    job.current = null
    if (id) return window.chatsupiChat.cancelModelRequest(id)
  }
  useLayoutEffect(() => {
    setFeedback(undefined); setPending(false)
    return () => { void abort()?.catch(() => {}) }
  }, [scope])
  const cancel = () => {
    const message = { error: false, text: cancelled }
    setPending(false); setFeedback(message)
    void abort()?.catch(() => setFeedback(current => current === message ? { error: true, text: '未能确认请求已停止。' } : current))
  }
  async function run<T>(request: (id: string) => Promise<T>, complete: (value: T) => string | void) {
    if (job.current) return
    const id = crypto.randomUUID(), start = performance.now()
    const elapsed = () => `${Math.round(performance.now() - start)} ms`
    job.current = id; setPending(true); setFeedback(undefined)
    try {
      const value = await request(id)
      if (job.current !== id) return
      const text = complete(value)
      if (text) setFeedback({ error: false, text: `${text} · ${elapsed()}` })
    } catch (cause) {
      if (job.current === id) setFeedback({ error: true, text: `${cause instanceof Error ? cause.message : '请求失败'} · ${elapsed()}` })
    } finally {
      if (job.current === id) { job.current = null; setPending(false) }
    }
  }
  return { run, pending, cancel, feedback: feedback && <p className={`${feedback.error ? 'error-box' : 'hint'} break-all whitespace-pre-wrap max-h-40 overflow-auto`} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p> }
}

export function ModelCheck({ scope, label, hint, disabled, request, cancelled }: {
  scope: string; label: string; hint: string; disabled?: boolean; request: (id: string) => Promise<string>; cancelled?: string
}) {
  const { run, pending, cancel, feedback } = useModelRequest(scope, cancelled)
  return <div className="grid gap-1 min-w-0">
    <div className="settings-inline-actions">
      <Button type="button" variant="secondary" size="sm" disabled={!pending && disabled} onClick={pending ? cancel : () => void run(request, text => text)}>{pending ? '取消测试' : label}</Button>
      <span className="hint">{pending ? '正在测试…' : hint}</span>
    </div>
    {feedback}
  </div>
}
