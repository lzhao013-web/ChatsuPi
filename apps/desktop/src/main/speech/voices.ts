import { z } from 'zod'
import { speechRoots, type SpeechConnection, type VoicePage, type VoiceQuery } from '@chatsupi/core/speech'
import { checkMiniMax, parseSpeechJson, readBody, speechRequest, SpeechRejected, SpeechOutcomeUnknown, type SpeechHttp } from './http'

const id = z.string().trim().min(1).max(256), name = z.string().trim().max(256).nullish()
const cursor = z.string().max(4096).nullish()
const miniVoice = z.object({ voice_id: id, voice_name: name })
const miniPage = z.object({ system_voice: z.array(miniVoice).nullish(), voice_cloning: z.array(miniVoice).nullish(), voice_generation: z.array(miniVoice).nullish(), has_more: z.boolean().optional(), next_cursor: cursor })
function checked<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new Error('服务返回的音色信息不完整，请检查账号和接口。')
  return parsed.data
}
async function miniRequest(path: string, body: FormData | string, http: SpeechHttp) {
  const headers = new Headers({ Authorization: `Bearer ${http.key}` })
  if (typeof body === 'string') headers.set('Content-Type', 'application/json')
  const response = await speechRequest(`${speechRoots.minimax}/${path}`, http, { method: 'POST', headers, body })
  const result = parseSpeechJson((await readBody(response, 2 * 1024 * 1024)).toString('utf8'))
  checkMiniMax(result, http.key)
  return result
}

export async function cloneMiniMax(wav: Buffer, voiceId: string, http: SpeechHttp) {
  const data = new FormData()
  data.append('purpose', 'voice_clone')
  data.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'reference.wav')
  let fileId: string
  try {
    const upload = await miniRequest('files/upload', data, http)
    fileId = checked(z.object({ file: z.object({ file_id: z.string().regex(/^[1-9]\d{0,18}$/) }) }), upload).file.file_id
  } catch (error) {
    if (error instanceof SpeechRejected) throw new SpeechRejected(`录音上传被拒绝：${error.message} 未提交复刻。`)
    const reason = http.signal.aborted ? '等待已停止。' : (error as Error).message
    throw new SpeechOutcomeUnknown(`未能确认录音上传结果：${reason} 未提交复刻。`)
  }
  if (http.signal.aborted) throw new DOMException('录音已上传，已停止，未提交复刻。', 'AbortError')
  try {
    const clone = await miniRequest('voice_clone', `{"file_id":${fileId},"voice_id":${JSON.stringify(voiceId)}}`, http)
    // 官方示例用布尔值，响应定义用含 type 的对象，0 表示正常。
    const sensitive = z.union([z.boolean(), z.object({ type: z.int() }).transform(value => value.type !== 0)])
    if (checked(z.object({ input_sensitive: sensitive.optional() }), clone).input_sensitive) throw new SpeechRejected('MiniMax 拒绝了该录音，请检查参考内容。')
  } catch (error) {
    if (error instanceof SpeechRejected) throw new SpeechRejected(`录音已上传，复刻被拒绝：${error.message}`)
    throw new SpeechOutcomeUnknown(`录音已上传，复刻结果未知。请先核对 MiniMax 账号中的「${voiceId}」再重试。${http.signal.aborted ? '' : (error as Error).message}`)
  }
}

export async function listVoices(c: SpeechConnection, query: VoiceQuery, http: SpeechHttp): Promise<VoicePage> {
  const get = async (url: URL, headers: Record<string,string>) => {
    const response = await speechRequest(url.href, http, { headers })
    return parseSpeechJson((await readBody(response, 2 * 1024 * 1024)).toString('utf8'))
  }
  const page = (voices: VoicePage['voices'], more?: boolean, next?: string | null): VoicePage => {
    if (more && (!next || next === query.cursor)) throw new Error('服务未返回有效的下一页游标。')
    return { voices, ...(more && next && { next }) }
  }
  const bearer = { Authorization: `Bearer ${http.key}` }
  switch (c.provider) {
    case 'minimax': {
      const group = query.group ?? 'voice_cloning'
      const data = await miniRequest('get_voice', JSON.stringify({ voice_type: group, page_size: 100, cursor: query.cursor }), http)
      const result = checked(miniPage, data)
      return page((result[group === 'system' ? 'system_voice' : group] ?? []).map(v => ({ id: v.voice_id, name: v.voice_name || v.voice_id })), result.has_more, result.next_cursor)
    }
    case 'elevenlabs': {
      const url = new URL('/v2/voices?page_size=100', c.baseUrl)
      if (query.cursor) url.searchParams.set('next_page_token', query.cursor)
      const result = checked(z.object({ voices: z.array(z.object({ voice_id: id, name })), has_more: z.boolean(), next_page_token: cursor }), await get(url, { 'xi-api-key': http.key }))
      return page(result.voices.map(v => ({ id: v.voice_id, name: v.name || v.voice_id })), result.has_more, result.next_page_token)
    }
    case 'google': {
      const url = new URL(`${c.baseUrl}/voices?page_size=100`)
      if (query.cursor) url.searchParams.set('page_token', query.cursor)
      const result = checked(z.object({ voices: z.array(z.object({ id, display_name: name })), next_page_token: cursor }), await get(url, { 'x-goog-api-key': http.key }))
      return page(result.voices.map(v => ({ id: v.id, name: v.display_name || v.id })), !!result.next_page_token, result.next_page_token)
    }
    case 'siliconflow': {
      const data = await get(new URL(`${c.baseUrl}/audio/voice/list`), bearer)
      const result = checked(z.object({ results: z.array(z.object({ model: id, uri: id, customName: name })) }), data)
      return page(result.results.filter(v => v.model === c.model).map(v => ({ id: v.uri, name: v.customName || v.uri })))
    }
    case 'fish': {
      const number = checked(z.coerce.number().int().min(1).max(10000), query.cursor ?? 1)
      const data = await get(new URL(`${c.baseUrl}/model?self=true&page_size=50&page_number=${number}`), bearer)
      const result = checked(z.object({ items: z.array(z.object({ _id: id, title: name })), has_more: z.boolean().optional(), total: z.number() }), data)
      return page(result.items.map(v => ({ id: v._id, name: v.title || v._id })), result.has_more ?? number * 50 < result.total, String(number + 1))
    }
    case 'openrouter': {
      if (!/^[\w.-]+\/[\w.:-]+$/.test(c.model) || c.model.split('/').some(part => part === '.' || part === '..')) throw new Error('请填写有效的 OpenRouter 模型 ID。')
      const data = await get(new URL(`${c.baseUrl}/audio/speech/models/${c.model}`), bearer)
      const model = z.object({ id, output_modalities: z.array(z.object({ type: z.string(), supported_parameters: z.object({ voice: z.object({ values: z.array(id) }).optional() }).optional() })) })
      const result = checked(z.union([z.object({ data: model }).transform(v => v.data), model]), data)
      if (result.id !== c.model) throw new Error('音色目录与所选模型不一致。')
      const voices = result.output_modalities.find(m => m.type === 'speech')?.supported_parameters?.voice?.values ?? []
      return page(voices.map(id => ({ id, name: id })))
    }
    default: throw new Error('此服务不支持获取音色列表。')
  }
}
