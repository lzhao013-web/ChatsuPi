import { z } from 'zod'
import { sheetSchema } from './dice'
import { isCustomMacroName } from '../context/macros'
import { portableSessionSettingsSchema } from './configuration'
import { moduleModeSchema } from './conversation'
import { worldBookIds } from './world-books'

const id = z.uuid()
export const sessionTitleMaxLength = 120
export const sessionTitleSchema = z.string().trim().min(1).max(sessionTitleMaxLength).regex(/^[^\r\n]+$/u)
export const customMacrosSchema = z.record(z.string().refine(isCustomMacroName, '自定义宏名称无效'), z.string().refine((value) => !!value.trim(), '自定义宏值不能为空')).refine((values) => Object.keys(values).length <= 1000 && Object.entries(values).reduce((size, [key, value]) => size + key.length + value.length, 0) <= 4 * 1024 * 1024, '自定义宏超过数量或长度限制')
export const initialActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('start'), title: sessionTitleSchema.optional() }),
  z.strictObject({ kind: z.literal('rename'), title: sessionTitleSchema }),
  z.strictObject({ kind: z.literal('copy'), title: sessionTitleSchema }),
  z.strictObject({ kind: z.literal('move'), direction: z.enum(['up', 'down']) }),
  z.strictObject({ kind: z.literal('append'), messages: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().min(1), speakerId: id.optional() })).min(1) }),
  z.strictObject({ kind: z.literal('convert') }),
  z.strictObject({ kind: z.literal('delete') }),
])
export interface InitialSummary {
  id: string; ownerId: string; revision: number; title: string; sourceId: string | null; messageCount: number
}

const enabled = z.boolean(), template = z.boolean(), flag = z.literal(true).optional()
const entry = z.union([
  z.strictObject({ id, enabled, source: z.strictObject({ kind: z.literal('message'), messageId: id }), explicitRole: flag,
    mode: z.union([z.strictObject({ kind: z.literal('system') }), z.strictObject({ kind: z.literal('message'), role: z.enum(['user', 'assistant']) })]) }),
  z.strictObject({ id, enabled, source: z.strictObject({ kind: z.literal('module'), instanceId: id, contributionId: z.string().min(1) }),
    mode: moduleModeSchema, override: z.string().nullable(), template, followPlacement: flag,
    referenceOverrides: z.strictObject({ mode: flag, template: flag }).optional() }),
  z.strictObject({ id, enabled, source: z.strictObject({ kind: z.literal('custom') }), name: z.string().trim().min(1).max(120),
    mode: moduleModeSchema, text: z.string(), template }),
])
const uniqueIds = z.array(id).refine(items => new Set(items).size === items.length, '不能有重复 ID')
const member = z.strictObject({
  diceSheets: z.record(id, sheetSchema).optional(),
  processingStates: z.record(id, z.record(id, z.boolean().nullable())).optional(),
  memberId: id.optional(), entries: z.array(entry), includedInstances: uniqueIds, instanceStates: z.record(id, z.boolean()),
  disabledTools: z.array(z.tuple([z.string(), id, z.string()])), readOnlyMemory: uniqueIds.optional(), hiddenMessages: uniqueIds.optional(),
  variableOverrides: z.record(id, z.strictObject({ user: z.string().optional(), char: z.string().optional() })),
  customMacros: customMacrosSchema.optional(), resourceSelections: z.record(id, worldBookIds).optional(),
})
// 仅声明可以分享的字段，不接受原始 Session、运行来源或历史版本。
export const initialSessionSchema = z.strictObject({
  title: sessionTitleSchema, settings: portableSessionSettingsSchema, members: z.array(member).min(1),
  scene: z.strictObject({ situation: z.string(), nextSpeakerId: id, speakerPinned: flag }).optional(),
  messages: z.array(z.strictObject({ id, text: z.string(), author: z.enum(['user', 'manual', 'model']), speakerId: id.optional(), images: z.array(id).optional() })),
})
export type InitialSession = z.infer<typeof initialSessionSchema>
export type InitialContent = { initialSessions?: InitialSession[] }

export function initialImageIds({ initialSessions }: InitialContent) {
  return initialSessions?.flatMap(s => s.messages.flatMap(m => m.images ?? [])) ?? []
}

export function initialModuleIds(m: InitialSession['members'][number]) {
  return [...m.includedInstances, ...Object.keys(m.diceSheets ?? {}), ...Object.keys(m.processingStates ?? {}), ...Object.keys(m.instanceStates), ...Object.keys(m.variableOverrides), ...Object.keys(m.resourceSelections ?? {}),
    ...m.readOnlyMemory ?? [], ...m.disabledTools.map(t => t[1]), ...m.entries.flatMap(e => e.source.kind === 'module' ? [e.source.instanceId] : [])]
}

