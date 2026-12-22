import { afterEach, assert, expect, it, vi } from 'vitest'
import { newSpeechPreset, newRemoteVoice, speechConnection, speechPresetSchema, voiceMatches, type SpeechPreset } from '@chatsupi/core/speech'
import { synthesizeCloudTurns, waveDuration } from './audio'

const key = 'mock-key', signal = new AbortController().signal
function connection(provider: SpeechPreset['provider'], fields: Record<string, unknown> = {}) {
  const preset = speechPresetSchema.parse({ ...newSpeechPreset(provider), ...fields })
  const c = speechConnection(preset)
  assert(c && c.provider !== 'local')
  return c
}
const turn = { voiceId: 'private', text: '你好。' }
const pcm = Buffer.alloc(480, 3).toString('base64')
function wav() {
  const file = Buffer.alloc(524)
  file.write('RIFF'); file.writeUInt32LE(516, 4); file.write('WAVEfmt ', 8); file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22); file.writeUInt32LE(24000, 24); file.writeUInt32LE(48000, 28)
  file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(480, 40)
  return new Response(file, { headers: { 'content-type': 'audio/wav' } })
}
afterEach(() => vi.unstubAllGlobals())

it('Gemini 内置双人对话保留说话顺序和风格，私有音色按轮次独立发送', async () => {
  const config = connection('google', { instructions: '轻声' })
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions')
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe(key)
    return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'audio', data: pcm }] }] })
  })
  vi.stubGlobal('fetch', fetch)
  const turns = [{ voiceId: 'Kore', text: '你好' }, { voiceId: 'Puck', text: '早' }]
  expect(waveDuration(await synthesizeCloudTurns(config, turns, key, signal))).toBe(0.01)
  expect(fetch).toHaveBeenCalledTimes(1)
  const body = JSON.parse(String(fetch.mock.calls[0][1].body))
  expect(body).toMatchObject({ store: false, response_format: { mime_type: 'audio/l16', sample_rate: 24000 }, generation_config: { speech_config: { speakers: [{ voice: 'Kore' }, { voice: 'Puck' }] } } })
  for (const [i, { text }] of turns.entries()) expect(body.input[0].content[i]).toMatchObject({ text, annotations: [{ style: '轻声', speaker: body.generation_config.speech_config.speakers[i].speaker }] })
  expect(waveDuration(await synthesizeCloudTurns(config, [turn, turns[1]], key, signal))).toBe(0.02)
  expect(fetch).toHaveBeenCalledTimes(3)
})

it.each(['aliyun','doubao'] as const)('%s 按协议接收多个音频块，缺少完成标记不保存半段音频', async provider => {
  const config = connection(provider, { speed: 0.8, ...(provider === 'aliyun' ? { workspace: 'ws-example', instructions: '愉快', language: 'zh-yue' } : { volume: 1.1 }) })
  let complete = true
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers), body = JSON.parse(String(init.body))
    if (provider === 'aliyun') {
      expect(url).toBe('https://ws-example.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer')
      expect(headers.get('X-DashScope-SSE')).toBe('enable')
      expect(body.input).toMatchObject({ text: turn.text, voice: 'private', rate: 0.8, language_hints: ['zh-yue'], instruction: '愉快' })
      return new Response(`data:{"output":{"type":"sentence-synthesis","audio":{"data":"${pcm}"}}}\r\n\r\n`.repeat(2) + (complete ? 'data:{"output":{"finish_reason":"stop"}}' : ''))
    }
    expect(url).toBe('https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse')
    expect(headers.get('X-Api-Key')).toBe(key); expect(headers.get('X-Api-Resource-Id')).toBe(config.model)
    expect(headers.has('authorization')).toBe(false)
    expect(body.req_params).toMatchObject({ text: turn.text, speaker: 'private', audio_params: { speech_rate: -20, loudness_rate: 10 } })
    return new Response(`event: 352\ndata: {"code":0,"data":"${pcm}"}\n\n`.repeat(2) + (complete ? 'event: 152\ndata: {"code":20000000}' : ''))
  })
  expect(waveDuration(await synthesizeCloudTurns(config, [turn], key, signal))).toBe(0.02)
  complete = false
  await expect(synthesizeCloudTurns(config, [turn], key, signal)).rejects.toThrow('完整音频')
})

