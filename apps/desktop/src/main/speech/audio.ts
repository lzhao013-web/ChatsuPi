import { cloudSpeech, googleSpeech, type CloudTurn } from './cloud'
import { readMediaError } from '../media-error'
import { ConcurrencyLimiter } from '../concurrency'
import { type CloudSpeechConnection, speechVoices, localSpeechRoot, isDrama3Model, speechAudioLimit, speechRate, speechReferenceLimit, speechReferenceSeconds } from '@chatsupi/core/speech'
import { planDramaSpeech, splitDramaPart, type DramaPart } from './drama3'

type LocalSpeechService = { baseUrl: string; model: string }

function readWave(wav: Buffer, reference = false) {
  const fail = () => new Error(reference ? '参考音频须为不超过 30 秒的单声道 PCM WAV。' : '语音服务没有返回有效的 PCM WAV 音频。')
  if (wav.length < 44 || wav.length > (reference ? speechReferenceLimit : speechAudioLimit) || wav.toString('ascii', 0, 4) !== 'RIFF'
    || wav.readUInt32LE(4) !== wav.length - 8 || wav.toString('ascii', 8, 12) !== 'WAVE') throw fail()
  let alignment = 0, rate = 0, data: Buffer | undefined
  for (let offset = 12; offset + 8 <= wav.length;) {
    const chunk = wav.toString('ascii', offset, offset + 4), size = wav.readUInt32LE(offset + 4), start = offset + 8
    offset = start + size + size % 2
    if (offset > wav.length) throw fail()
    if (chunk === 'fmt ' && size >= 16) {
      const encoding = wav.readUInt16LE(start), channels = wav.readUInt16LE(start + 2), bits = wav.readUInt16LE(start + 14)
      const samples = wav.readUInt32LE(start + 4)
      alignment = wav.readUInt16LE(start + 12)
      rate = wav.readUInt32LE(start + 8)
      if (encoding !== 1 || bits !== 16 || (channels !== 1 && channels !== 2) || alignment !== channels * 2 || rate !== alignment * samples || !samples
        || (reference && (samples !== speechRate || channels !== 1))) throw fail()
    }
    if (chunk === 'data') data = wav.subarray(start, start + size)
  }
  if (!rate || !data?.length || data.length % alignment !== 0 || (reference && data.length / rate > speechReferenceSeconds)) throw fail()
  return { alignment, rate, data }
}

export function waveDuration(wav: Buffer, reference = false): number {
  const { rate, data } = readWave(wav, reference)
  return data.length / rate
}

