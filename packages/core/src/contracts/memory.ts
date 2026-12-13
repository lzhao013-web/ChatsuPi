import { z } from 'zod'

export const memoryIdentity = { moduleId: 'memory', version: '1.0.0', configVersion: 1 } as const
export const memoryKey = z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/u)
export const memoryEntrySchema = z.object({ key: memoryKey, title: memoryKey, content: z.string().max(65536), summary: z.string().max(500), mode: z.enum(['pinned', 'on-demand']), enabled: z.boolean() }).strict()
export type MemoryEntry = z.infer<typeof memoryEntrySchema>
export const memoryConfigSchema = z.object({ scope: z.enum(['session', 'entity']), role: z.enum(['system', 'user', 'assistant']), position: z.enum(['start', 'end', 'depth']), depth: z.number().int().nonnegative(), read: z.boolean(), write: z.boolean(), guidance: z.string().max(2000), initial: z.array(memoryEntrySchema).refine((entries) => new Set(entries.map((entry) => entry.key)).size === entries.length, '初始条目标识不能重复') }).strict()
export type MemoryConfig = z.infer<typeof memoryConfigSchema>
export interface MemoryBookView {
  instanceId: string; name: string; scope: MemoryConfig['scope'] | 'scene'; revision: number; entries: MemoryEntry[]; lockedBy: string | null
}
export const memoryScopeLabel = (scope: MemoryBookView['scope']) => scope === 'scene' ? '当前场景跨会话共享' : scope === 'entity' ? '当前实体跨会话共享' : '仅当前会话'
