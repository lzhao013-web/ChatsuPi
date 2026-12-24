import { expect, it } from 'vitest'
import { createHarness } from '../../../../packages/core/test-fixtures/chat-service'
import { packWorkspace, unpackWorkspace } from './workspace-transfer'

it('工作区只传一次相同的消息正文，往返后保留已排除条目和预览状态', async () => {
  const { service, sessionId } = await createHarness()
  const read = async () => {
    const state = await service.query.workspace(sessionId)
    if (!state.session) throw new Error('没有会话')
    return state
  }
  const first = '会话原文🎨'.repeat(500)
  for (const text of [first, '不发送的消息']) {
    await service.command({ type: 'message.insert', role: 'user', text, sessionId, version: (await read()).session.version })
  }
  const { session } = await read()
  const last = session.messages.at(-1)!
  await service.command({ type: 'message.save', sessionId, version: session.version, messageId: last.id, text: last.text, role: 'user', enabled: false })
  const state = await read()
  const packed = packWorkspace(state)
  expect(JSON.stringify(packed).split(first)).toHaveLength(2)
  expect(unpackWorkspace(structuredClone(packed))).toEqual(state)
})
