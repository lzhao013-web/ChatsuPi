import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { regexRuleSchema, type RegexRule } from '@chatsupi/core/regex-contracts'

const sourceRule = z.object({
  id: z.string().optional(), scriptName: z.string().optional(), findRegex: z.string().max(4114), replaceString: z.string().max(65536).optional(),
  disabled: z.boolean().optional(), placement: z.array(z.number()).optional(), markdownOnly: z.boolean().optional(), promptOnly: z.boolean().optional(),
  minDepth: z.number().int().nonnegative().nullable().optional(), maxDepth: z.number().int().nonnegative().nullable().optional(),
  trimStrings: z.array(z.string()).optional(), substituteRegex: z.number().optional(), runOnEdit: z.boolean().optional(),
}).passthrough()
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** 识别酒馆与 SPreset 的数据格式，不按预设名或提示词标识符筛选正文。 */
export function importPresetRegex(json: unknown): { rules: RegexRule[]; notes: string[] } {
  const root = object(json), extensions = object(root?.extensions)
  const sources: { label: string; value: unknown }[] = []
  if (Array.isArray(extensions?.regex_scripts)) sources.push({ label: 'extensions.regex_scripts', value: extensions.regex_scripts })
  const binding = (value: unknown) => object(object(value)?.RegexBinding)?.regexes
  const addBinding = (label: string, value: unknown) => { const rules = binding(value); if (Array.isArray(rules)) sources.push({ label, value: rules }) }
  addBinding('extensions.SPreset', extensions?.SPreset)
  if (Array.isArray(root?.prompts)) for (const prompt of root.prompts) {
    const entry = object(prompt)
    if (typeof entry?.content !== 'string' || !/^\s*\{\s*"/u.test(entry.content)) continue
    // 提示词可以是普通文字或 JSON 数据，只有成功解析的标准 RegexBinding 才作为规则来源。
    let parsed: unknown
    try { parsed = JSON.parse(entry.content) } catch { continue }
    addBinding(`prompts.${String(entry.identifier)}`, parsed)
  }
  const rules: RegexRule[] = [], notes: string[] = [], identities = new Map<string, { fingerprint: string; index: number }[]>()
  let duplicates = 0, overflow = 0
  for (const source of sources) for (const [index, raw] of (source.value as unknown[]).entries()) {
    if (rules.length >= 100) { overflow++; continue }
    const parsed = sourceRule.safeParse(raw)
    const label = `${source.label}[${index}]`
    if (!parsed.success) { notes.push(`${label} 结构无效，保留在来源 JSON，未生成可执行规则。`); continue }
    const row = parsed.data, warnings: string[] = []
    let pattern = row.findRegex, flags = ''
    if (pattern.startsWith('/')) {
      const end = pattern.lastIndexOf('/')
      if (end <= 0) warnings.push('正则定界符无效')
      else { flags = pattern.slice(end + 1); pattern = pattern.slice(1, end) }
    }
    if (row.placement && (!row.placement.includes(2) || row.placement.some((value) => value !== 2))) warnings.push('只支持模型回复位置 placement=[2]')
    if (row.trimStrings?.length) warnings.push('不支持 trimStrings')
    if (row.substituteRegex) warnings.push('不支持动态替换正则表达式')
    if (row.runOnEdit === false) warnings.push('不支持仅在初次生成时处理，编辑后总会从原文重新处理')
    try { new RegExp(pattern, flags) } catch (error) { warnings.push(error instanceof Error ? error.message : '表达式无效') }
    const target = row.markdownOnly && !row.promptOnly ? 'display' : row.promptOnly && !row.markdownOnly ? 'context' : 'both'
    const base = { name: (row.scriptName?.trim() || `导入规则 ${rules.length + 1}`).slice(0, 120), enabled: !row.disabled && !warnings.length,
      pattern, flags, replacement: row.replaceString ?? '', target, minDepth: row.minDepth ?? null, maxDepth: row.maxDepth ?? null }
    const fingerprint = JSON.stringify({ ...base, name: row.scriptName?.trim() || '', enabled: !row.disabled, warnings })
    const identity = row.id ? `id:${row.id}` : `content:${fingerprint}`
    const previous = identities.get(identity) ?? []
    if (previous.some((item) => item.fingerprint === fingerprint)) { duplicates++; continue }
    const converted = regexRuleSchema.safeParse({ id: randomUUID(), ...base })
    if (!converted.success) { notes.push(`${label} 超出规则限制或深度无效，原始配置保留在来源 JSON。`); continue }
    const rule = converted.data
    if (previous.length) {
      rule.enabled = false
      for (const item of previous) rules[item.index].enabled = false
      notes.push(`正则「${rule.name}」的来源 ID 存在冲突版本，全部保留并停用，请在正则模块中选择启用。`)
    }
    if (warnings.length) notes.push(`正则「${rule.name}」已保留但停用：${warnings.join('，')}。`)
    previous.push({ fingerprint, index: rules.length }); identities.set(identity, previous); rules.push(rule)
  }
  if (overflow) notes.push(`达到 100 条规则上限，剩余 ${overflow} 个来源条目仅保留在来源 JSON，其中可能包含重复规则。`)
  if (sources.length) notes.unshift(`已转换 ${rules.length} 条正则规则，去重 ${duplicates} 条。显示与上下文用途独立，HTML 仍按普通文本渲染。`)
  return { rules, notes }
}
