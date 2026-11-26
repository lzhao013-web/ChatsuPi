import { afterEach, expect, it, vi } from 'vitest'
import { cloudImage } from './cloud'
import { prepareWorkflow } from './comfy'
import type { Drawing, ImagePreset } from '@chatsupi/core/illustration'

const request: Drawing = { prompt: '雨夜站台', negative: '', references: [] }
const sig = new AbortController().signal, id = crypto.randomUUID(), ref = Buffer.from([1,2,3])
const base = { id, name: '测试', model: 'image-test' }
afterEach(() => vi.unstubAllGlobals())
it('OpenAI 对无图与参考图分别调用生成和编辑接口', async () => {
  const mock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ data: [{ b64_json: ref.toString('base64') }] })); vi.stubGlobal('fetch', mock)
  for (const refs of [[], [ref]]) expect(await cloudImage({ ...base, service: 'openai' }, request, refs, 'example', sig)).toEqual(ref)
  expect(mock.mock.calls[0][0]).toMatch(/\/images\/generations$/); expect(mock.mock.calls[1][0]).toMatch(/\/images\/edits$/)
  expect((mock.mock.calls[1][1].body as FormData).getAll('image[]')).toHaveLength(1)
  await expect(cloudImage({ ...base, service: 'openai' }, { ...request, negative: '不要文字' }, [], 'example', sig)).rejects.toThrow('负面提示词')
  expect(mock).toHaveBeenCalledTimes(2)
})
it('Gemini 传入原图与提示词并从混合响应提取图片', async () => {
  const mock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ candidates: [{ content: { parts: [{ text: '说明' }, { inlineData: { data: 'AQID' } }] } }] })); vi.stubGlobal('fetch', mock)
  expect(await cloudImage({ ...base, service: 'google' }, request, [ref], 'example', sig)).toEqual(ref)
  expect(JSON.parse(String(mock.mock.calls[0][1].body)).contents[0].parts).toEqual([{ inlineData: { mimeType: 'image/png', data: 'AQID' } }, { text: request.prompt }])
})
it('千问只用套餐入口且下载签名结果时不携带 Key', async () => {
  const url = 'https://dashscope-result-sh.oss-cn-shanghai.aliyuncs.com/result.png?signature=stub'
  const mock = vi.fn<(url: URL | string, init: RequestInit) => Promise<Response>>(async address => String(address) === url ? new Response(new Uint8Array(ref)) : Response.json({ output: { choices: [{ message: { content: [{ image: url }] } }] } })); vi.stubGlobal('fetch', mock)
  expect(await cloudImage({ ...base, service: 'qwen' }, request, [ref], 'example', sig)).toEqual(ref)
  expect(mock.mock.calls[0][0]).toBe('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'); expect(mock.mock.calls[1][1].headers).toBeUndefined(); expect(mock.mock.calls[1][1].redirect).toBe('error')
})
it('工作流只替换输入值，不解释提示词为节点；不静默丢弃参考图或负面词', () => {
  const p: Extract<ImagePreset, { service: 'comfy' }> = { id, name: '本机', port: 8188, service: 'comfy', outputNode: '9', workflow: JSON.stringify({ '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } }, '9': { class_type: 'SaveImage', inputs: {} } }) }
  expect(prepareWorkflow(p, { ...request, prompt: '%seed%' }).wf['6'].inputs.text).toBe('%seed%')
  expect(() => prepareWorkflow(p, { ...request, references: [id] })).toThrow('参考图数量'); expect(() => prepareWorkflow(p, { ...request, negative: '雾' })).toThrow('%negative%')
})
