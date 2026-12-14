import { z } from 'zod'
import type { MemberSource } from '@chatsupi/core/chat'
import { historyAccessSchema, type Entity, type MemberProfile } from '@chatsupi/core/chat-contracts'
import { ToolError, type ModuleDefinition, type ToolContribution } from '@chatsupi/core/modules'
import { instantiatePreset, templatesFromInstances } from '@chatsupi/core/presets'
import { character } from './character'
import { contextText } from './context-text'
import { userPersona } from './user-persona'
import { memory } from './memory'
import { capabilityModule, change, instructionModule, moduleTemplate, output, prepareEntityCreation } from './configuration-changes'
import type { ConfigurationActions } from './configuration-tools'
import { parseToolArguments } from './tool-arguments'

const configSchema = z.strictObject({
  list: z.boolean(), invite: z.boolean(), inviteScope: z.enum(['roster', 'general']),
  leave: z.boolean(), speaker: z.boolean(), create: z.boolean(), editRole: z.boolean(), attach: z.boolean(),
})
type Config = z.infer<typeof configSchema>
const entityId = z.uuid().describe('已有实体 ID。使用名册或创建结果中的 ID，不猜测。')
const name = z.string().trim().min(1).max(120)
const sessionArgs = z.strictObject({ entityId, sessionId: z.uuid().optional().describe('目标场景会话 ID。省略仅指正在发言的场景会话。') })
const inviteArgs = sessionArgs.extend({ history: historyAccessSchema.optional().describe('省略沿用场景默认值。present 仅在场期间，all 全部参与上下文的公共消息。') })
const fields = { description: z.string().optional(), personality: z.string().optional(), background: z.string().optional() }
const createArgs = z.strictObject({ name, ...fields })
const profileArgs = z.strictObject({ entityId, name: name.optional().describe('场景内别名'), role: z.string().optional().describe('在场时公开的身份'), ...fields })
const moduleArgs = z.strictObject({ entityId, name, capability: z.enum(['context_text', 'session_memory', 'entity_memory']), text: z.string().optional() })
const empty = z.strictObject({})
const labels = { invite: '邀请成员进入会话', leave: '安排成员离场', speaker: '指定下一位发言者' }

export function sessionMemberTool(access: ConfigurationActions['members'], source: MemberSource, kind: keyof typeof labels): ToolContribution {
  const schema = kind === 'invite' ? inviteArgs : sessionArgs
  const label = labels[kind]
  const limited = source.inviteScope !== 'all'
  const names = { invite: limited ? 'invite_scene_member' : 'invite_session_member', leave: 'dismiss_scene_member', speaker: 'set_scene_speaker' }
  const scope = limited ? '仅在当前场景的会话中操作。请先核对名册和会话 ID。' : '用 inspect_app_settings 核对 catalog / session 和 entity 的 ID。仅接受已有场景会话，不转换单聊。'
  return { toolId: `session-${kind}`, scope: async () => label, tool: {
    name: names[kind], label, description: `${label}。${scope}本场的修改在本次发言结束后生效，其他空闲会话立即生效。不修改默认名册。`, parameters: z.toJSONSchema(schema),
    prepareChange: async raw => {
      const args: z.infer<typeof inviteArgs> = parseToolArguments(schema, raw)
      const id = args.sessionId ?? source.sessionId
      const action = kind === 'invite' ? { kind, history: args.history } : { kind }
      const plan = access.prepare(source, id, args.entityId, action)
      return change(label, plan.text, () => {
        plan.apply()
        return output(id === source.sessionId ? `已安排：${label}。本次发言结束后生效。` : `已完成：${label}。`, { sessionId: id },
          { status: id === source.sessionId ? 'scheduled' : 'applied', entityId: args.entityId })
      })
    },
  } }
}

// 不能借复制整套装配重新启用会话中停用的工具，或把管理能力转授给其他成员。
function independent(member: Entity, profile: MemberProfile) {
  if (profile.instances) return profile.instances
  const allowed = [character, contextText, userPersona, memory].map(m => m.moduleId)
  if (member.instances.some(i => !allowed.includes(i.moduleId))) throw new ToolError('该成员的装配超出可复制范围。请先在场景设置中为其单独配置成员模块。')
  return instantiatePreset({ modules: templatesFromInstances(member.instances) })
}

function editCharacter(member: Entity, before: MemberProfile, args: z.infer<typeof profileArgs>) {
  const { name, role, description, personality, background } = args
  const profile = { ...before }
  const lines: string[] = []
  if (name !== undefined) { profile.name = name; lines.push(`场景内名称：${name}`) }
  if (role !== undefined) { profile.role = role; lines.push(`公开身份：${role || '（清空）'}`) }
  if (description !== undefined || personality !== undefined || background !== undefined) {
    const instances = independent(member, before)
    const prior = instances.find(i => i.moduleId === character.moduleId)
    if (prior?.config.profileId) throw new ToolError('不能修改角色设定库。请先将该成员的角色设定复制到场景本地。')
    const config = prior?.config ?? { ...character.defaultConfig, name: profile.name ?? member.name }
    const next = { ...config, description: description ?? config.description, personality: personality ?? config.personality, background: background ?? config.background }
    profile.instances = prior ? instances.map(i => i === prior ? { ...i, config: next } : i)
      : [...instances, ...instantiatePreset({ modules: [moduleTemplate(character, character.name, next)] })]
    lines.push(`场景角色设定：\n${JSON.stringify(next, null, 2)}`)
  }
  if (!lines.length) throw new ToolError('请指定要修改的角色字段。')
  return { profile, summary: lines.join('\n') }
}

