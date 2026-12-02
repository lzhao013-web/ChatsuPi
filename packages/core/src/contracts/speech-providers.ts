import { z } from 'zod'
import { mediaBaseUrl, mediaRoot } from './media-endpoint'

export { localSpeechRoot } from './media-endpoint'

export const speechProvider = z.enum(['openai', 'elevenlabs', 'minimax', 'compatible'])
export type CloudSpeechProvider = z.infer<typeof speechProvider>
export const speechProviders = { local: 'audio.cpp / llama-swap', openai: 'OpenAI Speech', elevenlabs: 'ElevenLabs', minimax: 'MiniMax', compatible: '自定义 OpenAI Speech 兼容' }
export const speechModels = { openai: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'], elevenlabs: ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3'], minimax: ['speech-2.8-hd', 'speech-2.8-turbo'] } as const
export const speechVoices = {
  openai: [['alloy','Alloy'], ['echo','Echo'], ['fable','Fable'], ['onyx','Onyx'], ['nova','Nova'], ['shimmer','Shimmer']],
  elevenlabs: [['JBFqnCBsd6RMkjVDRZzb','George'], ['EXAVITQu4vr4xnSDxMaL','Sarah']],
  minimax: [['male-qn-qingse','青涩青年'], ['female-shaonv','少女'], ['male-qn-jingying','精英青年'], ['presenter_female','女性主持人']],
  compatible: [],
} as const
export const speechEmotions = { happy: '开心', sad: '悲伤', angry: '愤怒', fearful: '害怕', disgusted: '厌恶', surprised: '惊讶', calm: '平静' } as const
const model = z.string().trim().min(1).max(256)
const miniOptions = { emotion: z.enum(Object.keys(speechEmotions) as (keyof typeof speechEmotions)[]).optional(), speed: z.number().min(0.5).max(2).optional() }
export const speechServiceSchema = z.strictObject({
  baseUrl: z.union([z.literal(''), mediaBaseUrl]), model: z.string().trim().max(256), active: speechProvider.optional(),
  openai: z.strictObject({ model }).optional(), elevenlabs: z.strictObject({ model }).optional(),
  minimax: z.strictObject({ model, ...miniOptions }).optional(),
  compatible: z.strictObject({ model: z.string().trim().max(256), baseUrl: z.union([z.literal(''), mediaBaseUrl]) }).optional(),
}).refine(s => s.active !== 'compatible' || !!(s.compatible?.model && s.compatible.baseUrl), '请填写兼容语音服务的根地址和模型 ID。')
export type SpeechServiceConfig = z.infer<typeof speechServiceSchema>
export const speechRoots = { openai: 'https://api.openai.com/v1', elevenlabs: 'https://api.elevenlabs.io/v1', minimax: 'https://api.minimax.cn/v1' } as const
export function speechConnection(s?: SpeechServiceConfig) {
  if (!s) return undefined
  const provider = s.active
  if (!provider) return s.model && s.baseUrl ? { provider: 'local' as const, model: s.model, baseUrl: s.baseUrl } : undefined
  if (provider === 'compatible') {
    const c = s.compatible
    return c?.baseUrl && c.model ? { provider, model: c.model, baseUrl: mediaRoot(c.baseUrl) } : undefined
  }
  const config = s[provider] ?? { model: speechModels[provider][0] }
  return { ...config, provider, baseUrl: speechRoots[provider] }
}
export type SpeechConnection = NonNullable<ReturnType<typeof speechConnection>>
export type CloudSpeechConnection = Exclude<SpeechConnection, { provider: 'local' }>
export const remoteVoiceSchema = z.discriminatedUnion('provider', [
  z.strictObject({ provider: speechProvider.exclude(['compatible']), voiceId: z.string().trim().min(1).max(256) }),
  z.strictObject({ provider: z.literal('compatible'), baseUrl: mediaBaseUrl, voiceId: z.string().trim().min(1).max(256) }),
])
export type RemoteVoice = z.infer<typeof remoteVoiceSchema>
export function voiceMatches(voice: RemoteVoice | undefined, connection: SpeechConnection) {
  if (!voice) return connection.provider === 'local'
  return voice.provider === connection.provider && (voice.provider !== 'compatible' || mediaRoot(voice.baseUrl) === connection.baseUrl)
}
