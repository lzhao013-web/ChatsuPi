import { z } from 'zod'
import type { ContextItem, ResolvedContext, Session } from './chat'
import type { ModelSettings } from './model'

export const compressionStepId = 'history-compression'
export const compressionSettingsSchema = z.strictObject({
  mode: z.enum(['notify', 'manual', 'auto']),
  trigger: z.number().int().min(2).max(100),
  target: z.number().int().min(1).max(99),
  keep: z.number().int().positive(),
  modelId: z.uuid().nullable(),
  instruction: z.string().trim().min(1).max(16000),
  archiveTools: z.boolean(),
}).refine(value => value.target < value.trigger, '目标占用必须低于触发比例')
export type CompressionSettings = z.infer<typeof compressionSettingsSchema>
export const defaultCompression: CompressionSettings = {
  mode: 'notify', trigger: 85, target: 60, keep: 12, modelId: null, archiveTools: true,
  instruction: `用原对话的语言写一份供后续对话接续的简短摘要。先交代当前目标、进展和有效约束，再按需保留：
- 关键事实、姓名、数字、用户偏好与明确约定。决定有变更时以最后确认的版本为准，保留必要的变更原因。
- 影响后续的事件及因果、未完成事项、承诺与待确认的问题。
- 涉及剧情时，保留时间地点、人物关系变化、关键对白、伏笔和各人知情范围。
区分事实、提议与推测，不补写情节。省略寒暄、重复、过期细节和无关栏目。`,
}
export interface HistoryArchive {
  id: string; createdAt: string; automatic: boolean; model: string | null
  messageIds: string[]; digest: string; text: string
  tools: { id: string; anchor: string | null }[]
}
export interface CompressionState {
  settings: CompressionSettings; protectedIds: string[]; archives: HistoryArchive[]
}
export interface CompressionSource { id: string; item: ContextItem; role: 'user' | 'assistant'; index: number }
export type CompressionTurn = CompressionSource[]

/** 预览和正式压缩共用边界。每段由连续的完整轮次组成，保留区不能只留下回答。 */
export function compressionSegments(session: Session, resolved: ResolvedContext, currentId?: string) {
  const { settings, protectedIds } = session.context.compression ?? { settings: defaultCompression, protectedIds: [] }
  const pinned = new Set(protectedIds)
  const messages = new Map(session.messages.map((message, index) => [message.id, { message, index }]))
  const items = new Map(resolved.items.map(item => [item.entryId, item]))
  const segments: CompressionTurn[][] = []
  let block: CompressionTurn[] | undefined
  let previousIndex = -1
  let awaitingReply = false
  const active: string[] = []
  for (const entryId of resolved.order) {
    const item = items.get(entryId)!
    if (item.mode.kind === 'history' && !item.excluded) block = undefined
    if (item.source.kind !== 'message') continue
    const id = item.source.messageId
    if (id === currentId || item.mode.kind !== 'message' || item.excluded || item.issue) { block = undefined; continue }
    const { message, index } = messages.get(id)!
    active.push(id)
    if (pinned.has(id) || message.status !== 'complete' || message.images?.length) { block = undefined; continue }
    if (!block || previousIndex !== index - 1) { block = []; segments.push(block) }
    const role = item.mode.role
    // 其他成员以署名用户消息出现，仍可以是回复。连续直接生成的回复各自成轮。
    const question = role === 'user' && !message.speaker
    const source = { id, item, role, index }
    if (block.length && awaitingReply && !question) block.at(-1)!.push(source)
    else block.push([source])
    awaitingReply = question
    previousIndex = index
  }
  const recent = new Set(active.slice(-settings.keep))
  return segments.map(segment => segment.filter(turn => !recent.has(turn.at(-1)!.id))).filter(segment => segment.length > 0)
}

export interface ContextBudget {
  output: number; overhead: number; remaining: number
  level: 'normal' | 'notice' | 'high' | 'full'
}

/** 预留只用于规划，不改写供应商的输出参数。Gemini 的窗口按输入上限计。 */
export function contextBudget(model: ModelSettings, capacity: number | null, input: number | null, tools: boolean): ContextBudget | null {
  if (capacity === null || input === null) return null
  const separate = model.provider.kind === 'google-gemini' || model.provider.kind === 'google-vertex'
  const output = separate ? 0 : Math.min(Math.ceil(capacity / 8), model.maxTokens ?? Infinity, model.capabilities?.maxOutputTokens ?? Infinity)
  const overhead = Math.ceil(capacity * (tools ? .03 : .01))
  const remaining = capacity - input - output - overhead
  return { output, overhead, remaining, level: input >= capacity ? 'full' : input >= capacity * .9 || remaining <= 0 ? 'high' : input >= capacity * .8 ? 'notice' : 'normal' }
}
