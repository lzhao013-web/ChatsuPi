import { z } from 'zod'
import { mediaExtras } from './media-extras'

export const speechEmotions = { happy: '开心', sad: '悲伤', angry: '愤怒', fearful: '害怕', disgusted: '厌恶', surprised: '惊讶', calm: '平静', fluent: '生动', whisper: '低语' }
export const speechSettings = z.object({
  emotion: z.enum(Object.keys(speechEmotions) as (keyof typeof speechEmotions)[]).optional(),
  speed: z.number().optional(), volume: z.number().optional(), pitch: z.number().optional(),
  instructions: z.string().trim().min(1).max(1000).optional(), language: z.string().trim().min(1).max(40).optional(),
})
export const routerSpeechCatalog = z.strictObject({ model: z.string().min(1).max(256), instructions: z.boolean(), speed: z.tuple([z.number().positive(), z.number().positive()]).optional() })
export type RouterSpeechCatalog = z.infer<typeof routerSpeechCatalog>
export const sovitsLanguages = { zh: '中文', en: '英语', ja: '日语', ko: '韩语', yue: '粤语' }
const languages = { ja: '日语', ko: '韩语', de: '德语', fr: '法语', es: '西班牙语', it: '意大利语', pt: '葡萄牙语', vi: '越南语', id: '印尼语', ar: '阿拉伯语', ru: '俄语' }
const qwenLanguages = {
  ...languages, ms: '马来语', th: '泰语', tl: '菲律宾语', 'zh-yue': '粤语', 'zh-ne': '东北话', 'zh-gs': '甘肃话', 'zh-gz': '贵州话', 'zh-ha': '河南话',
  'zh-he': '河北话', 'zh-hb': '湖北话', 'zh-hn': '湖南话', 'zh-nx': '宁夏话', 'zh-sx': '陕西话', 'zh-shan': '山西话', 'zh-sd': '山东话', 'zh-qd': '青岛话',
  'zh-sc': '四川话', 'zh-cq': '重庆话', 'zh-yn': '云南话', 'zh-jx': '江西话', 'zh-zj': '浙江话', 'zh-nb': '宁波话', 'zh-sh': '上海话',
}
const miniLanguages = {
  auto: '自动增强', Chinese: '中文', 'Chinese,Yue': '粤语', English: '英语', Japanese: '日语', Korean: '韩语', French: '法语', German: '德语', Spanish: '西班牙语',
  Arabic: '阿拉伯语', Russian: '俄语', Portuguese: '葡萄牙语', Turkish: '土耳其语', Dutch: '荷兰语', Ukrainian: '乌克兰语', Vietnamese: '越南语', Indonesian: '印尼语',
  Italian: '意大利语', Thai: '泰语', Polish: '波兰语', Romanian: '罗马尼亚语', Greek: '希腊语', Czech: '捷克语', Finnish: '芬兰语', Hindi: '印地语', Bulgarian: '保加利亚语',
  Danish: '丹麦语', Hebrew: '希伯来语', Malay: '马来语', Slovak: '斯洛伐克语', Swedish: '瑞典语', Croatian: '克罗地亚语', Hungarian: '匈牙利语', Norwegian: '挪威语',
  Slovenian: '斯洛文尼亚语', Catalan: '加泰罗尼亚语', Nynorsk: '新挪威语', Afrikaans: '南非荷兰语',
}
type Range = { min: number; max: number; step: number; label: string }
type Target = { provider: string; model: string; catalog?: RouterSpeechCatalog }
export type SpeechCapabilities = {
  speed?: Range; volume?: Range; pitch?: Range; languages?: Record<string,string>; emotions?: (keyof typeof speechEmotions)[]
  instructions?: boolean; tagExample?: string; directory?: boolean
}
const speed = (min: number, max: number): Range => ({ min, max, step: 0.01, label: '语速倍数' })
const range = (label: string, min: number, max: number, step = 1): Range => ({ label, min, max, step })
export function speechCapabilities({ provider, model, catalog }: Target): SpeechCapabilities {
  const drama = isDrama3Model(model)
  const eleven = ['eleven_v3','eleven_v4','eleven_v4_turbo','elevenlabs/eleven-v3'].includes(model)
  switch (provider) {
    case 'minimax': {
      const emotions: (keyof typeof speechEmotions)[] = ['happy','sad','angry','fearful','disgusted','surprised','calm']
      if (/^speech-2\.[68]-/.test(model)) emotions.push('fluent')
      if (model.startsWith('speech-2.6-')) emotions.push('whisper')
      const boost = /^speech-2\.[68]-/.test(model) ? { ...miniLanguages, Persian: '波斯语', Filipino: '菲律宾语', Tamil: '泰米尔语' } : miniLanguages
      return { directory: true, emotions, languages: boost, speed: speed(0.5, 2), volume: range('音量', 0.01, 10, 0.01), pitch: range('音调', -12, 12) }
    }
    case 'openai': return { speed: speed(0.25, 4), instructions: model.startsWith('gpt-4o-mini-tts') }
    case 'elevenlabs': return { directory: true, speed: speed(0.7, 1.2), languages: model.endsWith('_v2_5') ? { zh: '中文', en: '英语', ...languages } : undefined, tagExample: eleven ? '[whispers]' : undefined }
    case 'google': return { directory: true, instructions: true }
    case 'aliyun': return { speed: speed(0.5, 2), volume: range('音量', 0, 100), pitch: range('音调倍数', 0.5, 2, 0.01), instructions: true,
      languages: model === 'qwen-audio-3.1-tts-flash' ? qwenLanguages : undefined }
    case 'doubao': return { speed: speed(0.5, 2), volume: range('音量倍数', 0.5, 2, 0.01) }
    case 'siliconflow': {
      const cosy = model === 'FunAudioLLM/CosyVoice2-0.5B'
      return { directory: true, speed: speed(0.25, 4), volume: range('增益（dB）', -10, 10, 0.1), instructions: cosy, tagExample: cosy ? '[breath]' : undefined }
    }
    case 'fish': return { directory: true, speed: speed(0.5, 2), volume: range('音量（dB）', -20, 20, 0.1), tagExample: drama || model.startsWith('s2') ? '[whispers]' : undefined }
    case 'sovits': return { speed: speed(0.5, 2), languages: { ...sovitsLanguages, auto: '自动识别' } }
    case 'openrouter': return { directory: true, instructions: catalog?.instructions, tagExample: eleven ? '[whispers]' : undefined,
      speed: catalog ? catalog.speed && speed(...catalog.speed) : eleven ? speed(0.7, 1.2) : undefined }
    case 'compatible': return { speed: speed(0.25, 4), tagExample: drama ? '[压低声音]' : eleven ? '[whispers]' : undefined }
    default: return { tagExample: drama ? '[压低声音]' : undefined }
  }
}
export function isDrama3Model(model: string) {
  return /(?:^|[^a-z0-9])drama[-_. ]?3(?:$|[^0-9])/i.test(model)
}
export function speechExtras(raw?: string) {
  return mediaExtras(raw, /^(?:model.*|input.*|instructions?|text.*|voice.*|speaker.*|ref.*|prompt.*|audio.*|response.*|output.*|stream.*|file.*|sample.*|format|speed|n|batch.*|headers?|user|messages?|tools?)$/i)
}
export type SpeechSettings = z.infer<typeof speechSettings>
export function validateSpeechSettings(value: Target & SpeechSettings & { extra?: string }, ctx: z.RefinementCtx) {
  const caps = speechCapabilities(value)
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (value.catalog && value.catalog.model !== value.model) issue('语音模型与目录不匹配，请重新选择模型。')
  for (const field of ['speed','volume','pitch'] as const) {
    const n = value[field], rule = caps[field]
    if (n === undefined) continue
    if (!rule) issue(`当前模型不支持${{ speed: '语速', volume: '音量', pitch: '音调' }[field]}，请清除该设置。`)
    else if (n < rule.min || n > rule.max || rule.step === 1 && !Number.isInteger(n)) issue(`${rule.label}应在 ${rule.min} 至 ${rule.max} 之间${rule.step === 1 ? '，须为整数' : ''}。`)
  }
  if (value.provider === 'doubao' && [value.speed, value.volume].some(n => n !== undefined && Number(n.toFixed(2)) !== n)) issue('豆包语音的语速和音量倍数最多保留两位小数。')
  if (value.emotion && !caps.emotions?.includes(value.emotion)) issue('当前模型不支持所选情绪，请更换或清除。')
  if (value.language && !Object.hasOwn(caps.languages ?? {}, value.language)) issue('当前模型不支持所选语种，请更换或清除。')
  if (value.provider === 'sovits' && !value.language) issue('请指定台词语种。')
  if (value.instructions && !caps.instructions) issue('当前模型不支持朗读指令，请清除该设置。')
  if (value.provider === 'aliyun' && value.instructions && value.model.startsWith('cosyvoice-') && value.instructions.replace(/\p{Script=Han}/gu, 'xx').length > 100) issue('CosyVoice 朗读指令最多 100 字符，汉字按两个字符计算。')
  if (value.extra) try { speechExtras(value.extra) } catch (error) { issue((error as Error).message) }
}
