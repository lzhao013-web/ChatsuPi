import { afterEach, expect, it, vi } from 'vitest'
import { drawingFields, drawingLimits, imagePresetSchema, selectedPreset, type Drawing } from '@chatsupi/core/illustration'
import { cloudImage } from './cloud'

const base = { id: crypto.randomUUID(), name: '画室' }
const scene = { prompt: '站台', references: [], negative: '' }
const signal = new AbortController().signal
afterEach(() => vi.unstubAllGlobals())
function capture() {
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ data: [{ b64_json: 'AQID' }], images: ['AQID'], candidates: [{ content: { parts: [{ inlineData: { data: 'AQID' } }] } }] })
  })
  return requests
}

it('官方尺寸默认按平台和实际模型匹配，实体切换模型无需重建预设', async () => {
  const requests = capture()
  const old = { ...base, service: 'openai', model: 'gpt-image-1.5' } as const
  const current = selectedPreset({ presetId: old.id, permanent: '', extras: [], ratio: '', model: 'gpt-image-2' }, [old])
  if (current.service !== 'openai') throw new Error('服务意外改变')
  const draw = { ...scene, size: { width: 1920, height: 1088 } }
  await expect(cloudImage(old, draw, [], 'key', signal)).rejects.toThrow('宽高')
  await expect(cloudImage(current, { ...scene, size: { width: 1920, height: 1080 } }, [], 'key', signal)).rejects.toThrow('16')
  await cloudImage(current, draw, [], 'key', signal)
  await cloudImage(current, scene, [], 'key', signal)
  expect(requests).toHaveLength(2)
  expect(requests[0].size).toBe('1920x1088')
  expect(requests[1]).not.toHaveProperty('size')
  expect(old).not.toHaveProperty('size')
})

it('不同 Gemini 模型不共用所有比例和档位，服务默认不强制指定分辨率', async () => {
  const requests = capture()
  const flash = { ...base, service: 'google', model: 'gemini-3.1-flash-image-preview' } as const
  const pro = { ...flash, model: 'gemini-3-pro-image-preview' }
  const little: Drawing = { ...scene, ratio: '1:8', params: { imageSize: '512' } }
  await expect(cloudImage(pro, little, [], 'key', signal)).rejects.toThrow('画幅')
  await expect(cloudImage(flash, { ...little, params: { imageSize: '4K' } }, [], 'key', signal)).rejects.toThrow('8192')
  await cloudImage(flash, little, [], 'key', signal)
  await cloudImage(flash, scene, [], 'key', signal)
  expect(requests[0].generationConfig).toMatchObject({ imageConfig: { aspectRatio: '1:8', imageSize: '512' } })
  expect(requests[1].generationConfig).not.toHaveProperty('imageConfig')
  expect(drawingFields({ ...flash, model: 'gemini-2.5-flash-image' })).toHaveLength(0)
})

it('Seedream 的像素和档位互斥，本次设置替换整个预设尺寸', async () => {
  const requests = capture()
  const p = { ...base, service: 'seedream', model: 'doubao-seedream-5-5-261028', ratio: '3:2' } as const
  const frame = { width: 3840, height: 2160 }
  await cloudImage(p, { ...scene, tier: '1.5K' }, [], 'key', signal)
  await cloudImage(p, { ...scene, size: frame }, [], 'key', signal)
  await cloudImage(p, scene, [], 'key', signal)
  await expect(cloudImage(p, { ...scene, tier: '2K', ratio: '1:1' }, [], 'key', signal)).rejects.toThrow('同时')
  await expect(cloudImage({ ...p, model: 'doubao-seedream-5-0-pro-260628' }, { ...scene, size: frame }, [], 'key', signal)).rejects.toThrow('像素')
  expect(requests.map(r => r.size)).toEqual(['1.5K', '3840x2160', '2496x1664'])
})

