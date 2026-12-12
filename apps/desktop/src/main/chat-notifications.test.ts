import { EventEmitter } from 'node:events'
import type { NotificationConstructorOptions } from 'electron'
import { expect, it, vi } from 'vitest'
import { createChatNotifier } from './chat-notifications'

function workspace() {
  let focused = true, minimized = false
  const window = {
    isDestroyed: () => false, isFocused: () => focused, isVisible: () => !minimized, isMinimized: () => minimized,
    restore: () => { minimized = false }, focus: () => { focused = true },
  }
  const shown: { options: NotificationConstructorOptions; notification: EventEmitter }[] = []
  const backend = {
    isSupported: () => true,
    create: (options: NotificationConstructorOptions) => {
      const notification = Object.assign(new EventEmitter(), {
        show: () => { shown.push({ options, notification }) },
        close: () => { notification.emit('close') },
      })
      return notification
    },
  }
  const settings = { sendShortcut: 'enter' as const, autoSessionTitle: true, notifyReplyCompleted: true, notifyToolApproval: true }
  const openSession = vi.fn()
  const notifier = createChatNotifier(window, backend, () => settings, openSession)
  return {
    window, shown, notifier, settings, openSession,
    minimize() { focused = false; minimized = true },
  }
}

it('回复通知只在后台且设置开启时显示，点击恢复窗口并打开该会话', () => {
  const { window, notifier, shown, settings, openSession, minimize } = workspace()
  notifier.reply('会话 A')
  expect(shown).toHaveLength(0)

  minimize()
  notifier.reply('会话 A')
  expect(shown.map(({ options }) => options.body)).toEqual(['回复已完成'])
  shown[0].notification.emit('click')
  expect(window.isMinimized()).toBe(false)
  expect(window.isFocused()).toBe(true)
  expect(openSession).toHaveBeenCalledExactlyOnceWith('会话 A')

  minimize()
  settings.notifyReplyCompleted = false
  notifier.reply('会话 B')
  expect(shown).toHaveLength(1)
})

it('授权通知仅能处理所属的待授权调用，关闭后不能拒绝下一次调用', () => {
  const { notifier, shown, openSession, minimize } = workspace()
  minimize()
  const first = { type: 'tool.approval', sessionId: '会话 A', runId: '运行 A', callId: '调用 A', approvalId: '审批 A', pending: true } as const
  const denyFirst = vi.fn(), denySecond = vi.fn()
  notifier.approval(first, denyFirst)
  const old = shown[0].notification
  old.emit('action', { actionIndex: 0 })
  expect(openSession).toHaveBeenCalledExactlyOnceWith('会话 A')
  old.emit('action', { actionIndex: 1 })
  expect(denyFirst).toHaveBeenCalledTimes(1)
  notifier.approval({ ...first, pending: false }, denyFirst)

  minimize()
  notifier.approval({ ...first, approvalId: '审批 B' }, denySecond)
  notifier.approval({ ...first, pending: false }, denyFirst)
  old.emit('action', { actionIndex: 1 })
  expect(denyFirst).toHaveBeenCalledTimes(1)
  expect(denySecond).not.toHaveBeenCalled()
  shown[1].notification.emit('action', { actionIndex: 1 })
  expect(denySecond).toHaveBeenCalledTimes(1)
})
