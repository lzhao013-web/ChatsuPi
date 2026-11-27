import { z } from 'zod'

import { modelCapabilitiesSchema, outputTokenLimitSchema, providerSchema } from './model'
export { providerSchema } from './model'

export const probeConfigSchema = z.object({
  provider: providerSchema,
  systemEnabled: z.boolean(),
  system: z.string(),
  history: z.enum(['user', 'assistant', 'empty']),
  user: z.string(),
  assistant: z.string(),
  annotation: z.string(),
  maxTokens: outputTokenLimitSchema,
  capabilities: modelCapabilitiesSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.provider.kind === 'opencode-go') ctx.addIssue({ code: 'custom', path: ['provider'], message: '请在全局模型配置中使用 OpenCode Go' })
  if (value.provider.kind === 'chatgpt-subscription') ctx.addIssue({ code: 'custom', path: ['provider'], message: '请在全局模型配置中使用 ChatGPT 订阅' })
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
export interface ProbePage { records: ProbeRecord[]; next: string | null }
export interface ProbeState {
  config: ProbeConfig
  hasCredential: boolean
  encryptionAvailable: boolean
  versions: { electron: string; node: string; chrome: string; pi: string }
  models: { id: string; name: string }[]
  records: ProbeRecord[]
  historyNext: string | null
}
export type ProbeEvent =
  | { type: 'text'; runId: string; text: string }
  | { type: 'finished'; runId: string; record: ProbeRecord }

export interface DesktopApi {
  available: boolean
  load: () => Promise<ProbeState>
  history: (before: string | null) => Promise<ProbePage>
  save: (input: SaveProbe) => Promise<ProbeState>
  start: () => Promise<{ runId: string }>
  stop: (runId: string) => Promise<void>
  subscribe: (callback: (event: ProbeEvent) => void) => () => void
}

export { channels } from './channels'
