import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  defaultWorldBookEntry, hasWorldBookActivationDirective, isSpecialWorldBookKey,
  worldBookImportIssues, worldBookScanDepth, type KeywordLogic, type WorldBook, type WorldBookEntry,
} from '@chatsupi/core/world-books'

import { templateReferences } from '@chatsupi/core/templates'

const rowSchema = z.object({
  comment: z.string().optional(), content: z.string(), key: z.array(z.string()).optional(), keysecondary: z.array(z.string()).optional(),
  constant: z.boolean().optional(), disable: z.boolean().optional(), selective: z.boolean().optional(), selectiveLogic: z.number().int().optional(),
  order: z.number().int().optional(), position: z.number().int().optional(), role: z.number().int().optional(), depth: worldBookScanDepth.optional(),
  scanDepth: worldBookScanDepth.nullable().optional(), caseSensitive: z.boolean().nullable().optional(), matchWholeWords: z.boolean().nullable().optional(),
  vectorized: z.boolean().optional(), useProbability: z.boolean().optional(), probability: z.number().optional(), group: z.string().optional(),
}).passthrough()
const sourceSchema = z.object({ entries: z.record(z.string(), rowSchema) })
const logics: KeywordLogic[] = ['and-any', 'not-all', 'not-any', 'and-all']
const keys = (value: string[] | undefined) => (value ?? []).map((key) => key.trim()).filter(Boolean)

function convert(row: z.infer<typeof rowSchema>, uid: string): WorldBookEntry {
  const primary = keys(row.key)
  const secondary = row.selective === false ? [] : keys(row.keysecondary)
  const warnings: string[] = []
  let pending = false
  const unsupported = (issue: keyof typeof worldBookImportIssues) => {
    warnings.push(worldBookImportIssues[issue][0])
    pending = true
  }
  let position: WorldBookEntry['position'] = 'history-start'
  switch (row.position ?? 0) {
    case 0: position = 'before-character'; warnings.push('映射为系统区的角色设定之前'); break
    case 1: position = 'after-character'; warnings.push('映射为系统区的角色设定之后'); break
    case 4:
      if (row.role === 1) position = 'depth-user'
      else if (row.role === 2) position = 'depth-assistant'
      else unsupported('systemPlacement')
      break
    default: unsupported('placement')
  }
  if (!row.constant && [...primary, ...secondary].some(isSpecialWorldBookKey)) unsupported('specialKey')
  if (!row.constant && !primary.length) unsupported('missingKey')
  if (!row.constant && secondary.length && !logics[row.selectiveLogic ?? 0]) unsupported('keywordLogic')
  if (row.vectorized) unsupported('vector')
  if (row.useProbability !== false && row.probability !== undefined && row.probability !== 100) unsupported('probability')
  if (row.group?.trim()) unsupported('group')
  if ([row.sticky, row.cooldown, row.delay, row.delayUntilRecursion].some(Boolean)) unsupported('timing')
  if ([row.matchPersonaDescription, row.matchCharacterDescription, row.matchCharacterPersonality, row.matchCharacterDepthPrompt, row.matchScenario, row.matchCreatorNotes].some(Boolean)) unsupported('extraSources')
  const nonempty = (value: unknown) => Array.isArray(value) && value.length > 0
  const filter = row.characterFilter as { names?: unknown; tags?: unknown } | undefined
  if ([row.triggers, row.characterFilterNames, row.characterFilterTags, filter?.names, filter?.tags].some(nonempty)) unsupported('characterFilter')
  if (row.automationId) unsupported('automation')
  if (hasWorldBookActivationDirective(row.content)) unsupported('directive')
  let template = row.content.includes('{{')
  try { templateReferences(row.content) } catch { template = false; unsupported('macro') }
  return {
    ...defaultWorldBookEntry, id: randomUUID(), name: (row.comment?.trim() || primary[0] || `条目 ${uid}`).slice(0, 120),
    content: row.content, keys: primary, secondaryKeys: secondary, constant: row.constant ?? false, enabled: !row.disable,
    logic: logics[row.selectiveLogic ?? 0] ?? 'and-any', order: row.order ?? 100, position, depth: row.depth ?? 4,
    scanDepth: row.scanDepth ?? null, caseSensitive: row.caseSensitive ?? false, wholeWords: row.matchWholeWords ?? false,
    template, importInfo: { source: JSON.stringify(row, null, 2), warnings, pending },
  }
}

export function importSillyTavernWorldBook(filename: string, text: string): WorldBook {
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error('文件不是有效的 JSON') }
  const parsed = sourceSchema.safeParse(json)
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.map(String).join('.')
    throw new Error(`不是有效的酒馆独立世界书${path ? `（${path}）` : ''}`)
  }
  return {
    id: randomUUID(), name: (filename.replace(/\.json$/iu, '').trim() || '导入的世界书').slice(0, 120),
    entries: Object.entries(parsed.data.entries).map(([uid, row]) => convert(row, uid)),
  }
}
