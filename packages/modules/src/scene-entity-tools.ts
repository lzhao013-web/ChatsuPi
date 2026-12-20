import { z } from 'zod'
import type { MemberScope } from '@chatsupi/core/chat'
import type { ModuleInstance } from '@chatsupi/core/chat-contracts'
import { replyDisplayModeSchema } from '@chatsupi/core/configuration'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { instantiatePreset, remapConfig, templatesFromInstances } from '@chatsupi/core/presets'
import type { ConfigurationActions } from './configuration-tools'
import { change, output } from './configuration-changes'
import { sceneMemberImages } from './scene-member-images'
import { parseToolArguments } from './tool-arguments'

const administration = ['configuration-tools', 'scene-member-management']
const entityId = z.uuid()
const name = z.string().trim().min(1).max(120)
const target = z.enum(['entity', 'scene']).optional().describe('默认修改本场景专属实体原件或通用实体的场景覆盖。scene 指场景覆盖，entity 只可用于本场景专属实体。')
const inspect = z.strictObject({ entityId: entityId.optional(), moduleId: z.string().optional() })
const copy = z.strictObject({ entityId, name })
const remove = z.strictObject({ entityId })
const settings = z.strictObject({ entityId, target, name: name.nullable().optional(), replyDisplayMode: replyDisplayModeSchema.nullable().optional(),
  group: z.string().trim().min(1).max(60).nullable().optional(), modelProfileId: z.uuid().nullable().optional() })
const modules = z.strictObject({ entityId, target, action: z.enum(['add', 'update', 'remove', 'move', 'follow']),
  instanceId: z.uuid().optional(), moduleId: z.string().min(1).max(80).optional(), name: name.optional(), enabled: z.boolean().optional(),
  position: z.number().int().positive().optional().describe('从 1 开始的新位置。'),
  config: z.record(z.string(), z.unknown()).optional().describe('配置对象，按顶层字段合并。嵌套对象或数组需完整提供。'),
  replaceConfig: z.boolean().optional().describe('用 config 完整替换原配置。') })

export const memberPermissions = {
  inspectMember: z.boolean().default(false), editMember: z.boolean().default(false), editImages: z.boolean().default(false),
  manageModules: z.boolean().default(false), copyMember: z.boolean().default(false), deleteMember: z.boolean().default(false),
}

