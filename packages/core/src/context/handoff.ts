import { z } from 'zod'
import type { Session } from '../contracts/chat'
import { ToolError, type ResolvedTool } from '../modules/registry'

export interface Handoff { memberId: string; autoSpeak: boolean }

export function handoffTool(session: Session, speakerId: string, stage?: (handoff: Handoff) => void): ResolvedTool | undefined {
  const { scene, settings } = session
  if (!scene || scene.memberIds.length < 2 || settings.allowHandoff === false) return
  const ids = scene.memberIds.filter(id => id !== speakerId)
  const members = ids.map(id => ({ memberId: id, name: scene.names[id] }))
  const schema = z.strictObject({ memberId: z.enum(ids), autoSpeak: z.boolean().optional() })
  const automatic = settings.autoHandoff !== false
  const definition = {
    name: 'handoff', label: '移交发言', parameters: z.toJSONSchema(schema),
    description: `需要另一位在场成员接话时调用一次，不代写对方的回复。当前回复成功后才生效，不改变轮流顺序。${automatic ? '默认自动接话（受接话上限限制），只点名时设 autoSpeak 为 false。' : '本会话只允许点名，不自动接话。'}可选成员：${JSON.stringify(members)}`,
  }
  return {
    toolId: definition.name,
    info: { ...definition, key: 'scene:handoff', moduleId: 'scene', instanceId: scene.id, moduleVersion: '1.0.0', configVersion: 1,
      enabled: true, moduleManaged: true, issue: null, toolId: definition.name },
    scope: async raw => `下一位：${scene.names[schema.parse(raw).memberId]}`,
    tool: { ...definition, approvalPolicy: () => 'automatic', execute: async (_, raw) => {
      const { memberId, autoSpeak = true } = schema.parse(raw)
      if (!stage) throw new ToolError('只能在发言时移交。')
      const handoff = { memberId, autoSpeak: automatic && autoSpeak }
      stage(handoff)
      const text = `本次回复成功后交给${scene.names[memberId]}。${handoff.autoSpeak ? '有剩余额度时自动接话。' : '仅点名，不自动接话。'}`
      return { content: [{ type: 'text', text }], details: handoff }
    } },
  }
}
