import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { sessionTitleMaxLength, type ChatCommand, type SessionSummary } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { useConfirm } from '../components/ui/confirm-dialog'

export function SessionTitleEditor({ session, save, close, returnLabel }: {
  returnLabel?: string
  session: SessionSummary; save: (command: ChatCommand) => Promise<void>; close: () => void
}) {
  const [title, setTitle] = useState(session.title)
  const [busy, setBusy] = useState<'rename' | 'generate' | null>(null)
  const [error, setError] = useState('')
  const formId = useId()
  const { discard, confirmDialog } = useConfirm()
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { input.current!.focus(); input.current!.select() }, [])
  const cancel = async () => {
    if (!busy && (title === session.title || await discard('关闭后不会保留输入的会话标题。'))) close()
  }
  const submit = async (mode: 'rename' | 'generate') => {
    setBusy(mode); setError('')
    try {
      await save(mode === 'rename'
        ? { type: 'session.rename', sessionId: session.id, title }
        : { type: 'session.generate-title', sessionId: session.id })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '会话标题未更改。') }
    finally { setBusy(null) }
  }
  return <><Dialog title="重命名会话" {...(returnLabel ? { back: { label: returnLabel, action: cancel } } : { onClose: cancel })}
    footer={<>
      {error && <p role="alert" className="error-box">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2" aria-busy={!!busy}>
        <Button type="button" variant="quiet" title="使用该会话的当前模型生成并保存标题" disabled={!!busy} onClick={() => void submit('generate')}>
          <Sparkles size={14} aria-hidden="true" />{busy === 'generate' ? '正在生成标题…' : '自动生成'}
        </Button>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void cancel()}>取消</Button>
          <Button type="submit" form={formId} disabled={!!busy || !title.trim()}>{busy === 'rename' ? '正在保存…' : '保存标题'}</Button>
        </div>
      </div>
    </>}>
    <form id={formId} className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (title.trim() && !busy) void submit('rename') }} aria-busy={!!busy}>
      <label>会话标题<input ref={input} type="text" required maxLength={sessionTitleMaxLength} value={title} disabled={!!busy} onChange={(event) => setTitle(event.target.value)} /></label>
    </form>
  </Dialog>{confirmDialog}</>
}