type Access = ConfigurationActions['members']
function moduleTool(access: Access, source: MemberScope): ToolContribution {
  return { toolId: 'manage-modules', scope: async () => '修改场景成员装配，不授予工具权限', tool: {
    name: 'manage_scene_member_module', label: '管理成员模块', parameters: z.toJSONSchema(modules),
    description: '先用 inspect_scene_member 查询模块和实例。add 传 moduleId。update 可改 name、enabled、config。move 用 position 排序。remove 卸载。除 add 和 follow 外均需 instanceId。follow 放弃独立装配，恢复跟随实体。不能新增、启用或修改管理工具。',
    prepareChange: async raw => {
      const args = parseToolArguments(modules, raw)
      const { action, entityId, instanceId, moduleId, position, config, name, enabled } = args
      if (action === 'follow' && args.target === 'entity') throw new ToolError('只有场景覆盖可以恢复跟随。')
      if (action !== 'add' && moduleId || action === 'add' && instanceId) throw new ToolError('新增使用 moduleId，编辑已有模块使用 instanceId。')
      if (action !== 'move' && position !== undefined) throw new ToolError('调整顺序请单独使用 move。')
      if (action !== 'add' && action !== 'update' && (config || name || enabled !== undefined)) throw new ToolError('只有新增或修改时可以提供配置。')
      if (args.replaceConfig && !config) throw new ToolError('替换配置时请完整提供 config。')
      if (action === 'update' && !name && enabled === undefined && !config) throw new ToolError('请指定要修改的名称、启停或配置。')
      let result: ModuleInstance | undefined
      const plan = access.prepareProfile(source, entityId, (member, before) => {
        if (action === 'follow') {
          if (!before.instances) throw new ToolError('该成员已跟随原实体装配。')
          const profile = { ...before }
          delete profile.instances
          return { profile, summary: '放弃独立装配，恢复跟随实体。' }
        }
        const existing = before.instances ?? member.instances
        const index = existing.findIndex(i => i.instanceId === instanceId)
        if (action !== 'add' && index < 0) throw new ToolError('找不到成员的模块实例，请重新核对 instanceId。')
        const instances = before.instances ? [...existing] : instantiatePreset({ modules: templatesFromInstances(existing) })
        // 首次独立装配会换用新 ID。模型参数仍引用查询时的原实例。
        const patch = structuredClone(config ?? {})
        if (!before.instances) {
          const ids = new Map(existing.map((i, n) => [i.instanceId, instances[n].instanceId]))
          remapConfig(patch, id => ids.get(id) ?? id, id => id)
        }
        if (!before.instances && instances.some(i => administration.includes(i.moduleId) && i.enabled)) {
          throw new ToolError('不能借复制装配重新启用管理权限，请先在场景设置中为该成员单独配置模块。')
        }
        let summary: string
        if (action === 'remove') {
          const [removed] = instances.splice(index, 1)
          summary = '卸载「' + removed.name + '」。'
        } else if (action === 'move') {
          if (!position || position > instances.length) throw new ToolError('请指定装配清单内的有效位置。')
          const [moved] = instances.splice(index, 1)
          instances.splice(position - 1, 0, moved)
          result = moved
          summary = `将「${moved.name}」移动到第 ${position} 位。`
        } else if (action === 'add') {
          const descriptor = access.memberCatalog(source).modules.find(m => m.moduleId === moduleId)
          if (!descriptor || administration.includes(descriptor.moduleId)) throw new ToolError('不能装配管理工具、场景专用模块或未知模块。')
          result = { instanceId: crypto.randomUUID(), moduleId: descriptor.moduleId, configVersion: descriptor.configVersion,
            name: name ?? descriptor.name, enabled: enabled ?? true, config: args.replaceConfig ? patch : { ...descriptor.defaultConfig, ...patch } }
          instances.push(result)
          summary = '新增模块：\n' + JSON.stringify(result, null, 2)
        } else {
          const old = instances[index]
          if (administration.includes(old.moduleId)) throw new ToolError('不能修改管理工具。')
          result = { ...old, name: name ?? old.name, enabled: enabled ?? old.enabled, config: args.replaceConfig ? patch : { ...old.config, ...patch } }
          instances[index] = result
          summary = `修改「${old.name}」：\n${JSON.stringify(result, null, 2)}`
        }
        return { profile: { ...before, instances }, summary: `${summary}\n不授予工具执行权限。` }
      }, action === 'follow' ? 'scene' : args.target ?? 'auto')
      const proposal = change('管理成员模块', plan.text, () => {
        plan.apply()
        return output('已安排修改成员装配，发言结束后生效。', { entityId }, { status: 'scheduled',
          instanceId: result?.instanceId })
      })
      if (proposal.preview.kind === 'configuration' && (action === 'remove' || action === 'follow')) proposal.preview.confirmOnce = '确认移除模块及其覆盖'
      return proposal
    },
  } }
}

