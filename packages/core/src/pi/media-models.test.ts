import { describe, expect, it, vi } from 'vitest'
import { mediaModelTarget, type MediaModelTarget } from '../contracts/media-models'
import { listMediaModels } from './media-models'

function catalog(...pages: unknown[]) {
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const page of pages) fetch.mockResolvedValueOnce(Response.json(page))
  return { fetch }
}
const page = (...ids: string[]) => ({ data: ids.map(id => ({ id })) })

describe('媒体模型目录', () => {
  it('OpenRouter 的语音目录只采用可输出 PCM 的朗读模型及明确声明的设置', async () => {
    const id = 'org/tts', options = catalog({ data: [
      { id, output_modalities: [{ type: 'speech', supported_parameters: { response_format: { type: 'enum', values: ['pcm'] }, speed: { type: 'range', min: 0.7, max: 1.1 }, instructions: { type: 'string' }, api_key: 'secret' } }] },
      { id: 'org/video', output_modalities: [{ type: 'video' }] },
    ] })
    expect(await listMediaModels({ kind: 'speech', provider: 'openrouter' }, 'key', options)).toEqual([{ id, name: id, speechCatalog: { model: id, instructions: true, speed: [0.7,1.1] } }])
    expect(options.fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/audio/speech/models')
  })
  it('OpenRouter 使用绘图专用目录，Gemini 兼容接口只向指定根地址发送 Google 凭据', async () => {
    const options = catalog(page('google/gemini-2.5-flash-image'), { models: [{ name: 'models/test', supportedGenerationMethods: ['generateContent'] }] })
    await listMediaModels({ kind: 'drawing', provider: 'openrouter' }, 'router', options)
    expect(await listMediaModels({ kind: 'drawing', provider: 'compatible', gemini: true, baseUrl: 'https://example.org/team/v1beta' }, 'google', options)).toEqual([{ id: 'test', name: 'test' }])
    expect(options.fetch.mock.calls[0]).toMatchObject(['https://openrouter.ai/api/v1/images/models', { headers: { Authorization: 'Bearer router' } }])
    expect(options.fetch.mock.calls[1]).toMatchObject(['https://example.org/team/v1beta/models', { headers: { 'x-goog-api-key': 'google' } }])
    expect(new Headers(options.fetch.mock.calls[1][1]?.headers).has('authorization')).toBe(false)
  })
  it('仅采纳绘图目录明确列出的比例、分辨率和图片数量，不把响应作为任意参数模板', async () => {
    const options = catalog({ data: [{ id: 'demo/art', name: 'Art', supported_parameters: { aspect_ratio: { type: 'enum', values: ['1:1','4:3','auto'] }, resolution: { type: 'enum', values: ['2K','4K'] }, api_key: 'secret' }, input_modalities: [{ type: 'image', supported_inputs: { references: { max: 2 } } }] }] })
    expect(await listMediaModels({ kind: 'drawing', provider: 'openrouter' }, 'key', options)).toEqual([{ id: 'demo/art', name: 'Art', catalog: { model: 'demo/art', ratios: ['1:1','4:3'], resolutions: ['2K','4K'], maxRefs: 2 } }])
  })
  it('绘图目录声明必须编辑时保留最少张数，应用最多接收八张', async () => {
    const options = catalog({ data: [{ id: 'artist/edit', supported_parameters: { input_references: { type: 'range', min: 1, max: 10 } } }] })
    const [entry] = await listMediaModels({ kind: 'drawing', provider: 'openrouter' }, 'key', options)
    expect(entry.catalog).toMatchObject({ minRefs: 1, maxRefs: 8 })
  })
  it('千问只读取公开套餐图像表，保留套餐限制，不携带生成凭据', async () => {
    const text = ['## 支持的模型 <span id="tp-img-models" />', '| 模型 | 说明 |', '| --- | --- |', '| `qwen-image-2.0` | 千问（团队版专属） |', '## 请求参数', '| `model` | ID |'].join('\n')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(text)).mockResolvedValueOnce(new Response(text.replace('支持的模型', '请求示例')))
    const target = { kind: 'drawing', provider: 'qwen' } as const
    expect(await listMediaModels(target, 'never-forward', { fetch })).toEqual([{ id: 'qwen-image-2.0', name: '千问（团队版专属）' }])
    expect(fetch.mock.calls[0]).toMatchObject(['https://help.aliyun.com/zh/model-studio/token-plan-image-generation.md', { redirect: 'error', headers: { Accept: 'text/markdown' } }]); expect(new Headers(fetch.mock.calls[0][1]?.headers).has('authorization')).toBe(false)
    await expect(listMediaModels(target, '', { fetch })).rejects.toThrow('未能识别')
  })
  it('ComfyUI 查询指定端口的节点定义，兼容两种 COMBO，不串用同节点的其他输入', async () => {
    const file = '人物\\第二套 模型.safetensors', nodeClass = 'DualCLIPLoader'
    const options = catalog({ [nodeClass]: { input: { required: { clip_name1: [['one.safetensors']], clip_name2: ['COMBO', { options: [file, file] }] } } } })
    const target = { kind: 'drawing', provider: 'comfy', port: 8200, nodeClass, field: 'clip_name2' } as const
    expect(await listMediaModels(target, 'never-forward', options)).toEqual([{ id: file, name: file }])
    expect(options.fetch.mock.calls[0][0]).toBe('http://127.0.0.1:8200/object_info/DualCLIPLoader'); expect(new Headers(options.fetch.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
    expect(await listMediaModels({ ...target, field: 'clip_name1' }, '', catalog({ [nodeClass]: { input: { required: { clip_name1: [['one.safetensors']] } } } }))).toEqual([{ id: 'one.safetensors', name: 'one.safetensors' }])
    await expect(listMediaModels(target, '', catalog({}))).rejects.toThrow('未提供'); expect(mediaModelTarget.safeParse({ ...target, nodeClass: '../prompt' }).success).toBe(false)
  })
  it('方舟按输出而非输入模态过滤，未知图像模型可见但不能套用参考图上限', async () => {
    const known = 'doubao-seedream-5-5-261028'
    const options = catalog({ data: [
      { id: 'vision-chat', modalities: { input_modalities: ['image'], output_modalities: ['text'] } },
      { id: known, name: 'Seedream', modalities: { output_modalities: ['image'] } }, { id: 'new-image', modalities: { output_modalities: ['image'] } },
    ] })
    expect(await listMediaModels({ kind: 'drawing', provider: 'seedream' }, 'example', options)).toEqual([
      { id: known, name: 'Seedream' }, { id: 'new-image', name: 'new-image', unavailable: expect.any(String) },
    ])
    expect(options.fetch.mock.calls[0]).toMatchObject(['https://ark.cn-beijing.volces.com/api/v3/models', { headers: { Authorization: 'Bearer example' }, redirect: 'error' }])
  })
  it('已知方舟系列的同协议新快照可以直接选用，未知系列不能套用尺寸', async () => {
    const snapshot = 'doubao-seedream-5-0-flash-261211'
    const rows = await listMediaModels({ kind: 'drawing', provider: 'seedream' }, 'example', catalog(page(snapshot, 'doubao-seedream-unknown')))
    expect(rows.find(m => m.id === snapshot)?.unavailable).toBeUndefined()
    expect(rows.find(m => m.id === 'doubao-seedream-unknown')?.unavailable).toBeTruthy()
  })
  it('硅基流动只请求图像目录，并区分账号可见与已适配', async () => {
    const options = catalog(page('new-image', 'Qwen/Qwen-Image', 'Qwen/Qwen-Image'))
    const rows = await listMediaModels({ kind: 'drawing', provider: 'siliconflow' }, 'example', options)
    expect(rows).toHaveLength(2); expect(rows.find(m => m.id === 'new-image')?.unavailable).toBeTruthy()
    expect(rows.find(m => m.id === 'Qwen/Qwen-Image')?.unavailable).toBeUndefined()
    expect(options.fetch.mock.calls[0][0]).toBe('https://api.siliconflow.cn/v1/models?type=image')
  })
  it('ElevenLabs 按实际 TTS 标记接受新 ID，专用凭据不作为 Bearer 发送', async () => {
    const options = catalog([{ model_id: 'new-tts', name: '中文', can_do_text_to_speech: true }, { model_id: 'stt', can_do_text_to_speech: false }, { model_id: 'unknown' }])
    expect(await listMediaModels({ kind: 'speech', provider: 'elevenlabs' }, 'example', options)).toEqual([{ id: 'new-tts', name: '中文' }])
    expect(options.fetch.mock.calls[0][0]).toBe('https://api.elevenlabs.io/v1/models')
    expect(options.fetch.mock.calls[0][1]?.headers).toEqual({ Accept: 'application/json', 'xi-api-key': 'example' })
  })
  it('OpenAI 公用目录按当前接口筛选，MiniMax 未列语音时保持空列表', async () => {
    const data = page('gpt-image-1.5', 'gpt-4o-mini-tts-2025-12-15', 'gpt-realtime', 'tts-1')
    for (const kind of ['drawing', 'speech'] as const) {
      const options = catalog(data)
      const rows = await listMediaModels({ kind, provider: 'openai' }, 'example', options)
      expect(rows.map(m => m.id)).toEqual(kind === 'drawing' ? ['gpt-image-1.5'] : ['gpt-4o-mini-tts-2025-12-15', 'tts-1'])
      expect(options.fetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/models')
    }
    const options = catalog(page('MiniMax-M3'))
    expect(await listMediaModels({ kind: 'speech', provider: 'minimax' }, 'example', options)).toEqual([])
    expect(options.fetch.mock.calls[0][0]).toBe('https://api.minimax.cn/v1/models')
  })
  it('Gemini 翻页后只保留原生图像生成系列，不把视觉聊天或 Imagen 带入', async () => {
    const entry = (id: string, method: string) => ({ name: `models/${id}`, supportedGenerationMethods: [method] })
    const options = catalog({ models: [entry('gemini-vision', 'generateContent')], nextPageToken: 'next' }, { models: [entry('gemini-2.5-flash-image', 'generateContent'), entry('imagen-4', 'predict')] })
    expect((await listMediaModels({ kind: 'drawing', provider: 'google' }, 'example', options)).map(m => m.id)).toEqual(['gemini-2.5-flash-image'])
    expect(options.fetch.mock.calls[1][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageToken=next')
  })
  it('自定义根路径与本地合成路径一致，不向免鉴权接口发送凭据', async () => {
    for (const [target, url] of [
      [{ kind: 'drawing', provider: 'compatible', baseUrl: 'https://example.test/team/v7/' }, 'https://example.test/team/v7/models'],
      [{ kind: 'speech', provider: 'local', baseUrl: 'http://localhost:8080/team/' }, 'http://localhost:8080/team/v1/models'],
    ] satisfies [MediaModelTarget, string][]) {
      const options = catalog(page('my-deployment/custom-1'))
      expect((await listMediaModels(target, '', options))[0].id).toBe('my-deployment/custom-1')
      expect(options.fetch.mock.calls[0][0]).toBe(url); expect(options.fetch.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization')
    }
    expect(mediaModelTarget.safeParse({ kind: 'speech', provider: 'elevenlabs', baseUrl: 'https://example.test' }).success).toBe(false)
    expect(mediaModelTarget.safeParse({ kind: 'drawing', provider: 'qwen', baseUrl: 'https://example.test' }).success).toBe(false)
  })
})
