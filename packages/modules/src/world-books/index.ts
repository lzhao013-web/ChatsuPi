import { z } from 'zod'
import { worldBookIds, worldBookScanDepth, type WorldBookEntry } from '@chatsupi/core/world-books'
import type { Contribution, ModuleDefinition } from '@chatsupi/core/modules'
import type { ModuleMode } from '@chatsupi/core/chat-contracts'

export { importSillyTavernWorldBook } from './import'

const configSchema = z.object({ bookIds: worldBookIds, scanDepth: worldBookScanDepth }).strict()

function modeFor(entry: WorldBookEntry): ModuleMode {
  switch (entry.position) {
    case 'before-character':
    case 'after-character': return { kind: 'system' }
    case 'history-start': return { kind: 'history', position: 'start', role: 'user' }
    case 'depth-user':
    case 'depth-assistant': return { kind: 'history', position: { kind: 'depth', depth: entry.depth }, role: entry.position === 'depth-user' ? 'user' : 'assistant' }
  }
}

export const worldBooks: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'world-books', name: '世界书', version: '1.0.0', configVersion: 1, scenePolicy: 'combine', repeatable: false, configSchema,
  defaultConfig: { bookIds: [], scanDepth: 2 },
  resourceBinding: { kind: 'world-books', field: 'bookIds' },
  globalSettings: { editor: 'world-books', label: '世界书库', description: '导入和维护可供多个实体使用的世界书。', saveMode: 'global' },
  editor: { description: '从共享库多选世界书，按关键词或常驻规则将资料加入上下文。', category: 'content', variables: [], hints: ['扫描条数按参与请求的普通消息计算。条目可设独立扫描深度。'], fields: [
    { key: 'bookIds', label: '默认世界书', kind: 'world-book-picker' },
    { key: 'scanDepth', label: '默认扫描消息条数', kind: 'number', min: 0 },
  ] },
  publishContent: (config, scope) => {
    const names = new Map(scope.worldBooks?.map(book => [book.id, book.name]))
    return [{ key: 'books', label: '所选世界书', kind: 'list', ...(config.bookIds.every(id => names.has(id)) ? { value: config.bookIds.map(id => names.get(id)!) } : { issue: '所选世界书不存在' }) }]
  },
  contributeContext: (config, scope) => config.bookIds.flatMap((id) => {
    const book = scope.worldBooks?.find((item) => item.id === id)
    if (!scope.worldBooks) return []
    if (!book) throw new Error(`选中的世界书已不存在（${id}），请重新选书`)
    return book.entries.map((entry): Contribution => ({
      contributionId: `${book.id}/${entry.id}`, name: `${book.name} · ${entry.name}`, text: entry.content,
      mode: modeFor(entry), template: entry.template,
      reference: {
        bookId: book.id, entryName: entry.name, order: entry.order,
        ...(entry.position === 'before-character' ? { relativeTo: 'before' } : entry.position === 'after-character' ? { relativeTo: 'after' } : {}),
        ...(entry.importInfo?.pending ? { inactive: 'unsupported' } : !entry.enabled ? { inactive: 'source-disabled' } : {}),
        ...(!entry.constant ? { condition: {
          keys: entry.keys, secondaryKeys: entry.secondaryKeys, logic: entry.logic, depth: entry.scanDepth ?? config.scanDepth,
          caseSensitive: entry.caseSensitive, wholeWords: entry.wholeWords,
        } } : {}),
      },
    }))
  }),
}
