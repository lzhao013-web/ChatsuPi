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
it('Seedream 保留参考图顺序，在同一个生成请求发送参考图和指定画幅', async () => {
  const mock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ data:[{ b64_json:'AQID' }] })); vi.stubGlobal('fetch',mock)
  await cloudImage({ ...base, service:'seedream', model:'doubao-seedream-5-5-261028' }, { ...request, ratio:'3:2' }, [ref, Buffer.from([4])], 'key', sig)
  expect(mock.mock.calls[0][0]).toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations'); expect(JSON.parse(String(mock.mock.calls[0][1].body))).toMatchObject({ size:'2496x1664', image:['data:image/png;base64,AQID','data:image/png;base64,BA=='], response_format:'b64_json' })
})
it('硅基流动按编辑模型校验张数和画幅，下载不携带凭据', async () => {
  const p = { ...base, service:'siliconflow' as const, model:'Qwen/Qwen-Image-Edit-2509' }
  const url = 'https://sf-maas-uat-prod.oss-cn-shanghai.aliyuncs.com/example.png'
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async address => String(address) === url ? new Response(new Uint8Array(ref)) : Response.json({ images:[{url}] })); vi.stubGlobal('fetch',fetch)
  await expect(cloudImage(p,request,[],'test',sig)).rejects.toThrow('参考图数量'); await expect(cloudImage(p,{ ...request, ratio:'1:1' },[ref],'test',sig)).rejects.toThrow('画幅'); expect(fetch).not.toHaveBeenCalled()
  expect(await cloudImage(p,{ ...request, negative:'模糊' },[ref,ref],'test',sig)).toEqual(ref)
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ model:p.model,prompt:request.prompt, negative_prompt:'模糊',image:'data:image/png;base64,AQID',image2:'data:image/png;base64,AQID' }); expect(fetch.mock.calls[1][1].headers).toBeUndefined()
})
it('兼容图像只向所配地址发请求，未启用编辑时不发送参考图', async () => {
  const p = { ...base, service:'compatible' as const, baseUrl:'http://127.0.0.1:8090/team/v1/',edits:false }
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ data:[{b64_json:'AQID'}] })); vi.stubGlobal('fetch',fetch)
  await expect(cloudImage(p,request,[ref],'',sig)).rejects.toThrow('参考图数量'); expect(fetch).not.toHaveBeenCalled()
  expect(await cloudImage(p,request,[],'',sig)).toEqual(ref); expect(fetch.mock.calls[0][0]).toBe('http://127.0.0.1:8090/team/v1/images/generations'); expect(new Headers(fetch.mock.calls[0][1].headers).has('Authorization')).toBe(false)
})
it('工作流只替换输入值，不解释提示词为节点；不静默丢弃参考图或负面词', () => {
  const p: Extract<ImagePreset, { service: 'comfy' }> = { id, name: '本机', port: 8188, service: 'comfy', outputNode: '9', workflow: JSON.stringify({ '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } }, '9': { class_type: 'SaveImage', inputs: {} } }) }
  expect(prepareWorkflow(p, { ...request, prompt: '%seed%' }).wf['6'].inputs.text).toBe('%seed%')
  expect(() => prepareWorkflow(p, { ...request, references: [id] })).toThrow('参考图数量'); expect(() => prepareWorkflow(p, { ...request, negative: '雾' })).toThrow('%negative%')
})
