import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { useChat } from './useChat'

afterEach(() => vi.unstubAllGlobals())

const target = { sessionId: 'session', version: 5 }
function setup() {
  let confirm!: (result: { kind: 'settings'; version: number }) => void
  let fail!: (cause: Error) => void
  const saved = new Promise<{ kind: 'settings'; version: number }>((resolve, reject) => { confirm = resolve; fail = reject })
  const command = vi.fn(async (input: ChatCommand) => input.type === 'session.model' ? saved : { kind: 'run', id: 'next' })
  vi.stubGlobal('window', { chatsupiChat: { command, workspace: async () => null } })
  let chat!: ReturnType<typeof useChat>
  function Probe() { chat = useChat(); return null }
  renderToStaticMarkup(createElement(Probe))
  const switching = chat.patchSessionSettings({ ...target, type: 'session.model', modelProfileId: 'new' })
  return { chat, command, switching, confirm, fail }
}

it('同一轮同步触发的刷新只读一次，后续刷新仍重新读取', async () => {
  const { chat } = setup()
  const workspace = vi.spyOn(window.chatsupiChat, 'workspace')
  await Promise.all([chat.refresh(), chat.refresh()])
  expect(workspace).toHaveBeenCalledTimes(1)
  await chat.refresh()
  expect(workspace).toHaveBeenCalledTimes(2)
})

it('请求已发出后切换会话，不复用旧快照', async () => {
  const { chat } = setup()
  const workspace = vi.spyOn(window.chatsupiChat, 'workspace')
  const first = chat.select('first')
  await Promise.resolve()
  const second = chat.select('second')
  await Promise.all([first, second])
  expect(workspace.mock.calls).toEqual([['first', true], ['second', true]])
})

it.each(['resume', 'retry'] as const)('切换模型后立即 %s，等待保存并使用新会话版本', async type => {
  const { chat, command, switching, confirm } = setup()
  const run = chat.execute({ ...target, type, runId: 'previous' })
  await Promise.resolve()
  expect(command).toHaveBeenCalledTimes(1)
  confirm({ kind: 'settings', version: 6 })
  await Promise.all([switching, run])
  expect(command).toHaveBeenLastCalledWith({ ...target, type, runId: 'previous', version: 6 })
})

it('切换模型失败后不使用旧模型继续断点，也不阻塞其他会话', async () => {
  const { chat, command, switching, fail } = setup()
  const run = chat.execute({ ...target, type: 'resume', runId: 'previous' })
  const other = { type: 'generate', sessionId: 'other', version: 2 } as const
  await chat.execute(other)
  expect(command).toHaveBeenLastCalledWith(other)
  fail(new Error('无法保存所选模型'))
  await expect(run).rejects.toThrow('无法保存所选模型')
  await switching
  expect(command).toHaveBeenCalledTimes(2)
})
