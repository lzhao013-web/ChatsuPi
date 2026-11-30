import { z } from 'zod'
import { speechAudioLimit, type SpeechConnection } from '@chatsupi/core/speech'

async function readBody(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('语音服务未返回内容。')
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw new Error('语音服务返回的数据过大，请缩短台词。')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  return Buffer.concat(chunks, size)
}

const miniResult = z.object({ base_resp: z.object({ status_code: z.number() }), data: z.object({ audio: z.string().optional(), status: z.number() }).nullish() })

/** 除兼容接口直接返回 WAV 外，统一请求 24 kHz、16 位单声道 PCM。 */
export async function cloudSpeech(c: SpeechConnection, voice: string, text: string, key: string, signal: AbortSignal) {
  const headers: Record<string,string> = { 'Content-Type': 'application/json' }
  if (key) {
    if (c.provider === 'elevenlabs') headers['xi-api-key'] = key
    else headers.Authorization = `Bearer ${key}`
  }
  let url: string, body: unknown
  switch (c.provider) {
    case 'minimax':
      url = `${c.baseUrl}/t2a_v2`
      body = { model: c.model, text, stream: false, output_format: 'hex', voice_setting: { voice_id: voice, ...('emotion' in c && { emotion: c.emotion }), ...('speed' in c && { speed: c.speed }) }, audio_setting: { format: 'pcm', sample_rate: 24000, channel: 1 } }
      break
    case 'elevenlabs':
      if (!/^[\w-]+$/.test(voice)) throw new Error('ElevenLabs 音色 ID 无效。')
      url = `${c.baseUrl}/text-to-speech/${encodeURIComponent(voice)}?output_format=pcm_24000`
      body = { text, model_id: c.model }
      break
    case 'openai': case 'compatible':
      url = `${c.baseUrl}/audio/speech`
      body = { model: c.model, input: text, voice, response_format: c.provider === 'compatible' ? 'wav' : 'pcm' }
      break
    default: throw new Error('本地克隆服务不接受云端音色。')
  }
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal })
  if (!response.ok) { await response.body?.cancel(); throw new Error(`语音服务返回 HTTP ${response.status}，请检查凭据、模型和音色。`) }
  if (c.provider === 'minimax') {
    const result = miniResult.parse(JSON.parse((await readBody(response, speechAudioLimit * 2 + 65536)).toString('utf8')))
    if (result.base_resp.status_code !== 0) throw new Error(`MiniMax 合成失败（${result.base_resp.status_code}），请检查音色和账户。`)
    const hex = result.data?.audio
    if (result.data?.status !== 2 || !hex || hex.length % 4 || !/^[\da-f]+$/i.test(hex)) throw new Error('MiniMax 未返回完整的 PCM 音频。')
    return { pcm: Buffer.from(hex, 'hex') }
  }
  if (!/^(audio\/|application\/octet-stream)/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw new Error('语音服务未返回音频。') }
  const bytes = await readBody(response, speechAudioLimit)
  return c.provider === 'compatible' ? { wav: bytes } : { pcm: bytes }
}
