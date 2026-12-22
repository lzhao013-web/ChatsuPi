import { afterEach, expect, it, vi } from 'vitest'
import { cloudImage, type DownloadImage } from './cloud'
import { inspectComfy } from './comfy-info'
import { prepareWorkflow } from './comfy'
import { imagePresetSchema, resolveParams, suggestComfyBindings, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'

const id = crypto.randomUUID(), signal = new AbortController().signal
const base = { id, name: '画室' }, request: Drawing = { prompt: '车站', references: [], negative: '' }
const image = Buffer.from([1,2,3])
afterEach(() => vi.unstubAllGlobals())

it('导入标准 API 图，沿连线建议正负词，保留原尺寸、连线及未绑定值', () => {
  const workflow = JSON.stringify({
    1: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'b' } },
    3: { class_type: 'KSampler', inputs: { positive: ['2', 0], negative: ['1', 0], steps: 12, seed: 123 } },
    4: { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 1024, batch_size: 1 } },
    8: { class_type: 'SaveImage', inputs: { images: ['3',0] } },
  })
  const preset: Extract<ImagePreset, {service: 'comfy'}> = { ...base, service: 'comfy', port: 8188, workflow, ...suggestComfyBindings(workflow),
    controls: [{ nodeId: '3', field: 'steps', key: 'steps', label: '步数', kind: 'integer', min: 1, max: 40 }], params: { steps: 14 } }
  expect(preset.outputNode).toBe('8')
  const { wf } = prepareWorkflow(preset, { ...request, negative: '雾', params: { seed: 0, steps: 20 } })
  expect(wf['1'].inputs.text).toBe('雾'); expect(wf['2'].inputs.text).toBe('车站')
  expect(wf['3'].inputs).toEqual({ positive: ['2',0], negative: ['1',0], steps: 20, seed: 0 })
  expect(wf['4']).toEqual(JSON.parse(workflow)['4'])
  const next = prepareWorkflow(preset, { ...request, size: { width: 1024, height: 512 } })
  expect(next.wf['4'].inputs).toMatchObject({ width: 1024, height: 512 }); expect(next.wf['3'].inputs.steps).toBe(14)
  expect(() => prepareWorkflow(preset, { ...request, params: { steps: 45 } })).toThrow('步数')
  expect(() => prepareWorkflow({ ...preset, bindings: [{ nodeId: '3', field: 'positive', role: 'prompt' }] }, request)).toThrow('连线')
})

it('节点控件限制随预设保存，手动调整、角色调用和方案复用都须符合范围', () => {
  const p = { ...base, service: 'comfy', port: 8188, outputNode: '9',
    workflow: JSON.stringify({ 9: { class_type: 'SaveImage', inputs: { text: '%prompt%', strength: 1, api_key: '' } } }),
    controls: [{ label: '强度', key: 'strength', kind: 'slider', field: 'strength', nodeId: '9', min: 0, max: 2, step: 0.1, manual: false }],
    params: { strength: 0.3 }, toolParams: ['strength'],
  } satisfies ImagePreset
  expect(imagePresetSchema.safeParse(p).success).toBe(true)
  expect(() => resolveParams(p, { strength: 0.5 }, 'manual')).toThrow('未开放')
  expect(resolveParams(p, { strength: 0.5 }, 'tool')).toEqual({ strength: 0.5 })
  expect(() => resolveParams(p, { strength: 0.55 }, 'tool')).toThrow('强度')
  expect(imagePresetSchema.safeParse({ ...p, variants: [{ name: '无效方案', params: { strength: 3 } }] }).success).toBe(false)
  expect(imagePresetSchema.safeParse({ ...p, controls: [{ ...p.controls[0], field: 'api_key', kind: 'text' }], params: {}, toolParams: [] }).success).toBe(false)
})

it('兼容接口只允许补充参数，不能改写模型、输入、凭据和出图数量', async () => {
  const preset = { ...base, service: 'compatible', baseUrl: 'https://example.test/v1', model: 'art', edits: true } as const
  for (const key of ['api_key', 'authorization', 'model', 'prompt', 'image', 'n', 'batch_size', 'messages', 'webhook_url', 'constructor', 'n_samples', 'candidateCount', 'responseModalities']) {
    expect(imagePresetSchema.safeParse({ ...preset, extra: JSON.stringify({ [key]: 'x' }) }).success).toBe(false)
  }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: 'AQID' }] }))
  vi.stubGlobal('fetch', fetch)
  await cloudImage({ ...preset, extra: '{"guidance_scale":4.5,"enhance":false}' }, request, [], '', signal)
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ guidance_scale: 4.5, enhance: false, n: 1 })
})

