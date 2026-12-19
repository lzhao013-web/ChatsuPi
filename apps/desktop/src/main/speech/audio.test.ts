import { afterEach, describe, expect, it, vi } from 'vitest'
import { synthesizeCloudTurns, synthesizeSpeech, synthesizeSpeechTurns, waveDuration } from './audio'
import { planDramaSpeech, splitDramaPart } from './drama3'

function wave(samples: number, fill: number, hz = 44_100) {
  const data = new Uint8Array(44 + samples * 2)
  const buffer = Buffer.from(data.buffer)
  buffer.write('RIFF'); buffer.writeUInt32LE(data.length - 8, 4); buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(hz, 24); buffer.writeUInt32LE(hz * 2, 28)
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40)
  data.fill(fill, 44)
  return data
}

const config = { model: 'fish-drama3-q4-k-experts-q8-backbone', baseUrl: 'http://127.0.0.1:8080' }
const transcript = '这是参考音频的逐字稿。', reference = Buffer.from(wave(44_100 * 20, 2))
const playerResponse = (fill = 3, hz = 44_100) => new Response(wave(441, fill, hz), { headers: { 'content-type': 'audio/wav' } })
const contextError = () => Response.json({ error: { message: 'Drama 3 prompt plus max_tokens exceeds fish_drama3.context_length; increase it or shorten history' } }, { status: 400 })
const first = '“昨晚我绕过街角，沿着河堤走了很久，直到看见远处车站的灯。走到门口时，发现里面已经没人了。”'
const next = '“我原本想沿路返回，但又隐约听到栏杆后面有人喊我。声音很轻，我停了一会儿才听清。”'
const text = `${first}\n\n${next}\n\n${first}`
interface RequestBody {
  input: string; max_tokens?: number; voice_ref: { data: string }; reference_text: string
  options?: { text_chunk_size: number; text_chunk_mode: string }
}
function fakeSpeech(handle: (request: RequestBody, index: number) => Response) {
  const requests: RequestBody[] = []
  vi.stubGlobal('fetch', async (_url: URL, init: { body: string }) => {
    const body = JSON.parse(init.body) as RequestBody
    requests.push(body)
    return handle(body, requests.length - 1)
  })
  return requests
}
const signal = () => new AbortController().signal

afterEach(() => vi.unstubAllGlobals())

