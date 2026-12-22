import { z } from 'zod'
import { speechAudioLimit, speechExtras, type CloudSpeechConnection, type RemoteVoice } from '@chatsupi/core/speech'
import { checkMiniMax, parseSpeechJson, readBody, speechRequest, type SpeechHttp } from './http'
import { eventAudio, geminiAudio, type SpeechBytes } from './provider-audio'

const miniResult = z.object({ data: z.object({ audio: z.string(), status: z.literal(2) }) })
export type CloudTurn = { voiceId: string; voice?: RemoteVoice; text: string }

export async function googleSpeech(c: CloudSpeechConnection, turns: CloudTurn[], http: SpeechHttp) {
  const ids = [...new Set(turns.map(t => t.voiceId))]
  const speakers = ids.map((voice, index) => ({ speaker: `Speaker${index + 1}`, voice }))
  const content = turns.map(({ text, voiceId }) => ({ type: 'text', text, annotations: [{
    type: 'speech_metadata', style: c.instructions, speaker: ids.length > 1 ? speakers[ids.indexOf(voiceId)].speaker : undefined,
  }] }))
  const response = await speechRequest(`${c.baseUrl}/interactions`, http, {
    method: 'POST', headers: { 'x-goog-api-key': http.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: c.model, store: false, input: [{ type: 'user_input', content }],
      response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
      generation_config: { speech_config: ids.length > 1 ? { speakers } : [{ voice: ids[0] }] } }),
  })
  return geminiAudio(response)
}

export async function cloudSpeech(c: CloudSpeechConnection, turn: CloudTurn, http: SpeechHttp): Promise<SpeechBytes> {
  const { voiceId: voice, text } = turn, { key } = http
  const { provider, baseUrl, model, speed, volume, pitch, language, instructions } = c
  const headers: Record<string,string> = { 'Content-Type': 'application/json' }
  if (provider === 'elevenlabs') headers['xi-api-key'] = key
  else if (provider === 'doubao') headers['X-Api-Key'] = key
  else if (key && provider !== 'sovits') headers.Authorization = `Bearer ${key}`
  let url: string, body: unknown
  switch (provider) {
    case 'google': return googleSpeech(c, [turn], http)
    case 'minimax':
      url = `${baseUrl}/t2a_v2`
      body = { model, text, stream: false, output_format: 'hex', language_boost: language,
        voice_setting: { voice_id: voice, emotion: c.emotion, speed, vol: volume, pitch }, audio_setting: { format: 'pcm', sample_rate: 24000, channel: 1 } }
      break
    case 'elevenlabs':
      if (!/^[\w-]+$/.test(voice)) throw new Error('ElevenLabs 音色 ID 无效。')
      url = `${baseUrl}/text-to-speech/${encodeURIComponent(voice)}?output_format=pcm_24000`
      body = { text, model_id: model, language_code: language, voice_settings: speed === undefined ? undefined : { speed } }
      break
    case 'openai': case 'openrouter': case 'compatible':
      url = `${baseUrl}/audio/speech`
      body = { ...speechExtras(c.extra), model, input: text, voice, instructions, speed, response_format: provider === 'compatible' ? 'wav' : 'pcm' }
      break
    case 'siliconflow':
      url = `${baseUrl}/audio/speech`
      body = { model, input: instructions ? `${instructions}<|endofprompt|>${text}` : text, voice, speed, gain: volume, response_format: 'wav', sample_rate: 24000 }
      break
    case 'doubao': {
      const rate = (value?: number) => value === undefined ? undefined : Math.round(value * 100) - 100
      url = `${baseUrl}/tts/unidirectional/sse`
      headers['X-Api-Resource-Id'] = model
      headers['X-Api-Request-Id'] = crypto.randomUUID()
      body = { user: { uid: 'chatsupi' }, req_params: { text, speaker: voice, audio_params: {
        format: 'pcm', sample_rate: 24000, speech_rate: rate(speed), loudness_rate: rate(volume),
      } } }
      break
    }
    case 'aliyun':
      url = `${baseUrl}/services/audio/tts/SpeechSynthesizer`
      headers['X-DashScope-SSE'] = 'enable'
      body = { model, input: { text, voice, format: 'pcm', sample_rate: 24000, rate: speed, volume, pitch, instruction: instructions, language_hints: language && [language] } }
      break
    case 'fish':
      url = `${baseUrl}/v1/tts`
      headers.model = model
      body = { reference_id: voice, text, format: 'wav', prosody: speed === undefined && volume === undefined ? undefined : { speed, volume } }
      break
    case 'sovits':
      if (turn.voice?.provider !== 'sovits') throw new Error('请选择 GPT-SoVITS 服务端的参考录音。')
      url = `${baseUrl}/tts`
      body = { text, text_lang: language, ref_audio_path: voice, prompt_text: turn.voice.promptText, prompt_lang: turn.voice.promptLanguage,
        speed_factor: speed, media_type: 'wav', streaming_mode: false }
      break
  }
  const response = await speechRequest(url, http, { method: 'POST', headers, body: JSON.stringify(body) })
  if (provider === 'doubao' || provider === 'aliyun') return eventAudio(response, provider, key)
  if (provider === 'minimax') {
    const result = parseSpeechJson((await readBody(response, speechAudioLimit * 2 + 65536)).toString('utf8'))
    checkMiniMax(result, key)
    const hex = miniResult.safeParse(result).data?.data.audio
    if (!hex || hex.length % 4 || !/^[\da-f]+$/i.test(hex)) throw new Error('MiniMax 未返回完整的 PCM 音频。')
    return { pcm: Buffer.from(hex, 'hex'), rate: 24000 }
  }
  const wav = ['compatible','siliconflow','fish','sovits'].includes(provider)
  const format = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (format !== 'application/octet-stream' && !(wav ? /^audio\// : /^audio\/(?:pcm|raw|l16|x-pcm)$/).test(format ?? '')) {
    await response.body?.cancel(); throw new Error('语音服务未返回请求的音频格式。')
  }
  const bytes = await readBody(response, speechAudioLimit)
  return wav ? { wav: bytes } : { pcm: bytes, rate: provider === 'openrouter' && model.startsWith('heygen/') ? 44100 : 24000 }
}