it('按模型限制参数，OpenAI 编辑和生成均使用选定画质，不支持的请求不出网', async () => {
  const preset = { ...base, service: 'openai', model: 'gpt-image-1.5', params: { quality: 'low' } } as const
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: [{ b64_json: 'AQID' }] }))
  vi.stubGlobal('fetch', fetch)
  await cloudImage(preset, request, [], 'key', signal)
  await cloudImage(preset, { ...request, params: { quality: 'high' } }, [image], 'key', signal)
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).quality).toEqual('low')
  expect((fetch.mock.calls[1][1]?.body as FormData).get('quality')).toEqual('high')
  await expect(cloudImage(preset, { ...request, params: { steps: 25 } }, [], 'key', signal)).rejects.toThrow('steps')
  expect(fetch).toHaveBeenCalledTimes(2)
})

function respond(...responses: Response[]) {
  const mock = vi.fn<typeof globalThis.fetch>()
  for (const res of responses) mock.mockResolvedValueOnce(res)
  vi.stubGlobal('fetch', mock)
  return () => mock.mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined }))
}

it('兼容协议分别组装消息和 Gemini 请求，参考图、参数和鉴权只走指定位置', async () => {
  const preset = { ...base, service: 'compatible', model: 'art', baseUrl: 'https://images.example/team/v1beta', edits: true, extra: '{"temperature":0.7}' } as const
  const url = 'data:image/png;base64,AQID'
  const calls = respond(Response.json({ choices: [{ message: { content: null, images: [{ image_url: { url } }] } }] }),
    Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: 'AQID' } }] } }] }),
    Response.json({ choices: [{ message: { content: '![结果](https://other.example/test.png)' } }] }))
  await expect(cloudImage({ ...preset, protocol: 'chat', params: { modalities: 'image,text' } }, request, [image], 'chat', signal)).resolves.toEqual(image)
  await expect(cloudImage({ ...preset, protocol: 'gemini', params: { imageSize: '2K' } }, { ...request, ratio: '16:9' }, [image], 'gemini', signal)).resolves.toEqual(image)
  await expect(cloudImage({ ...preset, protocol: 'chat' }, request, [], 'chat', signal)).rejects.toThrow('地址')
  const [chat, gemini] = calls()
  expect(calls()).toHaveLength(3)
  expect(chat.url).toBe(`${preset.baseUrl}/chat/completions`)
  expect(chat.headers.get('authorization')).toBe('Bearer chat')
  expect(chat.body).toMatchObject({ stream: false, temperature: 0.7, modalities: ['image','text'], messages: [{ role: 'user', content: [{ image_url: { url } }, { text: '车站' }] }] })
  expect(gemini.url).toBe(`${preset.baseUrl}/models/art:generateContent`)
  expect(gemini.headers.get('x-goog-api-key')).toBe('gemini'); expect(gemini.headers.has('authorization')).toBe(false)
  expect(gemini.body.generationConfig).toMatchObject({ temperature: 0.7, imageConfig: { aspectRatio: '16:9', imageSize: '2K' } })
})

it('本机 WebUI 有图时单次覆盖模型，文生图不能静默忽略重绘幅度', async () => {
  const p = { ...base, service: 'webui', port: 7861, model: 'test.safetensors', params: { steps: 18, seed: 0, cfg_scale: 4.5 } } as const
  const calls = respond(Response.json({ images: ['AQID'] }), Response.json({ images: ['AQID'] }))
  const redraw = { ...request, params: { denoising_strength: 0.45 } }
  await expect(cloudImage(p, redraw, [], '', signal)).rejects.toThrow('重绘幅度')
  await cloudImage(p, request, [], '', signal)
  await expect(cloudImage(p, redraw, [image], '', signal)).resolves.toEqual(image)
  expect(calls().map(c => c.url)).toEqual(['http://127.0.0.1:7861/sdapi/v1/txt2img', 'http://127.0.0.1:7861/sdapi/v1/img2img'])
  expect(calls()[1].body).toMatchObject({ ...p.params, init_images: ['data:image/png;base64,AQID'], override_settings_restore_afterwards: true, override_settings: { sd_model_checkpoint: p.model }, denoising_strength: 0.45 })
})

