import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatCommand, ChatResult, ChatState, RunProgress, Session } from '@chatsupi/core/chat-contracts'

export function useChat() {
  const [state, setState] = useState<ChatState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tokenRevision, updateTokenRevision] = useState(0)
  const [progress, setProgress] = useState<Record<string, RunProgress & { runId: string }>>({})
  const [memoryNotices, setMemoryNotices] = useState<Record<string, string>>({})
  const selected = useRef<string | null>(null)
  const request = useRef(0)
  const stateRef = useRef<ChatState | null>(null)
  const settingsQueue = useRef<Promise<void>>(Promise.resolve())
  const pendingSettings = useRef(0)
  const dismissMemoryNotice = useCallback((sessionId: string) => {
    setMemoryNotices((current) => {
      if (!(sessionId in current)) return current
      const next = { ...current }
      delete next[sessionId]
      return next
    })
  }, [])
  const refresh = useCallback(async () => {
    const sequence = ++request.current
    const value = await window.chatsupiChat.load(selected.current)
    if (sequence === request.current) {
      stateRef.current = value
      setState(value)
    }
  }, [])
  useEffect(() => {
    void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : '读取失败'))
    const unsubscribe = window.chatsupiChat.subscribe((event) => {
      if (event.type === 'session.open') return
      if (event.type === 'context.tokens') {
        if (!selected.current) return
        updateTokenRevision((revision) => revision + 1)
      }
      if (event.type === 'memory.notice') {
        setMemoryNotices((current) => ({ ...current, [event.sessionId]: event.message }))
        return
      }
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
    if (pendingSettings.current > 0) {
      await settingsQueue.current
      if ('sessionId' in command && 'version' in command && stateRef.current?.session?.id === command.sessionId) {
        command = { ...command, version: stateRef.current.session.version }
      }
    }
    if ('sessionId' in command && ['send', 'generate', 'continue', 'regenerate', 'retry', 'message.version', 'message.delete', 'session.delete'].includes(command.type)) {
      dismissMemoryNotice(command.sessionId)
    }
    setBusy(true); setError('')
    try {
      const result = await window.chatsupiChat.command(command)
      if (result.kind === 'session') selected.current = result.id
      if (command.type === 'session.delete' && command.sessionId === selected.current) selected.current = null
      if (command.type === 'entity.delete' && stateRef.current?.session?.entityId === command.id) selected.current = null
      await refresh()
      return result
    } finally { setBusy(false) }
  }
  const patchSessionSettings = (sessionId: string, patch: (current: Session['settings']) => Session['settings']): Promise<void> => {
    pendingSettings.current++
    const task = settingsQueue.current.then(async () => {
      setError('')
      const { session: base } = await window.chatsupiChat.load(sessionId)
      if (!base) return
      const next = patch(base.settings)
      await window.chatsupiChat.command({ type: 'session.settings', sessionId, version: base.version, settings: next })
      await refresh()
    }).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '操作失败')
    }).finally(() => {
      pendingSettings.current--
    })
    settingsQueue.current = task
    return task
  }
  const send = (command: ChatCommand): void => { void execute(command).catch((error: unknown) => setError(error instanceof Error ? error.message : '操作失败')) }
  return { state, error, setError, busy, tokenRevision, progress, memoryNotices, dismissMemoryNotice, select, execute, send, patchSessionSettings, refresh }
}
