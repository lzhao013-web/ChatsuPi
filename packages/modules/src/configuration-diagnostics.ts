import { z } from 'zod'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { output } from './configuration-changes'
import type { ConfigurationActions } from './configuration-tools'
import { parseToolArguments } from './tool-arguments'

const query = z.strictObject({
  scope: z.literal('session'),
  target: z.string().trim().min(1).max(120).describe('会话 ID 或准确名称，优先用引用或工具结果里的会话 ID。'),
  memberId: z.uuid().optional().describe('多人会话必填，先查 session / roster。单聊省略。'),
  capability: z.string().trim().max(80).regex(/^[a-zA-Z0-9_-]+$/u).describe('模块 ID（如 file-tools、context-text、memory、world-books），或 model 查发言模型来源、preset 查预设关系。'),
  instanceId: z.uuid().optional().describe('仅诊断此模块实例。省略时检查同类实例。'),
}).refine(a => !a.instanceId || !['model', 'preset'].includes(a.capability), 'model 和 preset 不接受 instanceId。')

export function configurationDiagnostics(actions: ConfigurationActions): ToolContribution {
  return {
    toolId: 'diagnose',
    resolveTargets: raw => {
      const args = parseToolArguments(query, raw)
      return actions.settings.targets('session', args.target).map(t => ({ ...t, args: { ...args, target: t.id } }))
    },
    scope: async raw => {
      const { scope, target, memberId, capability, instanceId } = parseToolArguments(query, raw)
      const name = actions.settings.readMember({ scope, target, memberId, mode: 'value', path: ['context'] })
      return `只读诊断 ${capability}${memberId ? ` · 成员「${name}」（${memberId}）` : ''}${instanceId ? ` · 实例 ${instanceId}` : ''}`
    },
    tool: {
      name: 'diagnose_configuration', label: '诊断会话配置',
      description: '排查会话或成员的配置为何没生效，单独调用即可。已含装配、纳入、启停、正文覆盖、工具可见性、记忆范围或世界书命中统计。context-text 的 system 是系统区，history 是历史区。依据已保存的上下文，不含草稿、正文、路径或凭据。',
      parameters: z.toJSONSchema(query, { io: 'input' }),
      approvalPolicy: (raw, target) => {
        const { scope, memberId, capability, instanceId, target: id } = parseToolArguments(query, raw)
        const session = target ? `${target.label}（${target.id.slice(-8)}）` : id
        return { rules: [{ range: 'resource', durations: ['run', 'session'], identity: [scope, memberId ?? null, capability, instanceId ?? null],
          scope: `诊断${session}${memberId ? ` · 成员 ${memberId}` : ''} · ${capability}${instanceId ? ` · 实例 ${instanceId}` : ''}`,
        }], notice: '仅将本项生效状态和原因发给当前模型。不会修改配置、执行被诊断的工具或授予它权限。' }
      },
      execute: async (_call, raw) => {
        const { target, memberId, capability, instanceId } = parseToolArguments(query, raw)
        try {
          return output(JSON.stringify(await actions.diagnose({ target, memberId, capability, instanceId })))
        } catch (error) {
          if (error instanceof ToolError) throw error
          // 配置文件、模板或编译器的原始报错可能包含路径或正文。
          throw new ToolError('无法诊断此会话，请在本机检查目标配置和上下文预览。')
        }
      },
    },
  }
}
