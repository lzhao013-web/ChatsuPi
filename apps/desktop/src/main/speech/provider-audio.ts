import { z } from 'zod'
import { speechAudioLimit } from '@chatsupi/core/speech'
import { mediaErrorDetail } from '../media-error'
import { parseSpeechJson, readBody } from './http'

export type SpeechBytes = { wav: Buffer; pcm?: never } | { pcm: Buffer; rate: number; wav?: never }
const audio = z.object({ data: z.string().nullish() })
const baiLian = z.object({ code: z.string().optional(), message: z.string().optional(), output: z.object({ type: z.string().optional(), finish_reason: z.string().nullish(), audio: audio.optional() }).optional() })
const doubao = z.object({ code: z.number(), data: z.string().nullish(), message: z.string().optional() })
const interaction = z.object({ status: z.string().optional(), steps: z.array(z.object({ type: z.string(), content: z.array(z.object({ type: z.string(), data: z.string().optional() })).optional() })) })
function decode(value: string) {
  if (!value || value.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value)) throw new Error('服务返回的音频编码无效。')
  return Buffer.from(value, 'base64')
}
export async function geminiAudio(response: Response): Promise<SpeechBytes> {
  const result = interaction.safeParse(parseSpeechJson((await readBody(response, speechAudioLimit * 2)).toString()))
  if (!result.success || result.data.status && result.data.status !== 'completed') throw new Error('Gemini 没有完成语音合成。')
  const parts = result.data.steps.flatMap(step => step.type === 'model_output' ? step.content ?? [] : []).filter(p => p.type === 'audio')
  if (parts.length !== 1 || !parts[0].data) throw new Error('Gemini 未返回单段朗读音频。')
  return { pcm: decode(parts[0].data), rate: 24000 }
}

// 只处理服务推送的 PCM 块。不下载响应里的临时地址，缺少结束事件时不保存半段音频。
export async function eventAudio(response: Response, provider: 'doubao' | 'aliyun', key: string): Promise<SpeechBytes> {
  const stream = (await readBody(response, 2 * speechAudioLimit)).toString('utf8')
  const parts: Buffer[] = []
  let complete = false, size = 0
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith('data:') && !line.startsWith('{')) continue
    const event = parseSpeechJson(line.replace(/^data:\s*/, ''))
    let data: string | undefined | null
    if (provider === 'doubao') {
      const result = doubao.safeParse(event)
      if (!result.success) throw new Error('豆包语音响应格式无效。')
      const { code, message } = result.data
      if (code === 20000000) { complete = true; continue }
      if (code !== 0) throw new Error(`豆包语音请求失败（${code}）：${mediaErrorDetail(message, key) || '请检查音色和服务权限。'}`)
      data = result.data.data
    } else {
      const result = baiLian.safeParse(event)
      if (!result.success) throw new Error('百炼语音响应格式无效。')
      const { output, code, message } = result.data
      if (code || !output) throw new Error(`百炼语音请求失败：${mediaErrorDetail(message, key) || '请检查工作空间、模型和音色。'}`)
      if (output.finish_reason === 'stop') { complete = true; continue }
      if (output.type === 'sentence-synthesis') data = output.audio?.data
    }
    if (data) {
      const bytes = decode(data)
      size += bytes.length
      if (size > speechAudioLimit || complete) throw new Error('服务返回的音频过大或分段顺序有误。')
      parts.push(bytes)
    }
  }
  if (!complete || !size) throw new Error('语音服务未返回完整音频，已放弃本次结果。')
  return { pcm: Buffer.concat(parts, size), rate: 24000 }
}
