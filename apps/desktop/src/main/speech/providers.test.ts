import { afterEach, assert, expect, it, vi } from 'vitest'
import { newSpeechPreset, newRemoteVoice, speechConnection, speechPresetSchema, voiceMatches, type SpeechPreset } from '@chatsupi/core/speech'
import { synthesizeCloudTurns, waveDuration } from './audio'
import { cloneMiniMax, listVoices } from './voices'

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

it('MiniMax 复刻同时处理官方示例的布尔标志和响应定义中的风控类型', async () => {
  const base_resp = { status_code: 0 }
  const fetch = vi.fn()
  for (const type of [0, 3]) fetch.mockResolvedValueOnce(Response.json({ base_resp, file: { file_id: '1234' } })).mockResolvedValueOnce(Response.json({ base_resp, input_sensitive: { type } }))
  vi.stubGlobal('fetch', fetch)
  await cloneMiniMax(Buffer.alloc(10), 'Voice_ok', { key, signal })
  await expect(cloneMiniMax(Buffer.alloc(10), 'Voice_bad', { key, signal })).rejects.toThrow('拒绝')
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

it('MiniMax 上传失败或已取消时不创建音色，错误隐藏凭据', async () => {
  const controller = new AbortController()
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ base_resp: { status_code: 400, status_msg: `录音无效 ${key}` } })).mockImplementationOnce(async () => {
    controller.abort(); return Response.json({ base_resp: { status_code: 0 }, file: { file_id: '1234' } })
  })
  vi.stubGlobal('fetch', fetch)
  const failed = cloneMiniMax(Buffer.alloc(10), 'MyVoice01', { key, signal })
  await expect(failed).rejects.toThrow('录音无效'); await expect(failed).rejects.not.toThrow(key)
  await expect(cloneMiniMax(Buffer.alloc(10), 'MyVoice02', { key, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('MiniMax 明确拒绝上传或复刻时指出步骤，只有未收到复刻结果才要求核实', async () => {
  const upload = () => Response.json({ base_resp: { status_code: 0 }, file: { file_id: '1234' } })
  const rejected = () => Response.json({ base_resp: { status_code: 2061, status_msg: `not support voice_clone ${key}` } })
  const fetch = vi.fn().mockResolvedValueOnce(rejected()).mockResolvedValueOnce(upload()).mockResolvedValueOnce(rejected())
    .mockResolvedValueOnce(upload()).mockRejectedValueOnce(new TypeError('fetch failed'))
  vi.stubGlobal('fetch', fetch)
  const clone = () => cloneMiniMax(Buffer.alloc(10), 'MyVoice01', { key, signal })
  await expect(clone()).rejects.toThrow(/上传.*2061.*套餐.*未提交复刻/)
  const denial = clone()
  await expect(denial).rejects.toThrow(/录音已上传.*复刻.*2061.*套餐/)
  await expect(denial).rejects.not.toThrow(/mock-key|结果未知|核对云端/)
  await expect(clone()).rejects.toThrow(/录音已上传.*复刻结果未知.*核对/)
  expect(fetch).toHaveBeenCalledTimes(5)
})

it('MiniMax 复刻成功状态的响应中途断开，不显示成功或原始网络错误', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ base_resp: { status_code: 0 }, file: { file_id: '1234' } }))
    .mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new Error('private-network')) } })))
  vi.stubGlobal('fetch', fetch)
  const result = cloneMiniMax(Buffer.alloc(10), 'MyVoice01', { key, signal })
  await expect(result).rejects.toThrow(/复刻结果未知.*连接中断/)
  await expect(result).rejects.not.toThrow('private-network')
})

it('目录只返回可选名称和 ID，不带回参考文本、账号信息或凭据', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ voices: [{ voice_id: 'a', name: 'A' }], has_more: true, next_page_token: 'a/b' }))
    .mockResolvedValueOnce(Response.json({ voices: [{ id: 'Kore', display_name: '坚定' }] }))
    .mockResolvedValueOnce(Response.json({ results: [{ uri: 'b', model: 'FunAudioLLM/CosyVoice2-0.5B', customName: 'B', text: '录音原文' }, { uri: 'c', model: 'other' }] }))
    .mockResolvedValueOnce(Response.json({ items: [{ _id: 'd', title: 'D', author: 'private' }], total: 1 }))
    .mockResolvedValueOnce(Response.json({ id: 'elevenlabs/eleven-v3', output_modalities: [{ type: 'speech', supported_parameters: { voice: { values: ['george'] } } }] }))
  vi.stubGlobal('fetch', fetch)
  const options = { key, signal }
  expect(await listVoices(connection('elevenlabs'), {}, options)).toEqual({ voices: [{ id: 'a', name: 'A' }], next: 'a/b' })
  expect(fetch.mock.calls[0][0]).toBe('https://api.elevenlabs.io/v2/voices?page_size=100')
  expect(await listVoices(connection('google'), { cursor: 'next/1' }, options)).toEqual({ voices: [{ id: 'Kore', name: '坚定' }] })
  expect(fetch.mock.calls[1][0]).toContain('page_token=next%2F1')
  expect(await listVoices(connection('siliconflow'), {}, options)).toEqual({ voices: [{ id: 'b', name: 'B' }] })
  expect(await listVoices(connection('fish'), {}, options)).toEqual({ voices: [{ id: 'd', name: 'D' }] })
  expect(await listVoices(connection('openrouter'), {}, options)).toEqual({ voices: [{ id: 'george', name: 'george' }] })
})
