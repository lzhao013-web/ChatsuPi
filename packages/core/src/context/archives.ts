import { createHash } from 'node:crypto'
import type { ContextItem, HistoryArchive, ResolvedContext, Session } from '../contracts/chat'
import type { ContextToolGroup } from '../contracts/tools'

export function archiveDigest(items: ContextItem[]) {
  const hash = createHash('sha256')
  for (const item of items) hash.update(JSON.stringify([item.entryId, item.mode, item.text]))
  return hash.digest('hex')
}

/** 只投影当前发言者仍然能看到、且内容和顺序没有改变的原文。摘要本身不成为下一段摘要的材料。 */
export function projectArchives(resolved: ResolvedContext, session: Session, groups: ContextToolGroup[], archives = session.context.compression?.archives) {
  if (!archives?.length) return
  const byMessage = new Map(resolved.items.flatMap(item => item.source.kind === 'message' && item.mode.kind === 'message' && !item.issue && !item.excluded
    ? [[item.source.messageId, item] as const] : []))
  const ranks = new Map(session.messages.map((m, i) => [m.id, i]))
  const { protectedIds: pinned, settings } = session.context.compression!
  const protectedIds = new Set(pinned)
  // 删除、调序或调高保留条数以后，旧摘要不能再替代刚进入保留范围的原文。
  for (const m of session.messages.filter(m => byMessage.has(m.id)).slice(-settings.keep)) protectedIds.add(m.id)
  const byGroup = new Map(groups.map(g => [g.id, g]))
  for (const archive of archives) {
    const sources: ContextItem[] = []
    let last = -1
    for (const id of archive.messageIds) {
      const item = byMessage.get(id), rank = ranks.get(id)
      if (!item || item.excluded || item.images?.length || protectedIds.has(id) || rank === undefined || rank <= last) break
      sources.push(item); last = rank
    }
    if (sources.length !== archive.messageIds.length || archiveDigest(sources) !== archive.digest) continue
    if (sources.length) {
      for (const item of sources) item.excluded = 'compressed'
      const entryId = `archive:${archive.id}`
      resolved.items.push({ entryId, archiveId: archive.id, source: { kind: 'custom' }, label: `历史摘要 · ${sources.length} 条`,
        mode: { kind: 'history', role: 'user', position: { kind: 'anchor', messageId: archive.messageIds[0], side: 'before' } },
        text: archive.text, templateText: archive.text, expandedText: archive.text, template: false, defaultTemplate: null,
        position: null, excluded: null, issue: null, defaultText: null, defaultMode: null })
      resolved.order.splice(resolved.order.indexOf(sources[0].entryId), 0, entryId)
    }
    const hidden = archive.tools.filter(({ id, anchor }) => byGroup.get(id)?.beforeMessageId === anchor && byMessage.has(anchor) && !protectedIds.has(anchor))
    if (hidden.length) (resolved.archivedTools ??= []).push(...hidden.map(g => g.id))
    if (sources.length || hidden.length) (resolved.activeArchives ??= []).push(archive.id)
  }
}

export function saveArchive(session: Session, archive: HistoryArchive) {
  const state = session.context.compression!
  // 旧块失效后重新压缩，不能在切回旧版本时再注入两份摘要。
  const replaced = new Set(archive.messageIds)
  state.archives = state.archives.filter(old => !old.messageIds.some(id => replaced.has(id)))
  state.archives.push(archive)
}