export function sceneEntityTools(access: Access, source: MemberScope, config: z.infer<z.ZodObject<typeof memberPermissions>>) {
  const tools: ToolContribution[] = []
  if (config.inspectMember) tools.push({ toolId: 'inspect-member', scope: async raw => {
    const { entityId } = parseToolArguments(inspect, raw)
    if (!entityId) return '查看可装配模块及可选发言模型的名称和 ID'
    const { member } = access.inspectMember(source, entityId)
    return `查看「${member.name}」（${entityId}）的角色正文、模块配置（含初始记忆）、图片素材和发言设置，不读取聊天和动态记忆`
  }, tool: {
    name: 'inspect_scene_member', label: '查看成员配置', parameters: z.toJSONSchema(inspect),
    description: '指定 entityId 查看本场生效的成员配置、模块实例和图片素材（imageLibrary[].id 为 assetId），专属实体另含原件。含本轮已批准的待生效修改。省略 entityId 查模块和模型目录，再传 moduleId 查默认配置和字段。',
    execute: async (_, raw) => {
      const { entityId, moduleId } = parseToolArguments(inspect, raw)
      if (entityId) return output(JSON.stringify(access.inspectMember(source, entityId)))
      const { models, modules } = access.memberCatalog(source)
      const available = modules.filter(m => !administration.includes(m.moduleId))
      if (!moduleId) return output(JSON.stringify({ models, modules: available.map(({ moduleId, name, repeatable }) => ({ moduleId, name, repeatable })) }))
      const descriptor = available.find(m => m.moduleId === moduleId)
      if (!descriptor) throw new ToolError('未找到可装配模块。')
      return output(JSON.stringify(descriptor))
    },
  } })
  if (config.editMember) tools.push({ toolId: 'settings', scope: async () => '配置成员名称、分组、回复展示与发言模型', tool: {
    name: 'configure_scene_member', label: '配置场景成员', parameters: z.toJSONSchema(settings),
    description: '修改成员名称、回复展示。分组 group、发言模型 modelProfileId 仅在场景内设置，传这两项时默认 target=scene。场景覆盖传 null 恢复跟随或清空分组。可用模型见 inspect_scene_member。',
    prepareChange: async raw => {
      const { entityId, target, ...fields } = parseToolArguments(settings, raw)
      if (!Object.keys(fields).length) throw new ToolError('请指定要修改的字段。')
      const scoped = fields.group !== undefined || fields.modelProfileId !== undefined || Object.values(fields).includes(null)
      if (scoped && target === 'entity') throw new ToolError('分组、发言模型和恢复跟随只适用于场景覆盖。')
      const plan = access.prepareProfile(source, entityId, (_, before) => {
        const profile = { ...before }
        if (fields.name !== undefined) profile.name = fields.name ?? undefined
        if (fields.group !== undefined) profile.group = fields.group ?? undefined
        if (fields.replyDisplayMode !== undefined) profile.replyDisplayMode = fields.replyDisplayMode ?? undefined
        if (fields.modelProfileId !== undefined) profile.modelProfileId = fields.modelProfileId ?? undefined
        const model = fields.modelProfileId && access.memberCatalog(source).models.find(m => m.id === fields.modelProfileId)
        return { profile, summary: `修改字段：${JSON.stringify(fields)}${model ? `\n今后发言时将上下文发送给模型「${model.name}」。` : ''}` }
      }, target ?? (scoped ? 'scene' : 'auto'))
      return change('配置场景成员', plan.text, () => { plan.apply(); return output('已安排修改成员设置，发言结束后生效。') })
    },
  } })
  if (config.editImages) tools.push(...sceneMemberImages(access, source))
  if (config.manageModules) tools.push(moduleTool(access, source))
  if (config.copyMember) tools.push({ toolId: 'copy-member', scope: async () => '复制当前场景中的成员为新的专属实体', tool: {
    name: 'copy_scene_member', label: '复制场景成员', parameters: z.toJSONSchema(copy),
    description: '复制本场生效的成员配置、外观、素材和非管理模块。新实体专属于当前场景，不复制聊天、动态记忆、授权，不自动登场。',
    prepareChange: async raw => {
      const { entityId, name } = parseToolArguments(copy, raw)
      const plan = access.prepareCopy(source, entityId, name, administration)
      return change('复制场景成员', plan.text, () => output('已复制为本场专属实体。', plan.apply()))
    },
  } })
  if (config.deleteMember) tools.push({ toolId: 'delete-member', scope: async () => '删除本场景专属实体，不删除任何会话', tool: {
    name: 'delete_scene_member', label: '删除场景专属实体', parameters: z.toJSONSchema(remove),
    description: '仅在用户明确要求删除专属实体时使用。不能删除通用实体。只想让角色离场请用 dismiss_scene_member。',
    prepareChange: async raw => {
      const plan = access.prepareDeleteMember(source, parseToolArguments(remove, raw).entityId)
      return { preview: { kind: 'configuration', title: '删除场景专属实体', text: plan.text, confirmOnce: '确认删除专属实体' },
        apply: async signal => { signal?.throwIfAborted(); plan.apply(); return output('已安排删除专属实体，发言结束后生效。') } }
    },
  } })
  return tools
}
