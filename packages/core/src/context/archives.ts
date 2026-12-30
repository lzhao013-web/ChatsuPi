import { createHash, randomUUID } from 'node:crypto'
import type { CompiledContext, ContextItem, HistoryArchive, ResolvedContext, Session } from '../contracts/chat'
import { compressionSegments } from '../contracts/compression'
import type { ContextToolGroup } from '../contracts/tools'

export const archiveLabel = (count: number) => `历史摘要 · ${count} 条`

export function includedToolIds(compiled: CompiledContext) {
  return [...new Set(compiled.messages.flatMap(message => message.toolGroupId ? [message.toolGroupId] : []))]
}

export function toolArchive(tools: HistoryArchive['tools'], automatic: boolean): HistoryArchive {
  return { id: randomUUID(), createdAt: new Date().toISOString(), automatic, messageIds: [], tools, digest: archiveDigest([]), model: null, text: '' }
}

export function archiveDigest(items: ContextItem[]) {
  const hash = createHash('sha256')
  for (const item of items) hash.update(JSON.stringify([item.entryId, item.mode, item.text]))
  return hash.digest('hex')
}

/** 只投影当前发言者仍然能看到、且内容和顺序没有改变的原文。摘要本身不成为下一段摘要的材料。 */
export function projectArchives(resolved: ResolvedContext, session: Session, groups: ContextToolGroup[], archives = session.context.compression?.archives) {
  if (!archives?.length) return
  const byMessage = new Map(compressionSegments(session, resolved).flatMap(segment => {
    const sources = segment.flat()
    return sources.map(({ id, item }, i) => [id, { item, previous: sources[i - 1]?.id }] as const)
  }))
  const byGroup = new Map(groups.map(g => [g.id, g]))
  for (const archive of archives) {
    const sources: ContextItem[] = []
    for (const [i, id] of archive.messageIds.entries()) {
      const source = byMessage.get(id)
      if (!source || source.item.excluded || (i > 0 && source.previous !== archive.messageIds[i - 1])) break
      sources.push(source.item)
    }
    if (sources.length !== archive.messageIds.length || archiveDigest(sources) !== archive.digest) continue
    if (sources.length) {
      for (const item of sources) item.excluded = 'compressed'
      const entryId = `archive:${archive.id}`
      resolved.items.push({ entryId, archiveId: archive.id, source: { kind: 'custom' }, label: archiveLabel(sources.length),
        mode: { kind: 'history', role: 'user', position: { kind: 'anchor', messageId: archive.messageIds[0], side: 'before' } },
        text: archive.text, templateText: archive.text, expandedText: archive.text, template: false, defaultTemplate: null,
        position: null, excluded: null, issue: null, defaultText: null, defaultMode: null })
      resolved.order.splice(resolved.order.indexOf(sources[0].entryId), 0, entryId)
    }
    // 单独清理的批次只跟随工具本身的位置，不受最近保留条数或原文压缩状态影响。
    const hidden = archive.tools.filter(({ id, anchor }) => byGroup.get(id)?.beforeMessageId === anchor &&
      (!sources.length || (anchor !== null && byMessage.has(anchor))))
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
