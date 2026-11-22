import type { CompiledContext, Session } from '../contracts/chat'
import type { WorldBook, WorldBookActivity } from '../contracts/world-books'

export function describeWorldBookActivity(compiled: CompiledContext, session: Session, books: WorldBook[], draftId: string | null): WorldBookActivity[] {
  if (!compiled.selectedResources?.some(({ ids }) => ids.length > 0)) return []
  const groups = new Map(books.map(({ id, name }) => [id, { id, name, entries: [] } as WorldBookActivity]))
  const items = new Map(compiled.items.map((item) => [item.entryId, item]))
  const indices = new Map(session.messages.map(({ id }, index) => [id, index + 1]))
  const active = new Set<WorldBookActivity>()
  for (const { entryId } of compiled.mapping) {
    const reference = items.get(entryId)?.reference
    if (!reference?.activation) continue
    const group = groups.get(reference.bookId)!
    const trigger = reference.activation
    group.entries.push({ id: entryId, name: reference.entryName, reason: trigger === 'constant' ? trigger : {
      keyword: trigger.keyword, message: trigger.messageId === draftId ? 'draft' : indices.get(trigger.messageId)!,
    } })
    active.add(group)
  }
  return [...active]
}