it('同名模型不会跨平台套用规则，自定义能力只改本预设且不能覆盖协议字段', async () => {
  const requests = capture()
  const p = { ...base, service: 'compatible', baseUrl: 'https://example.test/v1', edits: false, model: 'gpt-image-2' } as const
  const draw = { ...scene, size: { width: 1280, height: 720 } }
  await expect(cloudImage(p, draw, [], '', signal)).rejects.toThrow('宽高')
  const custom = { ...p, capabilities: { mode: 'pixels' as const, step: 8, maxSide: 1400 }, controls: [{ key: 'enhance', label: '增强', kind: 'toggle' as const }] }
  expect(imagePresetSchema.safeParse(custom).success).toBe(true)
  await cloudImage(custom, { ...draw, params: { enhance: false } }, [], '', signal)
  expect(requests[0]).toMatchObject({ size: '1280x720', enhance: false })
  await expect(cloudImage(custom, { ...scene, size: { width: 1440, height: 800 } }, [], '', signal)).rejects.toThrow('1400')
  expect(imagePresetSchema.safeParse({ ...custom, controls: [{ ...custom.controls[0], key: 'api_key' }] }).success).toBe(false)
  expect(drawingLimits(p).ratios).toEqual(['1:1', '3:2', '2:3'])
})

it('不再适用的旧目录参数可读取并保留，但不能静默传给不支持它的模型', async () => {
  const requests = capture()
  const old = { ...base, service: 'openrouter', model: 'google/gemini-2.5-flash-image', params: { resolution: '4K' }, toolParams: ['resolution'] } as const
  expect(imagePresetSchema.parse(old)).toEqual(old)
  await expect(cloudImage({ ...old, toolParams: ['resolution'] }, scene, [], 'key', signal)).rejects.toThrow('resolution')
  expect(requests).toHaveLength(0)
})

it('兼容固定尺寸保留非标准像素，图生图按服务决定尺寸，非法组合不提交', async () => {
  const requests = capture()
  const p = { ...base, service: 'compatible', baseUrl: 'https://example.test/v1', edits: true, model: 'art', capabilities: { mode: 'fixed', sizes: '1100x960 900x800', followInput: true } } as const
  const draw = { ...scene, size: { width: 1100, height: 960 } }
  await cloudImage(p, draw, [], '', signal)
  await expect(cloudImage(p, draw, [Buffer.from('image')], '', signal)).rejects.toThrow('宽高')
  await expect(cloudImage(p, { ...draw, size: { width: 1000, height: 960 } }, [], '', signal)).rejects.toThrow('固定尺寸')
  expect(requests.map(r => r.size)).toEqual(['1100x960'])
})

it('不允许自定义规则解除已知模型的硬限制，也不能通过控件改变生成数量', () => {
  const model = { ...base, service: 'openai', model: 'gpt-image-2', capabilities: { mode: 'pixels', step: 1 } }
  expect(imagePresetSchema.safeParse(model).success).toBe(false)
  for (const key of ['num_samples','n_images','access_token','callback_url','image_size']) {
    expect(imagePresetSchema.safeParse({ ...base, service: 'compatible', baseUrl: 'https://example.test/v1', edits: true, model: 'art', controls: [{ key, kind: 'integer', label: '额外' }] }).success).toBe(false)
  }
})

it('OpenRouter 目录补充模型能力，用户覆盖优先，换模型后不沿用目录限制', () => {
  const router = { ...base, service: 'openrouter', model: 'artist/a', catalog: { model: 'artist/a', ratios: ['3:4'], resolutions: ['2K'], maxRefs: 1 } } as const
  const p = imagePresetSchema.parse(router)
  expect(drawingLimits(p)).toMatchObject({ ratios: ['3:4'], maxRefs: 1 })
  expect(drawingFields(p).find(f => f.key === 'resolution')?.choices).toEqual(['2K'])
  expect(drawingLimits(imagePresetSchema.parse({ ...router, capabilities: { ratios: '4:3 1:1' } })).ratios).toEqual(['4:3','1:1'])
  expect(drawingLimits(imagePresetSchema.parse({ ...router, model: 'artist/b' })).ratios).not.toEqual(['3:4'])
  const config = { presetId: p.id, model: 'artist/b', permanent: '', extras: [], ratio: '', catalog: { model: 'artist/b', ratios: ['2:1'], minRefs: 1, maxRefs: 3 } }
  expect(drawingLimits(selectedPreset(config, [p]))).toMatchObject({ ratios: ['2:1'], minRefs: 1, maxRefs: 3 })
  expect(drawingLimits(p).maxRefs).toBe(1)
})
