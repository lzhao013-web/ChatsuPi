import type { ChatState, ContextItem, SessionChatState } from '@chatsupi/core/chat-contracts'

type Preview = Extract<SessionChatState['preview'], { ok: true }>['value']
type MessageItem = Omit<ContextItem, 'text' | 'defaultText' | 'templateText' | 'expandedText'> & { messageIndex: number }
type PackedPreview = Omit<Preview, 'items'> & { items: (ContextItem | MessageItem)[] }
export type WorkspaceTransfer = ChatState | (Omit<SessionChatState, 'preview'> & { packed: PackedPreview })

// 只引用同一份快照中的原文。排除、署名、正则等造成字段不同时原样传输。
export function packWorkspace(state: ChatState): WorkspaceTransfer {
  if (state.selection !== 'session' || !state.preview.ok) return state
  const { preview, ...view } = state
  const messages = state.session.messages
  const indices = new Map(messages.map((message, index) => [message.id, index]))
  const items = preview.value.items.map(item => {
    if (item.source.kind !== 'message') return item
    const messageIndex = indices.get(item.source.messageId)
    if (messageIndex === undefined) return item
    const original = messages[messageIndex].text
    const { text, defaultText, templateText, expandedText, ...rest } = item
    if (text !== original || defaultText !== original || templateText !== original || expandedText !== original) return item
    return { ...rest, messageIndex }
  })
  return { ...view, packed: { ...preview.value, items } }
}

export function unpackWorkspace(data: WorkspaceTransfer): ChatState {
  if (!('packed' in data)) return data
  const { packed, ...view } = data
  const items = packed.items.map(item => {
    if (!('messageIndex' in item)) return item
    const { messageIndex, ...rest } = item
    const text = view.session.messages[messageIndex].text
    return { ...rest, text, defaultText: text, templateText: text, expandedText: text }
  })
  return { ...view, preview: { ok: true, value: { ...packed, items } } }
}
