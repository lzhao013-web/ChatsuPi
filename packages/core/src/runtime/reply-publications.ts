import type { RunSummary } from '../contracts/chat'
import type { ReplyResource } from '../contracts/entity-content'
import type { ChatStore } from '../storage/chat-store'
import { ReplyResourceStore } from '../storage/reply-resources'
import { SpeechStore } from '../storage/speech'

/** 已有专用存储的产出只投影元数据，不复制音频或处理记录。新提供者可直接使用 ReplyResourceStore。 */
export function replyPublications(store: ChatStore, sessionId: string, runs: RunSummary[] = store.executions(sessionId)): ReplyResource[] {
  return [...new ReplyResourceStore(store.db).list(sessionId), ...new SpeechStore(store.db).resources(sessionId),
    ...runs.flatMap(run => run.replyId ? (run.processing?.attachments ?? []).map((item, index): ReplyResource => ({
      id: `${run.id}:${index}`, messageId: run.replyId!, versionKey: run.id, label: item.label, content: { kind: 'text', value: item.text },
      owner: item.instanceId && run.speakerId ? { entityId: run.speakerId, instanceId: item.instanceId } : null,
    })) : [])]
}
