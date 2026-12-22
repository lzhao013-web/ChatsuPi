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
  await expect(cloudImage({ ...base, service: 'openai' }, { ...request, size: { width: 2048, height: 2048 } }, [], 'example', sig)).rejects.toThrow('不接受自定义宽高')
  expect(mock).toHaveBeenCalledTimes(2)
})
it.each([false, true])('绘图请求保留 HTTP 状态和错误原因，不返回密钥、签名参数或其他响应字段（编辑：%s）', async edit => {
  const key = 'synthetic-drawing-secret'
  vi.stubGlobal('fetch', async () => Response.json({
    error: { code: 'invalid_size', message: `不支持这个尺寸 ${key} https://example.test/a?signature=private-signature`, debug: 'private-debug' },
    request: 'private-request',
  }, { status: 400 }))
  const result = cloudImage({ ...base, service: 'openai' }, request, edit ? [ref] : [], key, sig)
  await expect(result).rejects.toThrow(/HTTP 400.*invalid_size.*不支持这个尺寸/)
  await expect(result).rejects.not.toThrow(/synthetic-drawing-secret|private-/)
})
it.each([
  new Response('<html>private-page</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
  Response.json({ input: 'private-prompt' }, { status: 502 }),
  Response.json({ message: 'private-content'.repeat(10000) }, { status: 502 }),
  new Response('{"error":"private-broken', { status: 502 }),
])('不是可用的错误说明时保留 HTTP 提示，不转发响应正文（%#）', async response => {
  vi.stubGlobal('fetch', async () => response)
  await expect(cloudImage({ ...base, service: 'google' }, request, [], 'example', sig))
    .rejects.toThrow(/^绘图服务返回 HTTP 502，请检查模型、凭据与服务状态。$/)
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
it('成图下载失败后只重取已校验的地址，不再生成或携带 Key', async () => {
  const address = 'https://example.com/image?signature=temporary'
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ url: address }] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(new Uint8Array(ref)))
  vi.stubGlobal('fetch', fetch)
  let download: import('./cloud').DownloadImage | undefined
  await expect(cloudImage({ ...base, service: 'compatible', baseUrl: 'https://example.com/v1', edits: false }, request, [], 'test', sig, undefined,
    retry => { download = retry })).rejects.toThrow('HTTP 503')
  await expect(download!(sig)).resolves.toEqual(ref)
  expect(fetch.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET', new Headers(init?.headers).get('authorization')])).toEqual([
    ['https://example.com/v1/images/generations', 'POST', 'Bearer test'], [address, 'GET', null], [address, 'GET', null],
  ])
})

it('可变尺寸工作流未指定时传入零值，指定像素时覆盖默认画幅，参考图仍按顺序连接', () => {
  const workflow = (width: string, height: string) => JSON.stringify({
    1: { class_type: 'LoadImage', inputs: { image: '%ref1%' } },
    2: { class_type: 'CodecOPSDImageConditioning', inputs: { prompt: '%prompt%', width, height, 'images.image_1': ['1', 0], 'images.image_2': '%image2?%' } },
    9: { class_type: 'SaveImage', inputs: {} },
  })
  const p: Extract<ImagePreset, { service: 'comfy' }> = { id, name: '本机', port: 8189, service: 'comfy', outputNode: '9', workflow: workflow('%width?%', '%height?%') }
  const input = { ...request, references: [id] }
  const { wf, slots } = prepareWorkflow(p, input)
  expect(wf['2'].inputs).toEqual({ prompt: request.prompt, width: 0, height: 0, 'images.image_1': ['1', 0] })
  expect(slots[0].index).toBe(0)
  const size = { width: 2048, height: 1536 }
  const custom = prepareWorkflow({ ...p, ratio: '3:2' }, { ...input, references: [id, crypto.randomUUID()], size })
  expect(custom.wf['2'].inputs).toMatchObject({ ...size, 'images.image_2': ['chatsupi_ref_2', 0] })
  expect(prepareWorkflow({ ...p, ratio: '3:2' }, input).wf['2'].inputs).toMatchObject({ width: 2496, height: 1664 })
  expect(() => prepareWorkflow(p, { ...input, ratio: '3:2', size })).toThrow('不能同时')
  for (const height of ['%height%', '0']) expect(() => prepareWorkflow({ ...p, workflow: workflow('%width?%', height) }, input)).toThrow('成对使用')
  const legacy = { ...p, workflow: workflow('%width%', '%height%') }
  expect(() => prepareWorkflow(legacy, input)).toThrow('指定画幅')
  expect(() => prepareWorkflow(legacy, { ...input, size })).toThrow('不接受自定义宽高')
})
it('工作流只替换输入值，不解释提示词为节点；不静默丢弃参考图或负面词', () => {
  const p: Extract<ImagePreset, { service: 'comfy' }> = { id, name: '本机', port: 8188, service: 'comfy', outputNode: '9', workflow: JSON.stringify({ '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } }, '9': { class_type: 'SaveImage', inputs: {} } }) }
  expect(prepareWorkflow(p, { ...request, prompt: '%seed%' }).wf['6'].inputs.text).toBe('%seed%')
  expect(() => prepareWorkflow(p, { ...request, references: [id] })).toThrow('参考图数量'); expect(() => prepareWorkflow(p, { ...request, negative: '雾' })).toThrow('%negative%')
})
