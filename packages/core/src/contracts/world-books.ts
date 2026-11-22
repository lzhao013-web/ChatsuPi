import { z } from 'zod'

export const worldBookImportLimit = 16 * 1024 * 1024
export const worldBookScanDepth = z.number().int().nonnegative()
const name = z.string().trim().min(1).max(120)
const id = z.uuid()
export const worldBookIds = z.array(id).refine((ids) => new Set(ids).size === ids.length, '不能重复选择同一本世界书')
export const worldBookPositions = ['before-character', 'after-character', 'history-start', 'depth-user', 'depth-assistant'] as const
export const keywordLogics = ['and-any', 'and-all', 'not-any', 'not-all'] as const
export const worldBookEntrySchema = z.object({
  id, name, content: z.string(), enabled: z.boolean(), constant: z.boolean(),
  keys: z.array(z.string()), secondaryKeys: z.array(z.string()), logic: z.enum(keywordLogics),
  caseSensitive: z.boolean(), wholeWords: z.boolean(), scanDepth: worldBookScanDepth.nullable(),
  order: z.number().int(), position: z.enum(worldBookPositions), depth: worldBookScanDepth, template: z.boolean(),
  importInfo: z.object({ source: z.string(), warnings: z.array(z.string()), pending: z.boolean() }).strict().optional(),
}).strict()
export const worldBookSchema = z.object({ id, name, entries: z.array(worldBookEntrySchema) }).strict().superRefine((book, ctx) => {
  if (new Set(book.entries.map((entry) => entry.id)).size !== book.entries.length) ctx.addIssue({ code: 'custom', message: '世界书条目 ID 重复' })
})
export type WorldBook = z.infer<typeof worldBookSchema>
export type WorldBookEntry = z.infer<typeof worldBookEntrySchema>
export interface WorldBookActivity {
  id: string
  name: string
  entries: { id: string; name: string; reason: 'constant' | { keyword: string; message: number | 'draft' } }[]
}
export type WorldBookPreview = { ok: true; books: WorldBookActivity[] } | { ok: false; error: string }

// 原因文字已随导入数据保存，保留这些键以兼容已有条目。
export const worldBookImportIssues = {
  systemPlacement: ['不支持在历史中途插入 system 消息，请选择注入位置', '核对「注入位置」。采用后不会在历史中途插入系统消息。'],
  placement: ['原插入位置不可用，请选择注入位置', '核对「注入位置」。采用后使用当前所选的位置。'],
  specialKey: ['关键词包含正则或宏，请改成普通关键词', '原正则或宏不会参与匹配。'],
  missingKey: ['缺少主关键词', '关键词激活至少需要一个主关键词。'],
  keywordLogic: ['副关键词逻辑未知', '核对「副关键词条件」。采用后按当前所选条件匹配。'],
  vector: ['原条目使用向量匹配', '核对「激活方式」。采用后不再用向量相似度匹配。'],
  probability: ['原条目设置了触发概率', '采用后不再按概率筛选，满足当前激活条件即可触发。'],
  group: ['原条目使用互斥组', '采用后不再与组内其他条目互斥。'],
  timing: ['原条目使用时序或递归触发条件', '采用后不再使用粘滞、冷却、延迟或递归条件。'],
  extraSources: ['原条目使用额外匹配来源', '采用后只扫描参与请求的普通对话消息，不再搜索角色描述等额外来源。'],
  characterFilter: ['原条目限制了角色或生成方式', '采用后不再按原角色或生成方式筛选。'],
  automation: ['原条目关联了自动化脚本', '采用后不会运行原条目关联的脚本。'],
  directive: ['正文开头含有酒馆激活指令', '采用后只按当前激活方式处理，不执行原指令。'],
  macro: ['正文含有不支持的酒馆宏，原文已保留', '支持名称、注释、随机和会话变量宏。请修正未知宏或语法错误。'],
} as const

export const isSpecialWorldBookKey = (key: string) => /^\/.*\/[a-z]*$/isu.test(key.trim()) || key.includes('{{')
export const hasWorldBookActivationDirective = (content: string) => /^@@(?:activate|dont_activate)(?:\s|$)/u.test(content.trimStart())

export type KeywordLogic = z.infer<typeof worldBookEntrySchema.shape.logic>
export const defaultWorldBookEntry = {
  name: '未命名条目', content: '', enabled: true, constant: false, keys: [], secondaryKeys: [], logic: 'and-any',
  caseSensitive: false, wholeWords: false, scanDepth: null, order: 100, position: 'before-character', depth: 4, template: false,
} satisfies Omit<WorldBookEntry, 'id'>