export function sceneMemberManagement(actions: ConfigurationActions): ModuleDefinition<Config> {
  return {
    moduleId: 'scene-member-management', name: '场景成员管理', version: '1.0.0', configVersion: 1, repeatable: false, configSchema,
    defaultConfig: { list: true, invite: true, inviteScope: 'roster', leave: true, speaker: true, create: true, editRole: true, attach: true },
    editor: {
      category: 'tools', description: '在场景会话中管理成员。不开放全局配置，不在单聊中提供工具。', variables: [],
      hints: ['新成员默认只能从本场景名册邀请。开启工具不代表批准执行。', '要限制权限，请勿同时装配完整版 ChatsuPi 配置工具。'],
      fields: [
        { key: 'list', kind: 'boolean', label: '查看成员与会话名册' },
        { key: 'invite', kind: 'boolean', label: '邀请已有实体' },
        { key: 'inviteScope', kind: 'select', label: '可邀请范围', options: [{ value: 'roster', label: '仅本场景名册' }, { value: 'general', label: '本场景名册及通用实体' }] },
        { key: 'leave', kind: 'boolean', label: '安排成员离场' },
        { key: 'speaker', kind: 'boolean', label: '指定下一位发言者' },
        { key: 'create', kind: 'boolean', label: '创建场景专属实体' },
        { key: 'editRole', kind: 'boolean', label: '修改场景内身份与角色设定' },
        { key: 'attach', kind: 'boolean', label: '装配上下文文本或记忆本' },
      ],
    },
    contributeTools(config, { sessionId, sceneId }) {
      if (!sessionId || !sceneId) return []
      const source: MemberSource = { sessionId, sceneId, inviteScope: config.invite ? config.inviteScope : 'roster' }
      const access = actions.members
      const tools: ToolContribution[] = []
      if (config.list) tools.push({ toolId: 'list', scope: async raw => {
        parseToolArguments(empty, raw)
        return `查看当前场景的会话、成员与公开身份${source.inviteScope === 'general' ? '及可邀请的通用实体名称' : ''}，不读取消息`
      }, tool: {
        name: 'list_scene_members', label: '查看场景成员与会话', parameters: z.toJSONSchema(empty),
        description: '查看当前场景的成员名称、公开身份、会话和在场者 ID，包含本场已批准的待生效变更。inRoster 为 true 的成员可配置。',
        execute: async () => output(JSON.stringify(access.list(source))),
      } })
      for (const kind of ['invite', 'leave', 'speaker'] as const) if (config[kind]) tools.push(sessionMemberTool(access, source, kind))
      if (config.create) tools.push({ toolId: 'create', scope: async () => '新建当前场景的专属实体并加入默认名册', tool: {
        name: 'create_scene_member', label: '创建场景专属实体', parameters: z.toJSONSchema(createArgs),
        description: '按名称、身份描述、性格与背景创建本场景专属实体。只加入默认名册，不建立单聊。要登场需另用返回的 entityId 邀请。',
        prepareChange: async raw => {
          const args = parseToolArguments(createArgs, raw)
          const module = moduleTemplate(character, character.name, { ...character.defaultConfig, ...args })
          return prepareEntityCreation(actions, sessionId, args.name, actions.scene(sceneId), [module], `角色设定：\n${JSON.stringify(args, null, 2)}`)
        },
      } })
      if (config.editRole) tools.push({ toolId: 'edit-role', scope: async () => '仅修改本场景名册成员的身份与角色设定', tool: {
        name: 'edit_scene_member', label: '修改场景成员设定', parameters: z.toJSONSchema(profileArgs),
        description: '修改名册成员在本场景内的别名、公开身份或本地角色设定。仅提交需变更的字段。不改原实体或共享设定库。',
        prepareChange: async raw => {
          const args = parseToolArguments(profileArgs, raw)
          const plan = access.prepareProfile(source, args.entityId, (member, profile) => editCharacter(member, profile, args))
          return change('修改场景成员设定', plan.text, () => { plan.apply(); return output('已安排修改，本次发言结束后生效。') })
        },
      } })
      if (config.attach) tools.push({ toolId: 'attach', scope: async () => '仅向本场景名册成员的独立装配追加模块', tool: {
        name: 'attach_scene_member_module', label: '装配场景成员模块', parameters: z.toJSONSchema(moduleArgs),
        description: '为名册成员追加场景内模块。context_text 必须提供 text，作为普通系统文本。记忆本只提供名称和类型，不传 text。',
        prepareChange: async raw => {
          const { entityId, capability, name, text } = parseToolArguments(moduleArgs, raw)
          if (capability === 'context_text' ? !text?.trim() : text !== undefined) throw new ToolError('上下文文本需要正文，记忆本不接受正文。')
          const module = capability === 'context_text' ? instructionModule(text!) : capabilityModule(capability)
          const plan = access.prepareProfile(source, entityId, (member, profile) => ({
            profile: { ...profile, instances: [...independent(member, profile), ...instantiatePreset({ modules: [{ ...module, name }] })] },
            summary: `新增「${name}」（${module.name}）。不授予工具权限。${text ? `\n系统文本：\n${text}` : ''}`,
          }))
          return change('装配场景成员模块', plan.text, () => { plan.apply(); return output('已安排装配，本次发言结束后生效。') })
        },
      } })
      return tools
    },
  }
}