describe('分段合成请求', () => {
  it('只重拆明确超限的段落，全部成功后按原顺序拼成一个 WAV', async () => {
    const plan = planDramaSpeech(text, 20, transcript.length)
    expect(plan.length).toBeGreaterThan(1)
    const split = splitDramaPart(plan[1])!
    const requests = fakeSpeech((_body, index) => index === 1 ? contextError() : playerResponse(index + 1))
    const output = await synthesizeSpeech(config, reference, transcript, text, signal())
    expect(requests.map(({ input, max_tokens }) => [input, max_tokens])).toEqual([plan[0], ...[plan[1], ...split], ...plan.slice(2)]
      .map((part) => [part.text.trim(), part.maxTokens]))
    expect(requests.every((request) => !request.options && request.reference_text === transcript && request.voice_ref.data === requests[0].voice_ref.data)).toBe(true)
    expect(waveDuration(output)).toBeCloseTo((plan.length + 1) / 100)
    expect(Array.from({ length: plan.length + 1 }, (_, i) => output[44 + 882 * i])).toEqual([1, 3, 4, ...plan.slice(2).map((_, i) => i + 5)])
  })

  it('拆成的短段仍超限时终止，不降级成部分成功或连续重试', async () => {
    const requests = fakeSpeech((_body, index) => index === 0 ? playerResponse() : contextError())
    await expect(synthesizeSpeech(config, reference, transcript, text, signal())).rejects.toThrow('Drama 3 的语音上下文不足')
    expect(requests).toHaveLength(3)
  })

  it('不会因为普通 HTTP 400 重拆，其他模型保持原有单请求', async () => {
    const attempts = fakeSpeech(() => Response.json({ error: { message: '不支持当前采样率' } }, { status: 400 }))
    await expect(synthesizeSpeech(config, reference, transcript, text, signal())).rejects.toThrow(/HTTP 400.*不支持当前采样率/)
    expect(attempts).toHaveLength(1)
    const other = fakeSpeech(() => playerResponse())
    await synthesizeSpeech({ ...config, model: 'other' }, reference, transcript, text, signal())
    expect(other).toHaveLength(1)
    expect(other[0].input).toBe(text)
    expect(other[0].max_tokens).toBeUndefined()
  })

  it('本机服务返回参数校验错误时不把逐字稿和参考音频传回模型', async () => {
    fakeSpeech(body => Response.json({ detail: [{ msg: '音频格式不支持', input: body.reference_text, ctx: body.voice_ref }] }, { status: 422 }))
    const result = synthesizeSpeech({ ...config, model: 'other' }, Buffer.from('audio'), transcript, text, signal())
    await expect(result).rejects.toThrow(/HTTP 422.*音频格式不支持/)
    await expect(result).rejects.not.toThrow(/逐字稿|YXVkaW8=/)
  })

  it('续接时由 Drama 3 在一个说话人轮次内切分，换人仍分开请求', async () => {
    const requests = fakeSpeech((_request, index) => playerResponse(index + 1))
    const another = Buffer.from(wave(44_100, 8))
    const output = await synthesizeSpeechTurns(config, [
      { referenceId: 'main', transcript, text },
      { referenceId: 'guest', transcript: '这是配角的参考。', text: '我听见了。' },
      { referenceId: 'main', transcript, text: '那就好。' },
    ], (id) => id === 'main' ? reference : another, signal(), true)
    expect(requests.map(({ input, reference_text }) => [input, reference_text])).toEqual([[text, transcript], ['我听见了。', '这是配角的参考。'], ['那就好。', transcript]])
    expect(requests.map(({ voice_ref }) => voice_ref.data)).toEqual([reference, another, reference].map((voice) => voice.toString('base64')))
    expect(requests[0].options).toMatchObject({ text_chunk_mode: 'tag_aware' })
    expect(requests[0].options!.text_chunk_size).toBeGreaterThan(0)
    expect(requests[0].options!.text_chunk_size).toBeLessThan(Array.from(text).length)
    expect(waveDuration(output)).toBeCloseTo(0.03)
    expect([output[44], output[926], output[1808]]).toEqual([1, 2, 3])
  })

  it('续接模式遇到上下文超限时不会改用互不相干的分段请求', async () => {
    const requests = fakeSpeech(() => contextError())
    await expect(synthesizeSpeech(config, reference, transcript, text, signal(), true)).rejects.toThrow('Drama 3 的语音上下文不足')
    expect(requests).toHaveLength(1)
  })

  it('分段返回格式不一致时不生成损坏的文件', async () => {
    fakeSpeech((_request, index) => playerResponse(3, index === 0 ? 44_100 : 24_000))
    await expect(synthesizeSpeech(config, reference, transcript, text, signal())).rejects.toThrow('分段音频格式不一致')
  })

  it('云端多段台词并发合成并按原顺序拼接，任一段失败中止同批其余请求', async () => {
    let inFlight = 0, peak = 0
    const gates: (() => void)[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { input } = JSON.parse(init.body) as { input: string }
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise<void>((resolve) => { gates.push(resolve) })
      inFlight -= 1
      const fill = input === '第一句' ? 11 : input === '第二句' ? 22 : 33
      return new Response(new Uint8Array(480).fill(fill), { headers: { 'content-type': 'audio/pcm' } })
    })
    const cloud = { provider: 'openai' as const, baseUrl: 'https://api.openai.com/v1' as const, model: 'gpt-4o-mini-tts' }
    const promise = synthesizeCloudTurns(cloud, [
      { voiceId: 'alloy', text: '第一句' },
      { voiceId: 'alloy', text: '第二句' },
      { voiceId: 'alloy', text: '第三句' },
    ], 'test-key', signal())

    await vi.waitFor(() => expect(gates).toHaveLength(3))
    expect(peak).toBe(3)
    // 刻意按逆序完成，验证最终 WAV 严格按原句顺序拼接。
    gates[2](); gates[1](); gates[0]()
    const wav = await promise
    expect([wav[44], wav[44 + 480], wav[44 + 960]]).toEqual([11, 22, 33])

    let abortedCount = 0
    vi.stubGlobal('fetch', async (_url: string, init: { body: string; signal: AbortSignal }) => {
      const { input } = JSON.parse(init.body) as { input: string }
      if (input === '坏句') return new Response('bad', { status: 500 })
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => { abortedCount += 1; reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
      })
    })
    await expect(synthesizeCloudTurns(cloud, [
      { voiceId: 'alloy', text: '慢句' },
      { voiceId: 'alloy', text: '坏句' },
    ], 'test-key', signal())).rejects.toThrow(/HTTP 500/)
    expect(abortedCount).toBe(1)
  })
})
