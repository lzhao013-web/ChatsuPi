import { z } from 'zod'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { instantiatePreset } from '@chatsupi/core/presets'
import type { ModuleInstance } from '@chatsupi/core/chat-contracts'
import { change, instructionModule, output } from './configuration-changes'
import type { ConfigurationActions } from './configuration-tools'
import { contextText } from './context-text'
import { parseToolArguments } from './tool-arguments'

const name = z.string().trim().min(1).max(120)
const instructionArgs = z.strictObject({
  target: name.describe('实体 ID 或准确名称。'),
  instruction: name.optional().describe('默认省略：自动定位唯一的系统文本，多项由用户点选，无需预查。用户指定某条时才填实例 ID 或准确名称。'),
  operation: z.enum(['append', 'replace_text', 'replace', 'create']).optional(),
  match: z.string().min(1).optional().describe('仅 replace_text 必填，逐字匹配的唯一原文。'),
  text: z.string().describe('只填新文字。append 自动另起一行，无需加前导换行。局部删除填空字符串。'),
  name: name.optional().describe('仅 create 可指定独立规则的名称。'),
}).superRefine((a, ctx) => {
  if ((a.operation === 'replace_text') !== (a.match !== undefined)) ctx.addIssue({ code: 'custom', message: '仅 replace_text 必须提供 match。' })
  if (!a.text && a.operation !== 'replace_text') ctx.addIssue({ code: 'custom', message: '请提供规则正文。' })
  if (a.operation === 'create' ? a.instruction : a.name) ctx.addIssue({ code: 'custom', message: '新建独立规则用 name，编辑已有规则用 instruction。' })
})
const systemText = (i: ModuleInstance) => i.moduleId === contextText.moduleId && i.config.role === 'system'
const operations = { append: '追加', replace_text: '局部替换', replace: '替换全文', create: '新增' }

function edit(before: string, { operation, match, text }: z.infer<typeof instructionArgs>) {
  if (operation === 'append') return before + (before && !before.endsWith('\n') ? '\n' : '') + text
  if (operation !== 'replace_text' || !match) return text
  const at = before.indexOf(match)
  if (at < 0 || at !== before.lastIndexOf(match)) {
    throw new ToolError('match 必须在目标规则中恰好出现一次。请核对原文或扩大匹配片段，不要改用全文替换。')
  }
  return before.slice(0, at) + text + before.slice(at + match.length)
}

export function entityInstruction(actions: ConfigurationActions): ToolContribution {
  return {
    toolId: 'default-rule', scope: async () => '修改实体默认回答规则，不覆盖会话的局部编辑',
    resolveTargets: raw => {
      const a = parseToolArguments(instructionArgs, raw)
      return actions.resources('entity', a.target).flatMap(r => {
        const rules = actions.entity(r.id).instances.filter(systemText)
        const label = `实体：${r.label}`
        if (a.operation === 'create' || (!rules.length && !a.instruction && a.operation !== 'replace_text')) {
          return [{ ...r, label, args: { ...a, target: r.id } }]
        }
        const exact = rules.find(i => i.instanceId === a.instruction)
        const candidates = exact ? [exact] : rules.filter(i => !a.instruction || i.name === a.instruction)
        return candidates.map(i => ({ ...r, label: `${label} / ${i.name}`, id: `${r.id}:${i.instanceId}`,
          args: { ...a, target: r.id, instruction: i.instanceId } }))
      })
    },
    tool: {
      name: 'set_entity_instruction', label: '修改实体默认回答规则',
      description: '给实体加要求用 append，改一处用 replace_text，新建独立规则用 create。仅明确重写全文用 replace（旧调用省略即替换）。保留模板开关。没有系统文本时可新增普通规则。只改一段单聊用 add_session_instruction。',
      parameters: z.toJSONSchema(instructionArgs, { io: 'input' }),
      preparationCheck: raw => {
        const args = parseToolArguments(instructionArgs, raw)
        if (args.operation === 'replace_text') return {
          scope: `在本机检查这段文字是否唯一匹配：${JSON.stringify(args.match)}`,
          notice: '模型会知道能否唯一匹配，不会收到原文。匹配后还需核对修改预览。', onceLabel: '允许检查匹配',
        }
      },
      prepareChange: async raw => {
        const args = parseToolArguments(instructionArgs, raw), entity = actions.entity(args.target)
        const prior = entity.instances.find(i => i.instanceId === args.instruction && systemText(i))
        if (!prior && (args.instruction || args.operation === 'replace_text' || (args.operation !== 'create' && entity.instances.some(systemText)))) {
          throw new ToolError('目标规则已变化，请重新选择规则。', { code: 'version_conflict' })
        }
        const before = prior?.config.text
        if (prior && typeof before !== 'string') throw new ToolError('规则正文配置异常，请先修复。', { code: 'unavailable' })
        const text = edit(typeof before === 'string' ? before : '', args)
        const operation = prior ? args.operation ?? 'replace' : 'create'
        const instance = prior ? { ...prior, config: { ...prior.config, text } }
          : instantiatePreset({ modules: [{ ...instructionModule(text), name: args.name ?? '回答规则' }] })[0]
        const instances = prior ? entity.instances.map(i => i === prior ? instance : i) : [...entity.instances, instance]
        const effect = prior ? '已纳入且跟随默认值的会话使用新正文，已有覆盖保留。' : '新会话默认纳入，已有会话不自动纳入。'
        const preview = prior ? `${operations[operation]}「${instance.name}」的默认正文。${effect}\n\n原文：\n${before}\n\n新正文：\n${text}`
          : `新增系统文本「${instance.name}」，不展开宏。${effect}\n\n${text}`
        return change(`修改「${entity.name}」的默认回答规则`, preview, async () => {
          await actions.saveEntity(entity, { instances })
          return output(effect, { entityId: entity.id }, { operation, instanceId: instance.instanceId })
        })
      },
    },
  }
}
