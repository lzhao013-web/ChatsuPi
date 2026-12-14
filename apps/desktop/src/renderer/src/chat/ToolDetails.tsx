import { useEffect, useState } from 'react'
import type { ToolGroupIndex } from '@chatsupi/core/chat-contracts'

// 批量整理只在搜索未计入的组或展开某一组时读取原文，不随每个搜索字符重新传输。
export function useToolMessages(sessionId: string, ids: string[]) {
  const key = ids.join(',')
  const [result, setResult] = useState<{ sessionId: string; key: string; text?: Record<string, string>; error?: string }>()
  useEffect(() => {
    if (!key) { setResult(undefined); return }
    let current = true
    void window.chatsupiChat.toolMessages(sessionId, key.split(',')).then(groups => {
      if (!current) return
      const text = Object.fromEntries(Object.entries(groups).map(([id, messages]) => [id, JSON.stringify(messages, null, 2)]))
      setResult({ sessionId, key, text })
    }, cause => {
      if (current) setResult({ sessionId, key, error: cause instanceof Error ? cause.message : '读取工具历史失败' })
    })
    return () => { current = false }
  }, [sessionId, key])
  const ready = result?.sessionId === sessionId && result.key === key
  return { loading: !!key && !ready, text: ready ? result.text : undefined, error: ready ? result.error : undefined }
}

function RawMessages({ sessionId, id }: { sessionId: string; id: string }) {
  const { text, error } = useToolMessages(sessionId, [id])
  if (error) return <p role="alert" className="error-box">{error}</p>
  return text ? <pre>{text[id]}</pre> : <p role="status">正在读取…</p>
}

export function ToolMessages({ sessionId, group }: { sessionId: string; group: ToolGroupIndex }) {
  const [open, setOpen] = useState(false)
  return <details className="inspector-disclosure mt-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>原生调用与结果（{group.messageCount} 条协议消息）</summary>
    {open && <RawMessages sessionId={sessionId} id={group.id} />}
  </details>
}