it.each(['siliconflow','sovits','fish','compatible','openrouter'] as const)('%s 只传所选服务的参数，使用实际返回格式', async provider => {
  const config = connection(provider, { speed: 1.1, ...(provider === 'compatible' ? { baseUrl: 'http://localhost:8080', model: 'custom', extra: '{"temperature":0.4}' } : {}) })
  const remote = { ...newRemoteVoice(config), voiceId: 'speaker' }
  if (remote.provider === 'sovits') remote.promptText = '录音原文'
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers), body = JSON.parse(String(init.body))
    expect(init.redirect).toBe('error')
    if (provider === 'sovits') {
      expect(headers.has('authorization')).toBe(false); expect(url).toBe('http://127.0.0.1:9880/tts')
      expect(body).toEqual({ ref_audio_path: 'speaker', text_lang: 'zh', text: turn.text, prompt_text: '录音原文', prompt_lang: 'zh', media_type: 'wav', speed_factor: 1.1, streaming_mode: false })
    } else if (provider === 'fish') {
      expect(url).toBe('https://api.fish.audio/v1/tts'); expect(headers.get('model')).toBe('s3-pro')
      expect(body).toEqual({ reference_id: 'speaker', text: turn.text, format: 'wav', prosody: { speed: 1.1 } })
    } else {
      expect(url).toBe(`${config.baseUrl}/audio/speech`)
      expect(body).toEqual({ voice: 'speaker', model: config.model, input: turn.text, speed: 1.1, response_format: provider === 'openrouter' ? 'pcm' : 'wav', ...(provider === 'compatible' && { temperature: 0.4 }), ...(provider === 'siliconflow' && { sample_rate: 24000 }) })
    }
    return provider === 'openrouter' ? new Response(new Uint8Array(480), { headers: { 'content-type': 'audio/pcm' } }) : wav()
  })
  const result = await synthesizeCloudTurns(config, [{ voiceId: remote.voiceId, voice: remote, text: turn.text }], key, signal)
  expect(waveDuration(result)).toBe(0.01)
})

it('预设限制：音色按工作空间、服务地址和模型隔离，兼容参数不能改写请求内容或凭据', () => {
  for (const c of [connection('aliyun', { workspace: 'ws-space' }), connection('siliconflow'), connection('doubao'), connection('openrouter'), connection('sovits')]) {
    const v = newRemoteVoice(c)
    expect(voiceMatches(v, c)).toBe(true)
    if ('model' in v) expect(voiceMatches(v, { ...c, model: 'other' })).toBe(false)
    if ('baseUrl' in v) expect(voiceMatches(v, { ...c, baseUrl: 'https://other.test' })).toBe(false)
  }
  for (const key of ['api_key','voice','response_format','ref_audio','speed','model','input','stream','callback_url','instructions']) {
    expect(() => connection('compatible', { model: 'test', baseUrl: 'http://localhost:8080', extra: JSON.stringify({ [key]: 'test' }) })).toThrow('额外参数')
  }
  expect(() => connection('openai', { model: 'tts-1', instructions: '悄悄说' })).toThrow('朗读指令')
  expect(() => connection('aliyun', { workspace: 'ws-test', model: 'cosyvoice-v3-flash', instructions: '啊'.repeat(51) })).toThrow('100 字符')
})

it('硅基流动仅给 CosyVoice2 发送带分隔标记的指令，允许小数增益', async () => {
  const settings = { instructions: '轻声', volume: -1.5 }
  expect(() => connection('siliconflow', { ...settings, model: 'fnlp/MOSS-TTSD-v0.5' })).toThrow('朗读指令')
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ input: `轻声<|endofprompt|>${turn.text}`, gain: -1.5 })
    return wav()
  })
  await synthesizeCloudTurns(connection('siliconflow', settings), [turn], key, signal)
})