it('百炼按量付费只使用所填业务空间，下载不发送生成凭据', async () => {
  const p = { ...base, service: 'dashscope', workspace: 'ws-test', model: 'qwen-image-2.0', params: { seed: 2, prompt_extend: false, watermark: true } } as const
  const calls = respond(Response.json({ output: { choices: [{ message: { content: [{ image: 'https://result.oss-cn-beijing.aliyuncs.com/test.png' }] } }] } }), new Response(new Uint8Array(image)))
  await expect(cloudImage(p, { ...request, negative: '阴天' }, [image], 'pay', signal)).resolves.toEqual(image)
  expect(calls()[0].url).toBe('https://ws-test.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
  expect(calls()[0].body.parameters).toEqual({ ...p.params, negative_prompt: '阴天', n: 1 })
  expect(calls()[1].headers.has('authorization')).toBe(false)
  expect(imagePresetSchema.safeParse({ ...p, workspace: 'test.invalid/' }).success).toBe(false)
})

it('NovelAI 请求单张 PNG，OpenRouter 使用图片参考，fal 只发送 Key 鉴权', async () => {
  const calls = respond(Response.json({ images: [{ image: 'AQID' }] }), Response.json({ data: [{ b64_json: 'AQID' }] }), Response.json({ images: [{ url: 'data:image/jpeg;base64,AQID' }] }))
  await expect(cloudImage({ ...base, service: 'novelai', model: 'nai-diffusion-4-5-full', params: { scale: 4, steps: 32 } }, { ...request, negative: '乌云' }, [], 'nai', signal)).resolves.toEqual(image)
  await expect(cloudImage({ ...base, service: 'openrouter', model: 'google/gemini-3-pro-image-preview', params: { resolution: '2K' } }, request, [image], 'router', signal)).resolves.toEqual(image)
  await expect(cloudImage({ ...base, service: 'fal', model: 'fal-ai/flux/dev', params: { guidance_scale: 4.5 } }, request, [], 'fal', signal)).resolves.toEqual(image)
  const [nai, router, fal] = calls()
  expect(nai.headers.get('accept')).toBe('application/json')
  expect(nai.body.parameters).toMatchObject({ n_samples: 1, image_format: 'png', scale: 4, steps: 32, v4_negative_prompt: { caption: { base_caption: '乌云' } } })
  expect(router.url).toBe('https://openrouter.ai/api/v1/images')
  expect(router.body).toMatchObject({ resolution: '2K', n: 1, input_references: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] })
  expect(fal.headers.get('authorization')).toBe('Key fal'); expect(fal.body).toMatchObject({ guidance_scale: 4.5, sync_mode: true, num_images: 1 })
})

it.each(['replicate', 'bfl'] as const)('%s 轮询中断后只取原任务，下载不携带密钥', async service => {
  const bfl = service === 'bfl', poll = bfl ? 'https://api.us1.bfl.ai/v1/get_result?id=a' : 'https://api.replicate.com/v1/predictions/a'
  const url = bfl ? 'https://delivery.us1.bfl.ai/img.png' : 'https://replicate.delivery/a.png'
  const preset: ImagePreset = bfl ? { ...base, service: 'bfl', model: 'flux-2-flex', params: { steps: 24, guidance: 3.5 } } as const
    : { ...base, service: 'replicate', model: 'black-forest-labs/flux-dev', params: { num_inference_steps: 22 } } as const
  const calls = respond(Response.json(bfl ? { polling_url: poll } : { id: 'a' }), new Response('', { status: 503 }),
    Response.json(bfl ? { status: 'Pending' } : { status: 'processing' }),
    Response.json(bfl ? { status: 'Ready', result: { sample: url } } : { status: 'succeeded', output: [url] }), new Response(new Uint8Array(image)))
  let collect: DownloadImage | undefined
  await expect(cloudImage(preset, request, bfl ? [image] : [], 'test', signal, undefined, (retry, polling) => { if (polling) collect = retry })).rejects.toThrow('503')
  await expect(collect!(new AbortController().signal)).resolves.toEqual(image)
  const [start, first, second, third, download] = calls()
  expect([first.url, second.url, third.url, download.url]).toEqual([poll, poll, poll, url])
  expect(calls().map(c => c.method)).toEqual(['POST','GET','GET','GET','GET'])
  expect(start.body).toMatchObject(bfl ? { ...preset.params, input_image: 'AQID' } : { input: { ...preset.params, num_outputs: 1 } })
  expect(second.headers.get(bfl ? 'x-key' : 'authorization')).toBe(bfl ? 'test' : 'Bearer test')
  expect([...download.headers]).toHaveLength(0)
})

it('FLUX 拒绝向外部轮询地址发送密钥', async () => {
  const calls = respond(Response.json({ polling_url: 'https://api.bfl.ai.other.test/v1/get_result?id=x' }))
  await expect(cloudImage({ ...base, service: 'bfl', model: 'flux-2-pro' }, request, [], 'key', signal)).rejects.toThrow('地址')
  expect(calls()).toHaveLength(1)
})

it('ComfyUI 本机检查报告缺失的节点、选项和必填输入，不运行工作流', async () => {
  const calls = respond(Response.json({ CheckpointLoaderSimple: { input: { required: { ckpt_name: ['COMBO', { options: ['a'] }], other: ['INT'] } } } }))
  const result = await inspectComfy(8188, JSON.stringify({ 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'b' } }, 2: { class_type: 'MyNode', inputs: {} } }), signal)
  expect(result.issues.join(' ')).toMatch(/other.*MyNode.*ckpt_name.*b/)
  expect(calls().map(c => [c.method, c.url])).toEqual([['GET', 'http://127.0.0.1:8188/object_info']])
})
