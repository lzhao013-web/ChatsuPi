import type { ChatInputPreview, InputSource, InputSourceKind, SessionChatState } from '@chatsupi/core/chat-contracts'

export type ReadyPreview = Extract<ChatInputPreview, { ok: true }>
export type SavedUsage = Pick<SessionChatState['contextUsage'], 'estimatedInputTokens' | 'tokensBySource'>
export const categoryLabels = { system: '系统指令', history: '对话消息', reference: '历史内资料', tools: '工具定义与历史', draft: '待发送消息' }
const sourceKinds = ['history', 'reference', 'system', 'tools', 'draft'] as const
export const sumTokens = (sources: InputSource[]) => sources.reduce((sum, source) => sum + source.tokens, 0)

export function inputCategories(sources: InputSource[]) {
  return sourceKinds.flatMap(kind => {
    const members = sources.filter(source => source.kind === kind)
    return members.length ? [{ kind, sources: members, tokens: sumTokens(members) }] : []
  })
}

const sectionTitle = (source: InputSource) => {
  if (source.toolDefinition) return '工具定义'
  if (source.transport === 'embedded') return '工具说明中的正文'
  if (source.transport === 'dispatch') return '调度消息'
  return source.kind === 'system' ? '系统指令' : '对话与插入资料'
}

// 只合并相邻来源，保留资料、工具批次和普通消息之间的相对位置。
export function inputSections(sources: InputSource[]) {
  const sections: { title: string; sources: InputSource[] }[] = []
  for (const source of sources) {
    const title = sectionTitle(source)
    const last = sections.at(-1)
    if (last?.title === title) last.sources.push(source)
    else sections.push({ title, sources: [source] })
  }
  return sections
}

// 折叠连续的旧消息，不跨越资料或工具批次。短对话完整显示，长段保留末尾四条。
export function readingRows(sources: InputSource[]) {
  const rows: (InputSource | InputSource[])[] = []
  let start = 0
  while (start < sources.length) {
    if (sources[start].kind !== 'history') {
      rows.push(sources[start++])
      continue
    }
    let end = start + 1
    while (sources[end]?.kind === 'history') end++
    if (end - start > 6) {
      rows.push(sources.slice(start, end - 4))
      start = end - 4
    }
    rows.push(...sources.slice(start, end))
    start = end
  }
  return rows
}

export function compareDraft(data: ReadyPreview, saved?: SavedUsage) {
  if (data.scope !== 'draft' || saved?.estimatedInputTokens == null) return null
  const total = data.total - saved.estimatedInputTokens
  const added = data.sources.filter(source => !Object.hasOwn(saved.tokensBySource, source.id))
  const removed = data.excluded.filter(source => Object.hasOwn(saved.tokensBySource, source.id))
    .map(source => ({ ...source, tokens: saved.tokensBySource[source.id] }))
  // 系统指令合并及服务计数的分摊可能改变未增删条目的估算，不把差额算到草稿上。
  const remainder = total - sumTokens(added) + removed.reduce((sum, source) => sum + source.tokens, 0)
  return { total, saved: saved.estimatedInputTokens, added, removed, remainder }
}

export type InputCategory = { kind: InputSourceKind; tokens: number; sources: InputSource[] }
