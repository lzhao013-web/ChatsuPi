import { afterEach, expect, it, vi } from 'vitest'
import { GoogleAuth } from 'google-auth-library'
import { inputMessages } from '../../test-fixtures/pi'
import { connectionProvider, globalConnectionSchema } from '../contracts/configuration'
import type { ModelSettings } from '../contracts/model'
import { listConnectionModels } from './connection-models'
import { executeOnce, type ExecuteInput } from './execute'
import { requestFields } from './messages'
import { resolveChatModel } from './models'

const provider = { kind: 'google-vertex', modelId: 'gemini-2.5-flash', vertex: { mode: 'express' } } as const
const settings: ModelSettings = { provider, maxTokens: 4096, temperature: null }
const connection = { kind: 'google-vertex', name: 'Vertex', id: '30000000-0000-4000-8000-000000000001', vertex: provider.vertex } as const
const sse = () => new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Vertex 回复' }] }, finishReason: 'STOP' }] })}\n\n`, {
  headers: { 'content-type': 'text/event-stream' },
})

async function run(modelSettings: ModelSettings, options: ExecuteInput['options']) {
  const resolved = resolveChatModel(modelSettings)
  return executeOnce({ ...resolved, messages: inputMessages(), signal: new AbortController().signal, onText: () => {},
    options: { maxTokens: modelSettings.maxTokens ?? undefined, reasoning: resolved.reasoning, ...options },
  })
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('Express 使用官方发布者模型路径和 API Key 头，不使用环境中的项目或自定义地址', async () => {
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'ambient-project')
  vi.stubEnv('GOOGLE_CLOUD_LOCATION', 'us-central1')
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', 'https://example.invalid')
  const fetcher = vi.fn<typeof fetch>(async () => sse())
  vi.stubGlobal('fetch', fetcher)
  let snapshot = ''
  const result = await run(settings, { apiKey: 'synthetic-vertex-key', onPayload: (payload) => { snapshot = requestFields(payload) } })
  expect(result).toEqual({ status: 'succeeded', text: 'Vertex 回复', stopReason: 'stop' })
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]
  expect(String(url)).toBe('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
  expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('synthetic-vertex-key')
  expect(init?.redirect).toBe('error')
  expect(JSON.parse(snapshot)).toEqual(JSON.parse(init!.body as string))
  expect(JSON.parse(snapshot)).toMatchObject({ generationConfig: { maxOutputTokens: 4096 }, safetySettings: [
    { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
    { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
  ] })
  expect(snapshot).not.toMatch(/thinkingConfig|synthetic-vertex-key/)
})

it.each([
  ['global', 'aiplatform.googleapis.com'], ['us-central1', 'us-central1-aiplatform.googleapis.com'],
  ['us', 'aiplatform.us.rep.googleapis.com'], ['eu', 'aiplatform.eu.rep.googleapis.com'],
] as const)('标准 Vertex AI %s 使用指定项目和 ADC，不使用环境 API Key', async (location, host) => {
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', 'https://example.invalid')
  vi.stubEnv('GOOGLE_API_KEY', 'not-an-adc-key')
  const adc = vi.spyOn(GoogleAuth.prototype, 'getRequestHeaders').mockResolvedValue(new Headers({ Authorization: 'Bearer synthetic-access-token' }))
  const fetcher = vi.fn<typeof fetch>(async () => sse())
  vi.stubGlobal('fetch', fetcher)
  const result = await run({ ...settings, provider: { ...provider, vertex: { mode: 'adc', project: 'chatsupi-test', location } }, thinkingLevel: 'low' }, {})
  expect(result).toMatchObject({ status: 'succeeded', text: 'Vertex 回复' })
  expect(adc).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]
  expect(String(url)).toBe(`https://${host}/v1/projects/chatsupi-test/locations/${location}/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse`)
  const headers = new Headers(init?.headers)
  expect(headers.get('authorization')).toBe('Bearer synthetic-access-token')
  expect(headers.get('x-goog-api-key')).toBeNull()
  const payload = JSON.parse(init!.body as string)
  expect(payload.generationConfig.thinkingConfig).toEqual({ includeThoughts: true, thinkingBudget: 2048 })
  expect(payload.safetySettings).toHaveLength(4)
  expect(payload.safetySettings.every((setting: { threshold: string }) => setting.threshold === 'OFF')).toBe(true)
})

it('Express 拒绝被 SDK 解释为 ADC 的占位 Key，不读取本机凭据', async () => {
  const adc = vi.spyOn(GoogleAuth.prototype, 'getRequestHeaders').mockResolvedValue(new Headers())
  const fetcher = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetcher)
  const result = await run(settings, { apiKey: 'gcp-vertex-credentials' })
  expect(result.status).toBe('failed')
  expect(adc).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
})

it('Vertex 模型内置目录不读凭据或联网，连接拒绝自定义地址和无效区域', async () => {
  const fetcher = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetcher)
  expect(await listConnectionModels(connection, {})).toEqual(expect.arrayContaining([{ id: provider.modelId, name: expect.any(String) }]))
  expect(fetcher).not.toHaveBeenCalled()
  expect(globalConnectionSchema.safeParse({ ...connection, baseUrl: 'https://elsewhere.example' }).success).toBe(false)
  expect(globalConnectionSchema.safeParse({ ...connection, vertex: { mode: 'adc', project: 'valid-id', location: 'us-central1/other' } }).success).toBe(false)
  expect(connectionProvider(globalConnectionSchema.parse(connection), provider.modelId)).toEqual(provider)
})
