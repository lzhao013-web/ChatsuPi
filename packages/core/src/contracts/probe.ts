import { z } from 'zod'

import { providerSchema } from './model'
export { providerSchema } from './model'

export const probeConfigSchema = z.object({
  provider: providerSchema,
  systemEnabled: z.boolean(),
  system: z.string().max(32_000),
  history: z.enum(['user', 'assistant', 'empty']),
  user: z.string().max(32_000),
  assistant: z.string().max(32_000),
  annotation: z.string().max(32_000),
  maxTokens: z.number().int().min(1).max(4096),
}).strict().superRefine((value, ctx) => {
  if (value.history !== 'empty' && !value.user.trim()) {
    ctx.addIssue({ code: 'custom', path: ['user'], message: '普通历史需要用户文本' })
  }
  if (value.history === 'assistant' && !value.assistant.trim()) {
    ctx.addIssue({ code: 'custom', path: ['assistant'], message: 'assistant 结尾需要助手文本' })
  }
})
export const saveProbeSchema = z.object({
  config: probeConfigSchema,
  apiKey: z.string().trim().min(1).max(4096).optional(),
}).strict()
export const runIdSchema = z.uuid()
export type ProbeConfig = z.infer<typeof probeConfigSchema>
export type SaveProbe = z.infer<typeof saveProbeSchema>

export interface ProbeRecord {
  id: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
  text: string
  error: string | null
  inputJson: string
  payloadJson: string | null
  createdAt: string
}
export interface ProbeState {
  config: ProbeConfig
  hasCredential: boolean
  encryptionAvailable: boolean
  versions: { electron: string; node: string; chrome: string; pi: string }
  models: { id: string; name: string }[]
  records: ProbeRecord[]
}
export type ProbeEvent =
  | { type: 'text'; runId: string; text: string }
  | { type: 'finished'; runId: string; record: ProbeRecord }

export interface DesktopApi {
  available: boolean
  load: () => Promise<ProbeState>
  save: (input: SaveProbe) => Promise<ProbeState>
  start: () => Promise<{ runId: string }>
  stop: (runId: string) => Promise<void>
  subscribe: (callback: (event: ProbeEvent) => void) => () => void
}

export { channels } from './channels'
