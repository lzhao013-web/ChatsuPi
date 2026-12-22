import { z } from 'zod'
import { mediaBaseUrl, mediaRoot } from './media-endpoint'
import { speechSettings, type SpeechSettings, validateSpeechSettings, routerSpeechCatalog } from './speech-capabilities'

export { localSpeechRoot } from './media-endpoint'
export * from './speech-capabilities'

export const speechProvider = z.enum(['openai', 'elevenlabs', 'minimax', 'compatible', 'google', 'aliyun', 'doubao', 'siliconflow', 'openrouter', 'fish', 'sovits'])
export const speechKeyProvider = speechProvider.exclude(['sovits'])
export type CloudSpeechProvider = z.infer<typeof speechKeyProvider>
export const speechProviders = {
  local: 'audio.cpp / llama-swap', sovits: 'GPT-SoVITS', minimax: 'MiniMax', openai: 'OpenAI Speech', elevenlabs: 'ElevenLabs',
  google: 'Google Gemini TTS', aliyun: '阿里云百炼', doubao: '火山引擎豆包语音', siliconflow: '硅基流动', openrouter: 'OpenRouter', fish: 'Fish Audio', compatible: '自定义 OpenAI Speech 兼容',
}
export const speechModels = {
  openai: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'], elevenlabs: ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_turbo_v2_5', 'eleven_v3'],
  minimax: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo', 'speech-01-hd', 'speech-01-turbo'],
  google: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
  aliyun: ['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus', 'cosyvoice-v3-flash', 'cosyvoice-v3-plus', 'cosyvoice-v3.5-flash', 'cosyvoice-v3.5-plus'],
  doubao: ['seed-tts-2.0', 'seed-tts-1.0', 'seed-icl-2.0', 'seed-icl-1.0'],
  siliconflow: ['FunAudioLLM/CosyVoice2-0.5B', 'fnlp/MOSS-TTSD-v0.5'], openrouter: ['elevenlabs/eleven-v3', 'mistralai/voxtral-mini-tts-2603'],
  fish: ['s3-pro', 's2.1-pro', 's2-pro', 's1', 'drama-3'], sovits: ['api_v2'],
} as const
export const speechVoices: Record<z.infer<typeof speechProvider>, [string, string][]> = {
  openai: ['alloy','ash','coral','echo','fable','onyx','nova','sage','shimmer','ballad','verse','marin','cedar'].map(id => [id, id[0].toUpperCase() + id.slice(1)]),
  elevenlabs: [['JBFqnCBsd6RMkjVDRZzb','George'], ['EXAVITQu4vr4xnSDxMaL','Sarah']],
  minimax: [['male-qn-qingse','青涩青年'], ['female-shaonv','少女'], ['male-qn-jingying','精英青年'], ['presenter_female','女性主持人']],
  google: [['Kore','坚定'], ['Puck','轻快'], ['Zephyr','明快'], ['Charon','解说']],
  doubao: [['zh_female_vv_uranus_bigtts','Vivi'], ['zh_female_shuangkuaisisi_moon_bigtts','爽快思思']],
  aliyun: [['longanhuan_v3.1','安欢'], ['longanyang','安洋']], siliconflow: speechModels.siliconflow.map(id => [`${id}:alex`, 'Alex']),
  openrouter: [], fish: [], compatible: [], sovits: [],
}
const model = z.string().trim().min(1).max(256)
const custom = { baseUrl: z.union([z.literal(''), mediaBaseUrl]), model: z.string().trim().max(256) }
const identity = { id: z.uuid(), name: z.string().trim().min(1, '请填写语音预设名称。').max(120), ...speechSettings.shape }
const workspace = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/, '请填写北京地域的百炼工作空间 ID。')
export const speechPresetSchema = z.discriminatedUnion('provider', [
  z.strictObject({ ...identity, provider: z.literal('local'), ...custom }),
  z.strictObject({ ...identity, provider: z.literal('compatible'), ...custom, extra: z.string().max(8192).optional() }),
  z.strictObject({ ...identity, provider: z.literal('sovits'), baseUrl: mediaBaseUrl, model: z.literal('api_v2') }),
  z.strictObject({ ...identity, provider: z.enum(['openai','elevenlabs','minimax','google','doubao','siliconflow','fish']), model }),
  z.strictObject({ ...identity, provider: z.literal('aliyun'), workspace, model }),
  z.strictObject({ ...identity, provider: z.literal('openrouter'), model, catalog: routerSpeechCatalog.optional() }),
]).superRefine(validateSpeechSettings)
export type SpeechPreset = z.infer<typeof speechPresetSchema>
export function newSpeechPreset(provider: SpeechPreset['provider']): SpeechPreset {
  const common = { id: crypto.randomUUID(), name: speechProviders[provider] }
  if (provider === 'local' || provider === 'compatible') return { ...common, provider, baseUrl: '', model: '' }
  if (provider === 'sovits') return { ...common, provider, baseUrl: 'http://127.0.0.1:9880', model: 'api_v2', language: 'zh' }
  if (provider === 'aliyun') return { ...common, provider, workspace: '', model: speechModels.aliyun[0] }
  if (provider === 'openrouter') return { ...common, provider, model: speechModels.openrouter[0] }
  return { ...common, provider, model: speechModels[provider][0] }
}
export function selectedSpeechPreset(library: { speechPresets?: SpeechPreset[]; defaultSpeechPresetId?: string }, presetId?: string | null) {
  const id = presetId === undefined ? library.defaultSpeechPresetId : presetId
  return library.speechPresets?.find(p => p.id === id)
}
export const speechRoots = {
  openai: 'https://api.openai.com/v1', elevenlabs: 'https://api.elevenlabs.io/v1', minimax: 'https://api.minimax.cn/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta', doubao: 'https://openspeech.bytedance.com/api/v3',
  siliconflow: 'https://api.siliconflow.cn/v1', openrouter: 'https://openrouter.ai/api/v1', fish: 'https://api.fish.audio',
} as const
export type CloudSpeechConnection = { provider: RemoteVoice['provider']; baseUrl: string; model: string; extra?: string } & SpeechSettings
export type SpeechConnection = { provider: 'local'; baseUrl: string; model: string } | CloudSpeechConnection
export function speechConnection(preset?: SpeechPreset): SpeechConnection | undefined {
  if (!preset?.model) return undefined
  const { provider, model, speed, volume, pitch, emotion, language, instructions } = preset
  if (provider === 'local') return preset.baseUrl ? { provider, model, baseUrl: preset.baseUrl } : undefined
  if (provider === 'compatible') return preset.baseUrl ? { provider, model, baseUrl: mediaRoot(preset.baseUrl), speed, extra: preset.extra } : undefined
  if (provider === 'sovits') return { provider, model, baseUrl: preset.baseUrl.replace(/\/+$/, ''), speed, language }
  const baseUrl = provider === 'aliyun' ? `https://${preset.workspace}.cn-beijing.maas.aliyuncs.com/api/v1` : speechRoots[provider]
  // 保留原字段顺序，避免同一连接迁移后丢失工具授权。
  return { model, emotion, speed, volume, pitch, language, instructions, provider, baseUrl }
}
const voiceId = z.string().trim().min(1).max(256)
export const remoteVoiceSchema = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.enum(['openai','elevenlabs','minimax','google','fish']), voiceId }),
  z.strictObject({ provider: z.literal('compatible'), baseUrl: mediaBaseUrl, voiceId }),
  z.strictObject({ provider: z.enum(['doubao','openrouter','siliconflow']), model, voiceId }),
  z.strictObject({ provider: z.literal('aliyun'), model, baseUrl: mediaBaseUrl, voiceId }),
  z.strictObject({ provider: z.literal('sovits'), baseUrl: mediaBaseUrl, voiceId: z.string().trim().min(1).max(1024), promptLanguage: z.enum(['zh','en','ja','ko','yue']), promptText: z.string().max(4000) }),
])
export type RemoteVoice = z.infer<typeof remoteVoiceSchema>
export function voiceChoices(provider: RemoteVoice['provider'], model: string) {
  const choices = speechVoices[provider]
  switch (provider) {
    case 'openai': return model.startsWith('tts-1') ? choices.slice(0, 9) : choices
    case 'siliconflow': return choices.filter(([id]) => id.startsWith(`${model}:`))
    case 'aliyun': return model === 'qwen-audio-3.1-tts-flash' ? [choices[0]] : model.startsWith('cosyvoice-v3-') ? [choices[1]] : []
    case 'doubao': return model === 'seed-tts-2.0' ? [choices[0]] : model === 'seed-tts-1.0' ? [choices[1]] : []
    default: return choices
  }
}
export function newRemoteVoice({ provider, model, baseUrl }: CloudSpeechConnection): RemoteVoice {
  const voiceId = voiceChoices(provider, model)[0]?.[0] ?? ''
  switch (provider) {
    case 'compatible': return { provider, baseUrl, voiceId }
    case 'sovits': return { provider, baseUrl, voiceId, promptLanguage: 'zh', promptText: '' }
    case 'aliyun': return { provider, model, baseUrl, voiceId }
    case 'doubao': case 'openrouter': case 'siliconflow': return { provider, model, voiceId }
    default: return { provider, voiceId }
  }
}
export function voiceInScope(voice: RemoteVoice | undefined, connection: SpeechConnection) {
  if (!voice) return connection.provider === 'local'
  if (voice.provider !== connection.provider || 'model' in voice && voice.model !== connection.model) return false
  if (voice.provider === 'compatible') return mediaRoot(voice.baseUrl) === connection.baseUrl
  return !('baseUrl' in voice) || voice.baseUrl === connection.baseUrl
}
export function voiceMatches(voice: RemoteVoice | undefined, connection: SpeechConnection) {
  if (!voiceInScope(voice, connection)) return false
  return voice?.provider !== 'openai' || !speechVoices.openai.some(([id]) => id === voice.voiceId) || voiceChoices('openai', connection.model).some(([id]) => id === voice.voiceId)
}