/** 单聊省略实体 ID。多人会话的每位成员只能引用自己的装配和公共模块。 */
export function checkInitialSessions(items: InitialSession[], instances: Map<string | undefined, Set<string>>, group: boolean) {
  for (const item of items) {
    const fail = (issue: string) => { throw new Error(`初始会话「${item.title}」${issue}`) }
    const members = new Set(item.members.map(m => m.memberId))
    if (group !== !!item.scene || members.size !== item.members.length || [...members].some(id => !instances.has(id))) fail('成员不在名册内或重复，请检查阵容。')
    if (item.scene && !members.has(item.scene.nextSpeakerId)) fail('下一位发言者不在场。')
    if (!group && (item.settings.sceneSpeakerMode || item.settings.autoReplyLimit || item.settings.allowHandoff !== undefined || item.settings.autoHandoff !== undefined)) fail('单聊不能指定多人发言设置。')
    const messages = new Set(item.messages.map(m => m.id))
    if (messages.size !== item.messages.length || item.messages.some(m => m.speakerId && !instances.has(m.speakerId))) fail('消息重复或发言者不在名册内。')
    let shared: string | undefined
    for (const m of item.members) {
      const allowed = instances.get(m.memberId)!
      if (initialModuleIds(m).some(id => !allowed.has(id))) fail('引用的模块已移除或不属于该成员，请更新初始会话。')
      const seen = new Set<string>(), publicEntries = []
      if (new Set(m.entries.map(e => e.id)).size !== m.entries.length || m.hiddenMessages?.some(id => !messages.has(id))) fail('上下文条目重复或引用的消息不存在。')
      for (const e of m.entries) {
        if (e.mode.kind === 'history' && typeof e.mode.position === 'object' && e.mode.position.kind === 'anchor' && !messages.has(e.mode.position.messageId)) fail('历史位置引用的消息不存在。')
        if (e.source.kind === 'message') {
          if (!messages.has(e.source.messageId)) fail('上下文引用的消息不存在。')
          seen.add(e.source.messageId)
          publicEntries.push(e)
        }
      }
      if (seen.size !== messages.size || publicEntries.length !== messages.size) fail('每条消息都应有且仅有一个上下文条目。')
      const key = JSON.stringify(publicEntries.sort((a, b) => a.id.localeCompare(b.id)))
      if (shared !== undefined && shared !== key) fail('成员的公共消息不一致。')
      shared = key
    }
  }
}

export function remapInitialSessions(items: InitialSession[], instances: ReadonlyMap<string, string>, images?: ReadonlyMap<string, string>, members?: ReadonlyMap<string, string>) {
  const remap = (id: string) => {
    const mapped = instances.get(id)
    if (!mapped) throw new Error('初始会话引用的模块不存在，请更新初始会话。')
    return mapped
  }
  const keys = <T>(obj: Record<string, T>) => Object.fromEntries(Object.entries(obj).map(([key, value]) => [remap(key), value]))
  return structuredClone(items).map(item => {
    if (members && item.scene) item.scene.nextSpeakerId = members.get(item.scene.nextSpeakerId)!
    for (const message of item.messages) {
      if (message.images && images) message.images = message.images.map(id => images.get(id)!)
      if (message.speakerId && members) message.speakerId = members.get(message.speakerId)!
    }
    for (const m of item.members) {
      if (m.memberId && members) m.memberId = members.get(m.memberId)!
      m.includedInstances = m.includedInstances.map(remap)
      m.instanceStates = keys(m.instanceStates)
      if (m.diceSheets) m.diceSheets = keys(m.diceSheets)
      if (m.processingStates) m.processingStates = Object.fromEntries(Object.entries(m.processingStates).map(([owner, overrides]) => [remap(owner),
        Object.fromEntries(Object.entries(overrides).flatMap(([id, state]) => instances.has(id) ? [[remap(id), state]] : []))]))
      m.variableOverrides = keys(m.variableOverrides)
      if (m.resourceSelections) m.resourceSelections = keys(m.resourceSelections)
      if (m.readOnlyMemory) m.readOnlyMemory = m.readOnlyMemory.map(remap)
      for (const tool of m.disabledTools) tool[1] = remap(tool[1])
      for (const e of m.entries) if (e.source.kind === 'module') e.source.instanceId = remap(e.source.instanceId)
    }
    return item
  })
}
