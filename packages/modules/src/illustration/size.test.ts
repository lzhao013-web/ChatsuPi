import { expect, it, vi } from 'vitest'
import { illustration } from './index'
import type { ImagePreset } from '@chatsupi/core/illustration'

const preset: ImagePreset = {
  id: crypto.randomUUID(), name: '可变画幅', service: 'comfy', port: 8189, outputNode: '9',
  workflow: JSON.stringify({
    1: { class_type: 'CodecOPSDImageConditioning', inputs: { prompt: '%prompt%', width: '%width?%', height: '%height?%' } },
    9: { class_type: 'SaveImage', inputs: {} },
  }),
}
function drawingTool(p: ImagePreset = preset) {
  const draw = vi.fn(async () => ({ resource: { label: '图片', content: { kind: 'image' as const, value: crypto.randomUUID() } } }))
  const mod = illustration(draw)
  const [tool] = mod.contributeTools!({ ...mod.defaultConfig, presetId: p.id }, {
    sessionId: crypto.randomUUID(), imagePresets: [p], userPersona: null, workspaceDirectory: null,
  })
  return { tool, draw }
}

it('已知云端模型支持宽高不代表角色有权限，授权后按模型限制校验并展示实际像素', async () => {
  const preset = { id: crypto.randomUUID(), service: 'openai', model: 'gpt-image-2', name: '画室' } as const
  const { tool: locked } = drawingTool(preset), { tool } = drawingTool({ ...preset, toolSize: true })
  const input = { scene: '插画', width: 1920, height: 1088 }
  expect(locked.tool.parameters).not.toHaveProperty('properties.width')
  await expect(locked.scope(input)).rejects.toThrow()
  expect(tool.tool.parameters).toMatchObject({ properties: { width: { multipleOf: 16, maximum: 3840 } } })
  await expect(tool.scope(input)).resolves.toContain('1920 × 1088')
  await expect(tool.scope({ ...input, width: 1921 })).rejects.toThrow()
  await expect(tool.scope({ ...input, ratio: '16:9' })).rejects.toThrow()
})

it('独立档位与固定列表须显式开放，权限不因已有默认值扩大', async () => {
  const p = { service: 'seedream', model: 'doubao-seedream-5-5-261028', id: crypto.randomUUID(), name: '画室', tier: '1K' } as const
  const { tool: locked } = drawingTool(p)
  await expect(locked.scope({ scene: '海边' })).resolves.toContain('1K')
  await expect(locked.scope({ scene: '海边', tier: '2K' })).rejects.toThrow()
  await expect(locked.scope({ scene: '海边', ratio: '1:1' })).rejects.toThrow()
  const { tool } = drawingTool({ ...p, toolSize: true })
  await expect(tool.scope({ scene: '海边', tier: '1.5K' })).resolves.toContain('1.5K')
  const { tool: fixed } = drawingTool({ ...p, tier: undefined, capabilities: { mode: 'fixed', sizes: '1200x850 1400x900' }, toolSize: true })
  await expect(fixed.scope({ scene: '海边', dimensions: '1200x850' })).resolves.toContain('1200 × 850')
  await expect(fixed.scope({ scene: '海边', dimensions: '1200x900' })).rejects.toThrow()
})

it('可变画幅工具允许留空，批准前展示像素，修改提示词不改变尺寸', async () => {
  const { tool, draw } = drawingTool()
  expect(tool.tool.parameters).toMatchObject({ required: ['scene'], properties: {
    width: { type: 'integer', multipleOf: 32 }, height: { type: 'integer', multipleOf: 32 }, ratio: { type: 'string' },
  } })
  const scene = '横屏壁纸'
  await expect(tool.scope({ scene })).resolves.toContain('工作流自动')
  const args = { scene, ratio: '16:9' }
  await expect(tool.scope(args)).resolves.toContain('2720 × 1536')
  const signal = new AbortController().signal
  await tool.approvalText!.execute('id', args, { 提示词: '夜景' }, signal)
  expect(draw).toHaveBeenCalledWith(preset, { prompt: '夜景', negative: '', references: [], size: { width: 2720, height: 1536 } }, signal, false, undefined)
  const { tool: withDefault } = drawingTool({ ...preset, ratio: '1:1' })
  await expect(withDefault.scope({ scene })).resolves.toContain('2048 × 2048')
  await expect(withDefault.scope({ scene, width: 1920, height: 1280 })).resolves.toContain('1920 × 1280')
  await expect(withDefault.scope({ scene, ratio: '9:16' })).resolves.toContain('1536 × 2720')
})

it('不接受缺边、比例与宽高混用、未对齐、超限或无效比例，不向旧工作流和云端开放像素参数', async () => {
  const { tool, draw } = drawingTool()
  for (const size of [{ width: 2048 }, { height: 1536 }, { ratio: '1:1', width: 1024, height: 1024 },
    { width: 1920, height: 1080 }, { width: 0, height: 1024 }, { width: 16416, height: 32 },
    { width: 8224, height: 32 }, { width: 8192, height: 4096 }, { ratio: '25:1' },
    { ratio: '0:1' }, { ratio: '16/9' }, { ratio: '1:999' }]) {
    await expect(tool.scope({ scene: '场景', ...size })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  const old = { ...preset, workflow: preset.workflow.replaceAll('?%', '%') }
  await expect(drawingTool({ ...old, toolSize: true }).tool.scope({ scene: '街景', ratio: '16:9' })).resolves.toContain('1536 × 864')
  const cloud: ImagePreset = { service: 'google', model: 'image', name: '云端', id: crypto.randomUUID() }
  for (const p of [old, cloud]) {
    const { tool } = drawingTool(p)
    expect(tool.tool.parameters).not.toHaveProperty('properties.width')
    await expect(tool.scope({ scene: '场景', width: 2048, height: 2048 })).rejects.toThrow()
    await expect(tool.scope({ scene: '场景', ratio: '16:9' })).rejects.toThrow()
  }
})
