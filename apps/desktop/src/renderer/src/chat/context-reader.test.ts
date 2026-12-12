import { expect, it } from 'vitest'
import type { InputSource, InputSourceKind } from '@chatsupi/core/chat-contracts'
import { compareDraft, inputSections, readingRows, type ReadyPreview } from './context-reader'

function source(id: string, kind: InputSourceKind, tokens: number): InputSource {
  return { id, kind, title: id, tokens, origin: '当前会话', position: '输入', content: id }
}

it('草稿使旧资料不再命中时按来源区分增减，零用量不代表未参与', () => {
  const saved = { estimatedInputTokens: 110, tokensBySource: { port: 100, rules: 10, emptyCost: 0 } }
  const draft = source('draft', 'draft', 5), tower = source('tower', 'system', 70)
  const removed = { id: 'port', title: '旧港', reason: '未命中世界书关键词' }
  const preview: ReadyPreview = {
    ok: true, speakerId: 'lin', modelName: '本机模型', window: { contextWindow: null, source: 'unknown' },
    scope: 'draft', total: 87, sources: [source('rules', 'system', 12), tower, source('emptyCost', 'system', 0), draft],
    excluded: [removed, { id: 'other', title: '旧港', reason: '已排除上下文' }], messages: [],
  }
  expect(compareDraft(preview, saved)).toEqual({ saved: 110, total: -23, added: [tower, draft], removed: [{ ...removed, tokens: 100 }], remainder: 2 })
  expect(compareDraft(preview, { estimatedInputTokens: null, tokensBySource: {} })).toBeNull()
  expect(compareDraft({ ...preview, scope: 'replacement' }, saved)).toBeNull()
})

it('折叠不跨越插入资料或工具批次，单独发送的工具定义不进对话', () => {
  const messages = Array.from({ length: 12 }, (_, i) => source(`msg${i}`, 'history', 1))
  const note = source('note', 'reference', 4), batch = source('batch', 'tools', 8)
  const definition = { ...source('read', 'tools', 5), toolDefinition: true as const }
  const sections = inputSections([...messages.slice(0, 7), note, ...messages.slice(7, 9), batch, ...messages.slice(9), definition])
  expect(sections).toHaveLength(2)
  expect(readingRows(sections[0].sources)).toEqual([messages.slice(0, 3), ...messages.slice(3, 7), note, ...messages.slice(7, 9), batch, ...messages.slice(9)])
  expect(sections[1]).toEqual({ title: '工具定义', sources: [definition] })
})
