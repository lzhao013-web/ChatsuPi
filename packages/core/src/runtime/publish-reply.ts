import type { ChatMessage, Entity, RunOperation, Session, ToolGroup } from '../contracts/chat'
import type { ChatStore } from '../storage/chat-store'
import { ReplyResourceStore } from '../storage/reply-resources'
import { ToolStore } from '../storage/tool-store'
import { rememberReplyEdit } from './reply-versions'
import { appendMessage } from './run-input'

export type ReplyWrite = Readonly<{
  operation: RunOperation
  runId: string
  replyId: string
  text: string
  partialId: string | null
  linkedGroups: readonly ToolGroup[]
  inheritFrom: ReadonlySet<string>
}>

function writeMessage(store: ChatStore, current: Session, entity: Pick<Entity, 'id' | 'name'>, change: ReplyWrite): ChatMessage {
  const { operation, replyId, runId, text, partialId } = change
  const target = operation.result
  if (target.kind === 'append') {
    const reply = partialId ? current.messages.at(-1) : appendMessage(current, text, 'assistant', 'model', runId, 'complete', replyId)
    if (!reply || reply.id !== replyId) throw new Error('断点回复的位置已改变')
    if (partialId) {
      if (reply.id !== partialId || reply.author !== 'model' || reply.status === 'complete' || reply.edited || !reply.runId || !change.inheritFrom.has(reply.runId)) {
        throw new Error('断点回复已经改变，不能覆盖当前消息')
      }
      Object.assign(reply, { text, runId, status: 'complete' })
      const entry = current.context.entries.find(entry => entry.source.kind === 'message' && entry.source.messageId === partialId)!
      entry.enabled = true
    }
    reply.speaker = { id: entity.id, name: entity.name }
    if (current.scene && !(current.scene.speakerPinned && operation.retriedRunId && entity.id !== current.scene.nextSpeakerId)) {
      delete current.scene.speakerPinned
      const ids = current.scene.memberIds
      store.scenes.advance(current.id, ids[(ids.indexOf(entity.id) + 1) % ids.length])
    }
    return reply
  }
  const message = current.messages.at(-1)
  if (!message || message.id !== target.messageId || message.id !== replyId) throw new Error('回复目标已改变，不能写入本次结果')
  const saved = target.kind === 'extend' ? message.text + text : text
  if (message.author === 'model') {
    rememberReplyEdit(message); message.text = saved; message.status = 'complete'; message.runId = runId; message.edited = false
  } else { message.text = saved; message.edited = true }
  return message
}

/** 在运行提交事务内把正文、已执行的工具批次和续跑资源关联到同一回复。 */
export function publishReply(store: ChatStore, current: Session, entity: Pick<Entity, 'id' | 'name'>, change: ReplyWrite) {
  const reply = writeMessage(store, current, entity, change)
  store.saveSession(current)
  const tools = new ToolStore(store.db)
  for (const group of change.linkedGroups) tools.saveGroup(current.id, { ...group, beforeMessageId: reply.id, textInReply: true })
  const inherited = change.inheritFrom.size
    ? new ReplyResourceStore(store.db).inherit(current.id, change.inheritFrom, reply.id, change.runId) : undefined
  return { reply, inherited }
}
