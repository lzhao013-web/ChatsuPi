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
  expect(draw).toHaveBeenCalledWith(preset, { prompt: '夜景', negative: '', references: [], size: { width: 2720, height: 1536 } }, signal, false)
  const { tool: withDefault } = drawingTool({ ...preset, ratio: '1:1' })
  await expect(withDefault.scope({ scene })).resolves.toContain('2048 × 2048')
  await expect(withDefault.scope({ scene, width: 1920, height: 1280 })).resolves.toContain('1920 × 1280')
  await expect(withDefault.scope({ scene, ratio: '9:16' })).resolves.toContain('1536 × 2720')
})

it('不接受缺边、比例与宽高混用、未对齐、超限或无效比例，不向旧工作流和云端开放像素参数', async () => {
  const { tool, draw } = drawingTool()
  for (const size of [{ width: 2048 }, { height: 1536 }, { ratio: '1:1', width: 1024, height: 1024 },
    { width: 1920, height: 1080 }, { width: 0, height: 1024 }, { width: 16416, height: 32 },
    { ratio: '0:1' }, { ratio: '16/9' }, { ratio: '1:999' }]) {
    await expect(tool.scope({ scene: '场景', ...size })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  const old = { ...preset, workflow: preset.workflow.replaceAll('?%', '%') }
  const cloud: ImagePreset = { service: 'google', model: 'image', name: '云端', id: crypto.randomUUID() }
  for (const p of [old, cloud]) {
    const { tool } = drawingTool(p)
    expect(tool.tool.parameters).not.toHaveProperty('properties.width')
    await expect(tool.scope({ scene: '场景', width: 2048, height: 2048 })).rejects.toThrow()
    await expect(tool.scope({ scene: '场景', ratio: '16:9' })).rejects.toThrow()
  }
})
