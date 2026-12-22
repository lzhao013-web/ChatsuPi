import { z } from 'zod'
import { globalConfigurationSchema } from '../contracts/configuration'
import { newSpeechPreset } from '../contracts/speech'

const legacyProvider = z.enum(['openai', 'elevenlabs', 'minimax', 'compatible'])

const legacyService = z.strictObject({
  baseUrl: z.string(), model: z.string(), active: legacyProvider.optional(),
  openai: z.strictObject({ model: z.string() }).optional(), elevenlabs: z.strictObject({ model: z.string() }).optional(),
  minimax: z.strictObject({ model: z.string(), speed: z.number().optional(), emotion: z.string().optional() }).optional(),
  compatible: z.strictObject({ model: z.string(), baseUrl: z.string() }).optional(),
}).refine(s => s.active !== 'compatible' || !!(s.compatible?.model.trim() && s.compatible.baseUrl.trim()))

/** 旧配置按供应商保留上次编辑的值。只把当时启用的服务设为默认。 */
export const storedGlobalSchema = z.preprocess(raw => {
  if (!raw || typeof raw !== 'object' || !('speechService' in raw) || 'speechPresets' in raw || 'defaultSpeechPresetId' in raw) return raw
  const { speechService, ...global } = raw
  const parsed = legacyService.safeParse(speechService)
  if (!parsed.success) return raw
  const { active, baseUrl, model, ...cloud } = parsed.data
  const presets = []
  if (baseUrl || model) presets.push({ ...newSpeechPreset('local'), baseUrl, model })
  for (const provider of legacyProvider.options) {
    if (cloud[provider] || provider === active) presets.push({ ...newSpeechPreset(provider), ...cloud[provider] })
  }
  const selected = presets.find(p => p.provider === (active ?? 'local'))
  return { ...global, speechPresets: presets, defaultSpeechPresetId: selected?.id }
}, globalConfigurationSchema)