function combineWaves(parts: ReturnType<typeof readWave>[], size: number): Buffer {
  const { rate, alignment } = parts[0]
  const header = Buffer.alloc(44)
  header.write('RIFF'); header.writeUInt32LE(size + 36, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20); header.writeUInt16LE(alignment / 2, 22); header.writeUInt32LE(rate / alignment, 24)
  header.writeUInt32LE(rate, 28); header.writeUInt16LE(alignment, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(size, 40)
  return Buffer.concat([header, ...parts.map(({ data }) => data)], size + 44)
}

class SpeechWaves {
  private readonly parts: ReturnType<typeof readWave>[] = []
  private size = 0
  private single: Buffer | undefined

  append(wav: Buffer): void {
    const pcm = readWave(wav), first = this.parts[0]
    if (first && (pcm.rate !== first.rate || pcm.alignment !== first.alignment)) throw new Error('语音服务返回的分段音频格式不一致。')
    this.size += pcm.data.length
    if (this.size + 44 > speechAudioLimit) throw new Error('生成的音频超过 16 MiB，请减少本次台词。')
    this.single = first ? undefined : wav
    this.parts.push(pcm)
  }

  finish(): Buffer {
    return this.single ?? combineWaves(this.parts, this.size)
  }
}

export async function synthesizeSpeechTurns(config: LocalSpeechService, turns: { referenceId: string; transcript: string; text: string }[],
  reference: (id: string) => Buffer, signal: AbortSignal, continuePerformance: boolean): Promise<Buffer> {
  const waves = new SpeechWaves()
  for (const turn of turns) {
    signal.throwIfAborted()
    waves.append(await synthesizeSpeech(config, reference(turn.referenceId), turn.transcript, turn.text, signal, continuePerformance))
  }
  return waves.finish()
}

export type CloudTurnScheduler = <T>(signal: AbortSignal, work: (effectiveSignal: AbortSignal) => Promise<T>) => Promise<T>

const defaultCloudTurnConcurrency = 3

export async function synthesizeCloudTurns(
  config: CloudSpeechConnection,
  turns: CloudTurn[],
  key: string,
  signal: AbortSignal,
  proxyUrl?: string,
  schedule?: CloudTurnScheduler,
) {
  if (!turns.length) throw new Error('缺少待合成的台词。')
  const runTurn: CloudTurnScheduler = schedule ?? (() => {
    const limiter = new ConcurrencyLimiter(defaultCloudTurnConcurrency)
    return (turnSignal, work) => limiter.run(turnSignal, () => work(turnSignal))
  })()
  let results: Awaited<ReturnType<typeof cloudSpeech>>[]
  const duo = config.provider === 'google' && new Set(turns.map(t => t.voiceId)).size === 2 && turns.every(t => speechVoices.google.some(([id]) => id === t.voiceId))
  if (duo) {
    results = [await runTurn(signal, signal => googleSpeech(config, turns, { key, signal, proxyUrl }))]
  } else if (turns.length === 1) {
    results = [await runTurn(signal, signal => cloudSpeech(config, turns[0], { key, signal, proxyUrl }))]
  } else {
    const batchController = new AbortController()
    const batchSignal = AbortSignal.any([signal, batchController.signal])
    results = await Promise.all(turns.map(async (turn) => {
      try {
        return await runTurn(batchSignal, signal => cloudSpeech(config, turn, { key, signal, proxyUrl }))
      } catch (error) {
        batchController.abort()
        throw error
      }
    }))
  }
  const waves = new SpeechWaves()
  for (const audio of results) {
    if (audio.wav) waves.append(audio.wav)
    else {
      const data = audio.pcm
      if (!data.length || data.length % 2) throw new Error('语音服务未返回完整的 16 位 PCM 音频。')
      waves.append(combineWaves([{ rate: audio.rate * 2, alignment: 2, data }], data.length))
    }
  }
  return waves.finish()
}

export function speechEndpoint(baseUrl: string): URL {
  return new URL(`${localSpeechRoot(baseUrl)}/audio/speech`)
}

class DramaContextError extends Error {
  constructor(detail: string) { super(`Drama 3 的语音上下文不足。请缩短参考音频并使用对应逐字稿，或提高服务端的 fish_drama3.context_length。HTTP 400：${detail}`) }
}

async function fetchSpeech(config: LocalSpeechService, reference: string, transcript: string, text: string, signal: AbortSignal,
  maxTokens?: number, nativeChunkSize?: number): Promise<Buffer> {
  let response: Response
  try {
    response = await fetch(speechEndpoint(config.baseUrl), {
      method: 'POST', redirect: 'error', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: config.model, input: text, response_format: 'wav',
        voice_ref: { type: 'base64', data: reference }, reference_text: transcript,
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
        ...(nativeChunkSize === undefined ? {} : { options: { text_chunk_size: nativeChunkSize, text_chunk_mode: 'tag_aware' } }) }),
    })
  } catch {
    signal.throwIfAborted()
    throw new Error('无法连接语音服务，请检查地址与服务状态。')
  }
  if (!response.ok) {
    const detail = await readMediaError(response, signal)
    if (maxTokens !== undefined && response.status === 400 && detail?.includes('Drama 3 prompt plus max_tokens exceeds fish_drama3.context_length')) {
      throw new DramaContextError(detail)
    }
    throw new Error(`语音服务请求失败（HTTP ${response.status}）${detail ? `：${detail}` : '。'}`)
  }
  if (!response.headers.get('content-type')?.split(';')[0].trim().match(/^audio\/(?:x-)?wav$/i)) {
    await response.body?.cancel()
    throw new Error('语音服务未返回 WAV 音频。')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('语音服务返回了空音频。')
  const parts: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > speechAudioLimit) throw new Error('生成的音频超过 16 MiB，请减少本次台词。')
      parts.push(Buffer.from(value))
    }
  } finally { await reader.cancel() }
  return Buffer.concat(parts, size)
}

export async function synthesizeSpeech(config: LocalSpeechService, reference: Buffer, transcript: string, text: string, signal: AbortSignal,
  continuePerformance = false): Promise<Buffer> {
  const encoded = reference.toString('base64')
  if (!isDrama3Model(config.model)) {
    const wav = await fetchSpeech(config, encoded, transcript, text, signal)
    waveDuration(wav)
    return wav
  }
  const plan = planDramaSpeech(text, waveDuration(reference, true), transcript.length)
  if (continuePerformance) {
    // 每个说话人轮次只有一个请求。Drama 3 在同一请求内切分，并用已生成的音频帧为后续段落提供上下文。
    const maxTokens = Math.max(...plan.map((part) => part.maxTokens))
    const chunkSize = Math.min(128, Math.max(...plan.map((part) => Array.from(part.text.trim()).length)))
    const wav = await fetchSpeech(config, encoded, transcript, text, signal, maxTokens, chunkSize)
    waveDuration(wav)
    return wav
  }
  const waves = new SpeechWaves()
  async function generate(part: DramaPart, allowSplit: boolean): Promise<void> {
    signal.throwIfAborted()
    let wav: Buffer
    try { wav = await fetchSpeech(config, encoded, transcript, part.text.trim(), signal, part.maxTokens) }
    catch (error) {
      if (!(error instanceof DramaContextError) || !allowSplit) throw error
      const split = splitDramaPart(part)
      if (!split) throw error
      for (const smaller of split) await generate(smaller, false)
      return
    }
    waves.append(wav)
  }
  for (const part of plan) await generate(part, true)
  return waves.finish()
}
