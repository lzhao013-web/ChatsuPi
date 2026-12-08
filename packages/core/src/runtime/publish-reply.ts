import type { Entity, ResultTarget, Session } from '../contracts/chat'
import type { ChatStore } from '../storage/chat-store'
import { rememberReplyEdit } from './reply-versions'
import { appendMessage } from './run-input'

/** 只提交采用的正文。生成记录与工具交互各自保存，不用改稿还原执行历史。 */
export function publishReply(store: ChatStore, current: Session, entity: Pick<Entity, 'id' | 'name'>, target: ResultTarget, runId: string, replyId: string, text: string, retry: boolean, resumePartialId?: string | null) {
  let saved = text
  if (target.kind === 'append') {
    const reply = resumePartialId ? current.messages.find(m => m.id === resumePartialId)! : appendMessage(current, text, 'assistant', 'model', runId, 'complete', replyId)
    if (resumePartialId) {
      Object.assign(reply, { text, runId, status: 'complete' })
      const entry = current.context.entries.find(entry => entry.source.kind === 'message' && entry.source.messageId === resumePartialId)!
      entry.enabled = true
    }
    reply.speaker = { id: entity.id, name: entity.name }
    if (current.scene && !(current.scene.speakerPinned && retry && entity.id !== current.scene.nextSpeakerId)) {
      delete current.scene.speakerPinned
      const ids = current.scene.memberIds
      store.scenes.advance(current.id, ids[(ids.indexOf(entity.id) + 1) % ids.length])
    }
  } else {
    const message = current.messages.find(m => m.id === target.messageId)!
    if (target.kind === 'extend') saved = message.text + text
    if (message.author === 'model') {
      rememberReplyEdit(message); message.text = saved; message.status = 'complete'; message.runId = runId; message.edited = false
    } else { message.text = saved; message.edited = true }
  }
  store.saveSession(current)
  return saved
}
