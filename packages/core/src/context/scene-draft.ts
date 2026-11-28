import type { ResolvedContext, Session } from '../contracts/chat'
import { sceneDraftLineLimit, sceneDraftRecentCount, sceneDraftTargetLimit, type SceneDraftSources } from '../contracts/illustration'

function keepEnd(text: string, limit: number): string {
  if (text.length <= limit) return text
  const marker = '［前文已截短］\n'
  // 不在一对 UTF-16 代理项中间截断。
  return marker + text.slice(-(limit - marker.length)).replace(/^[\uDC00-\uDFFF]/u, '')
}

/** session 已截到目标消息。这里只投影有效对话，不带系统区、注入或工具历史。 */
export function sceneDraftSources(session: Session, resolved: ResolvedContext): SceneDraftSources {
  const dialogue = new Map(resolved.items.flatMap((item) =>
    item.source.kind === 'message' && item.mode.kind === 'message' && !item.excluded && !item.issue && item.text.trim()
      ? [[item.source.messageId, { role: item.mode.role, content: item.text }] as const] : []))
  const target = dialogue.get(session.messages.at(-1)!.id)
  const preceding = session.messages.slice(0, -1).flatMap(({ id }, i) => {
    const line = dialogue.get(id)
    return line ? [{ id, number: i + 1, role: line.role, content: keepEnd(line.content, sceneDraftLineLimit) }] : []
  })
  return {
    target: target ? { ...target, content: keepEnd(target.content, sceneDraftTargetLimit) } : null,
    recent: preceding.slice(-sceneDraftRecentCount).map(({ role, content }) => ({ role, content })),
    earlier: preceding.slice(0, -sceneDraftRecentCount),
  }
}
