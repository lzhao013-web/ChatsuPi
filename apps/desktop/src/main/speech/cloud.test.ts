import { afterEach, assert, expect, it, vi } from 'vitest'
import { newSpeechPreset, remoteVoiceSchema, speechConnection, voiceMatches, type SpeechPreset } from '@chatsupi/core/speech'
import { mediaCredentialScope } from '@chatsupi/core/illustration'
import { synthesizeCloudTurns, waveDuration } from './audio'

const signal = new AbortController().signal, base = { id: crypto.randomUUID(), name: '语音', provider: 'compatible' as const }
const turns = [{ voiceId: 'alice', text: '别走。' }, { voiceId: 'bob', text: '我在。' }]
function cloudConnection(config: SpeechPreset) {
  const connection = speechConnection(config)
  assert(connection && connection.provider !== 'local')
  return connection
}
afterEach(() => vi.unstubAllGlobals())
it.each(['openai','elevenlabs','minimax'] as const)('%s 只发送对应音色和原台词，按顺序将两轮 PCM 保存为一条 WAV', async provider => {
  const config = cloudConnection(provider === 'minimax' ? { ...base, provider, model: 'speech-2.8-turbo', emotion: 'calm', speed: 1.1 } : newSpeechPreset(provider))
  let count = 0
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
    const bytes = new Uint8Array(480).fill(++count)
    return provider === 'minimax' ? Response.json({ base_resp: { status_code: 0 }, data: { status: 2, audio: Buffer.from(bytes).toString('hex') } }) : new Response(bytes, { headers: { 'content-type': 'audio/pcm' } })
  }); vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const file = await synthesizeCloudTurns(config, turns, 'testing', controller.signal)
  expect(waveDuration(file)).toBeCloseTo(0.02); expect([file[44], file[524]]).toEqual([1,2])
  for (const [i,[url, init]] of fetch.mock.calls.entries()) {
    const { voiceId, text } = turns[i], payload = JSON.parse(String(init.body))
    expect(init.signal?.aborted).toBe(false); expect(init.redirect).toBe('error')
    if (provider === 'openai') { expect(url).toBe('https://api.openai.com/v1/audio/speech'); expect(payload).toEqual({ input: text, voice: voiceId, model: 'gpt-4o-mini-tts', response_format: 'pcm' }) }
    if (provider === 'elevenlabs') { expect(url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=pcm_24000`); expect(payload).toEqual({ model_id:'eleven_multilingual_v2', text }); expect(new Headers(init.headers).get('xi-api-key')).toBe('testing') }
    if (provider === 'minimax') { expect(url).toBe('https://api.minimax.cn/v1/t2a_v2'); expect(payload).toMatchObject({ text, voice_setting: { voice_id: voiceId, emotion:'calm', speed:1.1 }, audio_setting: { format:'pcm', channel:1, sample_rate:24000 } }) }
    expect(payload).not.toHaveProperty('voice_ref'); expect(payload).not.toHaveProperty('reference_text')
  }
  controller.abort()
  for (const [, init] of fetch.mock.calls) expect(init.signal?.aborted).toBe(true)
})
it('兼容服务使用自己的根地址，接受 PCM WAV，拒绝把其他编码当作 PCM 播放', async () => {
  const config = cloudConnection({ ...base, model: 'my-tts', baseUrl: 'http://localhost:8123/custom/v1/' })
  const wav = Buffer.alloc(48)
  wav.write('RIFF'); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40)
  let result = wav
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('http://localhost:8123/custom/v1/audio/speech')
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    expect(JSON.parse(String(init.body))).toEqual({ model: 'my-tts', input: turns[0].text, voice: 'alice', response_format: 'wav' })
    return new Response(result, { headers: { 'content-type': 'audio/wav' } })
  })
  expect(await synthesizeCloudTurns(config, turns.slice(0, 1), '', signal)).toEqual(wav)
  result = Buffer.from('ID3')
  await expect(synthesizeCloudTurns(config, turns.slice(0, 1), '', signal)).rejects.toThrow('PCM WAV')
})
it('兼容服务返回纯文本错误时只取首行，响应中途断开时仍有 HTTP 状态', async () => {
  const config = cloudConnection({ ...base, model: 'my-tts', baseUrl: 'http://localhost:8123/v1' })
  vi.stubGlobal('fetch', async () => new Response('模型尚未加载\nprivate-debug', { status: 503 }))
  await expect(synthesizeCloudTurns(config, turns, '', signal)).rejects.toThrow(/HTTP 503.*模型尚未加载$/)
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private-error')) } }), { status: 503 }))
  await expect(synthesizeCloudTurns(config, turns, '', signal)).rejects.toThrow(/^语音服务返回 HTTP 503，请检查凭据、模型和音色。$/)
})
it('ElevenLabs 失败时保留音色错误，剔除密钥和请求信息', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ detail: { status: 'voice_not_found', message: '该音色不可用 synthetic-speech-key', input: 'private-text' } }, { status: 404 }))
  const result = synthesizeCloudTurns(cloudConnection(newSpeechPreset('elevenlabs')), turns, 'synthetic-speech-key', signal)
  await expect(result).rejects.toThrow(/HTTP 404.*该音色不可用/)
  await expect(result).rejects.not.toThrow(/synthetic-speech-key|private-text/)
})
it('MiniMax 的 HTTP 成功但业务失败时返回脱敏原因，不保存部分声音', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ base_resp: { status_code: 1004, status_msg: '账户无权访问 synthetic-speech-key' }, data: null }))
  const result = synthesizeCloudTurns(cloudConnection(newSpeechPreset('minimax')), turns, 'synthetic-speech-key', signal)
  await expect(result).rejects.toThrow(/1004.*账户无权访问/)
  await expect(result).rejects.not.toThrow('synthetic-speech-key')
})
it('MiniMax 保留自定义音色、音量、音调和语种，拒绝不适用于 2.8 的低语情绪', async () => {
  const { speechPresetSchema } = await import('@chatsupi/core/speech')
  const preset = { ...newSpeechPreset('minimax'), volume: 0.8, pitch: -2, language: 'Chinese', emotion: 'fluent' }
  const config = cloudConnection(speechPresetSchema.parse(preset))
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ voice_setting: { voice_id: 'private', vol: 0.8, pitch: -2, emotion: 'fluent' }, language_boost: 'Chinese' })
    return Response.json({ base_resp: { status_code: 0 }, data: { status: 2, audio: '0000' } })
  })
  await synthesizeCloudTurns(config, [{ voiceId: 'private', text: '早安' }], 'test', signal)
  expect(speechPresetSchema.safeParse({ ...preset, emotion: 'whisper' }).success).toBe(false)
})
it('兼容音色和密钥按完整根地址隔离，内置与本地服务不能借用', () => {
  const cfg = { ...base, baseUrl:'https://example.test/team-a/v1/', model:'test' }
  const voice = remoteVoiceSchema.parse({ provider:'compatible', voiceId:'private', baseUrl:'https://example.test/team-a/v1' })
  const c = speechConnection(cfg)!
  expect(voiceMatches(voice,c)).toBe(true); expect(voiceMatches(undefined,c)).toBe(false)
  expect(voiceMatches(voice,speechConnection({ ...cfg, baseUrl:'https://example.test/team-b/v1' })!)).toBe(false)
  expect(voiceMatches(voice,speechConnection(newSpeechPreset('openai'))!)).toBe(false)
  expect(mediaCredentialScope('compatible',cfg.baseUrl)).toBe(`compatible:${c.baseUrl}`)
  expect(() => mediaCredentialScope('compatible','https://user:pass@example.test')).toThrow()
})
