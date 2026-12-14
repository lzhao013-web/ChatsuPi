import { z } from 'zod'
import { generalWords } from './general-words'

export const maxRandomWeight = 1_000_000
export const maxRandomDraws = 1000

export function randomWeightTotalIssue(total: number): string | undefined {
  if (!total) return '至少一个选项的权重须大于 0'
  if (total > 0xffffffff) return '总权重不能超过 4294967295，请按比例缩小权重'
}

const randomEntrySchema = z.strictObject({
  text: z.string().trim().min(1, '选项不能为空').max(4096, '选项不能超过 4096 个字符').regex(/^[^\r\n]+$/, '每个选项只能有一行'),
  weight: z.number().int().min(0).max(maxRandomWeight).default(1).describe('相对权重，0 表示不参与抽取，省略为 1'),
})
export type RandomEntry = z.infer<typeof randomEntrySchema>

export const randomSourceSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1, '请填写随机源名称').max(120, '随机源名称不能超过 120 个字符').refine(name => !/[{}\r\n]|::|:$/u.test(name), '随机源名称不能含花括号、换行或双冒号，也不能以冒号结尾'),
  entries: z.array(randomEntrySchema).min(1, '请至少添加一个选项'),
}).superRefine(({ entries }, ctx) => {
  const seen = new Set<string>()
  let total = 0
  for (const [i, entry] of entries.entries()) {
    if (seen.has(entry.text)) {
      ctx.addIssue({ code: 'custom', path: ['entries'], message: `第 ${i + 1} 项与前面的选项重复，请合并并调整权重` })
      return
    }
    seen.add(entry.text)
    total += entry.weight
  }
  const issue = randomWeightTotalIssue(total)
  if (issue) ctx.addIssue({ code: 'custom', message: issue })
})
export type RandomSource = z.infer<typeof randomSourceSchema>

export const builtinRandomSource: RandomSource = {
  id: '06760656-c625-4573-a40d-367295da0af4', name: '通用词库', entries: generalWords.map(text => ({ text, weight: 1 })),
}
export const randomSourcesSchema = z.array(randomSourceSchema).superRefine((sources, ctx) => {
  const names = new Set([builtinRandomSource.name]), ids = new Set([builtinRandomSource.id])
  for (const [i, { name, id }] of sources.entries()) {
    if (names.has(name)) ctx.addIssue({ code: 'custom', path: [i, 'name'], message: `随机源名称「${name}」已被使用` })
    if (ids.has(id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: '随机源 ID 重复' })
    names.add(name); ids.add(id)
  }
})

export const randomSourceGuide = `{{random.from::通用词库::5}} 从内置词库按权重抽 5 项，用顿号连接。按名称引用随机源，省略数量时抽 1 项，最多 ${maxRandomDraws} 项。默认同一次抽取不重复，末尾加 ::repeat 允许重复。少量选项可直接写 {{random.weighted::70::普通::25::稀有::5::传说}}，权重与选项成对填写，只展开抽中的选项，无需建库。两种宏的权重均为 0 至 ${maxRandomWeight} 的整数，0 不参与，至少一项大于 0。`
