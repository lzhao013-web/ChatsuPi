import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatResult, ChatState, RunProgress } from '@chatsupi/core/chat-contracts'

export function useChat() {
  const [state, setState] = useState<ChatState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<Record<string, RunProgress & { runId: string }>>({})
  const selected = useRef<string | null>(null)
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const sequence = ++request.current
    const value = await window.chatsupiChat.load(selected.current)
    if (sequence === request.current) setState(value)
  }, [])
  useEffect(() => {
    void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : '读取失败'))
    const unsubscribe = window.chatsupiChat.subscribe((event) => {
      if (event.type === 'progress') setProgress((current) => ({ ...current, [event.sessionId]: { runId: event.runId, text: event.text, thinking: event.thinking, phase: event.phase, sequence: event.sequence } }))
      else {
        if (event.type === 'finished') setProgress((current) => {
          const next = { ...current }
          if (next[event.sessionId]?.runId === event.runId) delete next[event.sessionId]
          return next
        })
        void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : '读取失败'))
      }
    })
    return () => { request.current++; unsubscribe() }
  }, [refresh])
  const select = async (id: string | null): Promise<void> => { selected.current = id; setError(''); await refresh() }
  const execute = async (command: ChatCommand): Promise<ChatResult> => {
    if (command.type === 'session.generate-title') { setError(''); return window.chatsupiChat.command(command) }
    setBusy(true); setError('')
    try {
      const result = await window.chatsupiChat.command(command)
      if (result.kind === 'session') selected.current = result.id
      if (command.type === 'session.delete' && command.sessionId === selected.current) selected.current = null
      if (command.type === 'entity.delete' && state?.session?.entityId === command.id) selected.current = null
      await refresh()
      return result
    } finally { setBusy(false) }
  }
  const send = (command: ChatCommand): void => { void execute(command).catch((error: unknown) => setError(error instanceof Error ? error.message : '操作失败')) }
  return { state, error, setError, busy, progress, select, execute, send, refresh }
}
