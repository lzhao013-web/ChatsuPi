import { useCallback, useEffect, useRef, useState } from 'react'
import { applyWorkspaceUpdate, type WorkspaceUpdate } from './chat-updates'
import { createRunStream } from './session-controls'
import { isRunCommand, type ChatCommand, type ChatResult, type ChatState, type RunProgress } from '@chatsupi/core/chat-contracts'

type QuickSetting = Extract<ChatCommand, { type: 'session.model' | 'session.thinking' }>
interface PendingSettings { from: number; committed: Promise<number> }
async function afterSettings(version: number, pending?: PendingSettings) {
  if (!pending || version < pending.from) return version
  return Math.max(version, await pending.committed)
}

export function useChat() {
  const [view, setView] = useState<{ snapshot: ChatState; state: ChatState } | null>(null)
  const state = view?.state ?? null
  const historyState = view?.snapshot.selection === 'session' ? view.snapshot : null
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tokenRevision, updateTokenRevision] = useState(0)
  const [stream] = useState(createRunStream)
  const [phases, setPhases] = useState<Record<string, RunProgress['phase']>>({})
  const [memoryNotices, setMemoryNotices] = useState<Record<string, string>>({})
  const [forkNotices, setForkNotices] = useState<Record<string, string>>({})
  const [sceneNotices, setSceneNotices] = useState<Record<string, string | undefined>>({})
  const selected = useRef<string | null>(null)
  const loading = useRef<WorkspaceUpdate[] | null>(null)
  const finished = useRef(new Set<string>())
  const pendingSettings = useRef(new Map<string, PendingSettings>())
  const dismissMemoryNotice = useCallback((sessionId: string) => {
    setMemoryNotices((current) => {
      if (!(sessionId in current)) return current
      const next = { ...current }
      delete next[sessionId]
      return next
    })
  }, [])
  const readWorkspace = useCallback(async () => {
    // 只接受最后发起的读取。读取期间的增量也要重放到快照，避免恢复已结束的审批。
    const updates: WorkspaceUpdate[] = []
    const completed = [...finished.current]
    loading.current = updates
    try {
      const snapshot = await window.chatsupiChat.workspace(selected.current, true)
      if (loading.current !== updates) return
      setView({ snapshot, state: updates.reduce(applyWorkspaceUpdate, snapshot) })
      // 最终消息读回来之前保留流式正文，避免长会话在收尾时闪回空白。
      if (completed.length) {
        for (const id of completed) { finished.current.delete(id); stream.finish(id) }
        setPhases(current => {
          const next = { ...current }
          for (const id of completed) delete next[id]
          return next
        })
      }
    } finally { if (loading.current === updates) loading.current = null }
  }, [stream])
  // 仅合并发出 IPC 前同一轮的重复刷新。请求发出后到达的变更必须重新读取。
  const scheduled = useRef<Promise<void> | null>(null)
  const refresh = useCallback(() => {
    if (scheduled.current) return scheduled.current
    loading.current = null
    const pending: Promise<void> = Promise.resolve().then(() => {
      if (scheduled.current !== pending) return
      scheduled.current = null
      return readWorkspace()
    })
    scheduled.current = pending
    return pending
  }, [readWorkspace])
  useEffect(() => {
    void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : '读取失败'))
    // 配置、资源和运行终态等需要重读的通知，在读取期间只排队一次。
    let pending = false, reading = false, subscribed = true
    const refreshEvents = async () => {
      if (scheduled.current) return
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
      if (event.type === 'session.open' || event.type === 'history.changed' || (event.type === 'processing.changed' && event.detailOnly)) return
      if (event.type === 'session.deleted' && selected.current === event.sessionId) selected.current = null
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
      if (event.type === 'progress') {
        if (stream.publish(event)) setPhases(current => ({ ...current, [event.runId]: event.phase }))
        return
      }
      if (event.type === 'tools' || event.type === 'context.usage') {
        loading.current?.push(event)
        setView(current => {
          if (!current) return current
          const state = applyWorkspaceUpdate(current.state, event)
          return state === current.state ? current : { ...current, state }
        })
        if (event.type === 'context.usage' || event.update.kind !== 'call' || !event.update.refresh) return
      }
      if (event.type === 'finished') finished.current.add(event.runId)
      void refreshEvents()
    })
    return () => { subscribed = false; scheduled.current = null; loading.current = null; unsubscribe() }
  }, [refresh, stream])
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
    if (isRunCommand(command) || command.type === 'session.initial' || command.type === 'session.fork' || command.type === 'session.speaker' || command.type === 'scene.auto-reply' || command.type === 'status.action' || command.type === 'dice.roll' || command.type === 'dice.edit') {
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
      if (command.type === 'tool.approve' || command.type === 'stop') return result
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
  return { state, historyState, error, setError, busy, tokenRevision, stream, phases, memoryNotices, dismissMemoryNotice, forkNotices, dismissForkNotice, sceneNotices, select, execute, send, patchSessionSettings, refresh }
}
