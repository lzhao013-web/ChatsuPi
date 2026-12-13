import { useCallback, useEffect, useRef, useState } from 'react'
import { isRunCommand, type ChatCommand, type ChatResult, type ChatState, type RunProgress } from '@chatsupi/core/chat-contracts'

type QuickSetting = Extract<ChatCommand, { type: 'session.model' | 'session.thinking' }>
interface PendingSettings { from: number; committed: Promise<number> }
async function afterSettings(version: number, pending?: PendingSettings) {
  if (!pending || version < pending.from) return version
  return Math.max(version, await pending.committed)
}

export function useChat() {
  const [state, setState] = useState<ChatState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tokenRevision, updateTokenRevision] = useState(0)
  const [progress, setProgress] = useState<Record<string, RunProgress & { runId: string }>>({})
  const [memoryNotices, setMemoryNotices] = useState<Record<string, string>>({})
  const [forkNotices, setForkNotices] = useState<Record<string, string>>({})
  const [sceneNotices, setSceneNotices] = useState<Record<string, string | undefined>>({})
  const selected = useRef<string | null>(null)
  const request = useRef(0)
  const pendingSettings = useRef(new Map<string, PendingSettings>())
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
    if (sequence === request.current) setState(value)
  }, [])
  useEffect(() => {
    void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : '读取失败'))
    // 工具批次会连续通知。读取期间只排队一次，最后一次通知后仍会取到最新状态。
    let pending = false, reading = false, subscribed = true
    const refreshEvents = async () => {
      pending = true
      if (reading) return
      reading = true
      while (pending && subscribed) {
        pending = false
        try { await refresh() }
        catch (cause) { setError(cause instanceof Error ? cause.message : '读取失败') }
      }
      reading = false
    }
    const unsubscribe = window.chatsupiChat.subscribe((event) => {
      if (event.type === 'session.open' || event.type === 'history.changed') return
      if (event.type === 'context.tokens') {
        if (!selected.current) return
        updateTokenRevision((revision) => revision + 1)
      }
      if (event.type === 'memory.notice' || event.type === 'session.fork.notice') {
        const setNotices = event.type === 'memory.notice' ? setMemoryNotices : setForkNotices
        setNotices((current) => ({ ...current, [event.sessionId]: event.message }))
        return
      }
      if (event.type === 'scene.turn.changed') setSceneNotices((current) => ({ ...current, [event.sessionId]: event.notice }))
      if (event.type === 'progress') setProgress((current) => ({ ...current, [event.sessionId]: { runId: event.runId, text: event.text, thinking: event.thinking, phase: event.phase, sequence: event.sequence } }))
      else {
        if (event.type === 'finished') setProgress((current) => {
          const next = { ...current }
          if (next[event.sessionId]?.runId === event.runId) delete next[event.sessionId]
          return next
        })
        void refreshEvents()
      }
    })
    return () => { subscribed = false; request.current++; unsubscribe() }
  }, [refresh])
  // 只记录界面实际打开的会话。后台刷新和预览也会读取会话，但不应改变访问顺序。
  const openedSessionId = state?.session?.id
  useEffect(() => {
    if (!openedSessionId) return
    void window.chatsupiChat.command({ type: 'session.visit', sessionId: openedSessionId })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '无法记录会话访问时间'))
  }, [openedSessionId])
  const select = useCallback(async (id: string | null): Promise<void> => { selected.current = id; setError(''); await refresh() }, [refresh])
  const execute = useCallback(async (command: ChatCommand): Promise<ChatResult> => {
    if (command.type === 'session.generate-title' || command.type === 'scene.stop-turn') { setError(''); return window.chatsupiChat.command(command) }
    if (isRunCommand(command) || command.type === 'session.fork' || command.type === 'session.speaker' || command.type === 'scene.auto-reply' || command.type === 'status.action') {
      command = { ...command, version: await afterSettings(command.version, pendingSettings.current.get(command.sessionId)) }
    }
    if (isRunCommand(command) || command.type === 'message.version' || command.type === 'message.delete' || command.type === 'message.deleteAfter' || command.type === 'session.delete') {
      dismissMemoryNotice(command.sessionId)
    }
    if (command.type === 'send' || command.type === 'generate' || command.type === 'scene.auto-reply') {
      const { sessionId } = command
      setSceneNotices((current) => ({ ...current, [sessionId]: undefined }))
    }
    setBusy(true); setError('')
    try {
      const result = await window.chatsupiChat.command(command)
      if (result.kind === 'session') selected.current = result.id
      if (command.type === 'session.delete' && command.sessionId === selected.current) selected.current = null
      if ((command.type === 'entity.delete' || command.type === 'scene.delete') && selected.current && command.confirmedSessionIds?.includes(selected.current)) selected.current = null
      await refresh()
      return result
    } finally { setBusy(false) }
  }, [dismissMemoryNotice, refresh])
  const patchSessionSettings = async (command: QuickSetting): Promise<void> => {
    const { sessionId } = command, previous = pendingSettings.current.get(sessionId)
    const committed = afterSettings(command.version, previous).then(async (version) => {
      const result = await window.chatsupiChat.command({ ...command, version })
      if (result.kind !== 'settings') throw new Error('会话设置未提交')
      return result.version
    })
    const pending = { from: previous?.from ?? command.version, committed }
    pendingSettings.current.set(sessionId, pending)
    setError('')
    try { await committed; await refresh() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败') }
    finally { if (pendingSettings.current.get(sessionId) === pending) pendingSettings.current.delete(sessionId) }
  }
  const send = useCallback((command: ChatCommand): void => { void execute(command).catch((error: unknown) => setError(error instanceof Error ? error.message : '操作失败')) }, [execute])
  const dismissForkNotice = (id: string) => setForkNotices((current) => {
    const next = { ...current }
    delete next[id]
    return next
  })
  return { state, error, setError, busy, tokenRevision, progress, memoryNotices, dismissMemoryNotice, forkNotices, dismissForkNotice, sceneNotices, select, execute, send, patchSessionSettings, refresh }
}
