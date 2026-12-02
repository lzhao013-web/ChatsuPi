import type { BrowserWindow, Notification, NotificationConstructorOptions } from 'electron'
import type { ChatEvent } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'

type ApprovalEvent = Extract<ChatEvent, { type: 'tool.approval' }>

interface ChatNotification extends Pick<Notification, 'show' | 'close'> {
  once(event: 'failed' | 'click', listener: () => void): void
  on(event: 'click', listener: () => void): void
  on(event: 'close', listener: (event: Electron.Event<Electron.NotificationCloseEventParams>) => void): void
  on(event: 'action', listener: (event: Electron.Event<Electron.NotificationActionEventParams>) => void): void
}
type NotificationPreference = 'notifyReplyCompleted' | 'notifyToolApproval'
interface ChatNotificationBackend {
  isSupported: () => boolean
  create: (options: NotificationConstructorOptions) => ChatNotification
}

type NotificationWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFocused' | 'isVisible' | 'isMinimized' | 'restore' | 'focus'>

export function createChatNotifier(window: NotificationWindow, backend: ChatNotificationBackend | undefined,
  preferences: () => GlobalConfiguration['chatPreferences'], openSession: (sessionId: string) => void) {
  const replies = new Set<ChatNotification>()
  const approvals = new Map<string, ChatNotification>()
  const availableBackend = (preference: NotificationPreference) => {
    if (window.isDestroyed() || window.isFocused() || (!window.isVisible() && !window.isMinimized())) return
    if (backend && preferences()[preference] && backend.isSupported()) return backend
  }
  const open = (sessionId: string) => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.focus()
    openSession(sessionId)
  }
  const show = (notification: ChatNotification, release: () => void) => {
    const failed = () => { release(); console.warn('无法显示 ChatsuPi 系统通知') }
    notification.once('failed', failed)
    notification.on('close', (event) => {
      // Windows 横幅超时后仍可能留在通知中心。
      if (process.platform !== 'win32' || event?.reason !== 'timedOut') release()
    })
    try { notification.show() } catch { failed() }
  }
  return {
    reply(sessionId: string) {
      const current = availableBackend('notifyReplyCompleted')
      if (!current) return
      const notification = current.create({ title: 'ChatsuPi', body: '回复已完成' })
      const release = () => replies.delete(notification)
      notification.once('click', () => { release(); open(sessionId) })
      replies.add(notification)
      show(notification, release)
      if (replies.size > 32) replies.delete(replies.values().next().value!)
    },
    approval({ pending, sessionId, runId, callId }: ApprovalEvent, deny: () => void) {
      const key = JSON.stringify([runId, callId])
      if (!pending) {
        const notification = approvals.get(key)
        approvals.delete(key)
        notification?.close()
        return
      }
      const current = availableBackend('notifyToolApproval')
      if (!current) return
      const notification = current.create({ title: 'ChatsuPi', body: '有工具请求等待授权。请在应用内查看详情。',
        actions: [{ type: 'button', text: '查看请求' }, { type: 'button', text: '拒绝调用' }],
      })
      const release = () => { if (approvals.get(key) === notification) approvals.delete(key) }
      const view = () => { if (approvals.get(key) === notification) open(sessionId) }
      notification.on('click', view)
      notification.on('action', (event) => {
        if (approvals.get(key) !== notification) return
        if (event.actionIndex === 0) view()
        else if (event.actionIndex === 1) deny()
      })
      approvals.set(key, notification)
      show(notification, release)
    },
  }
}
