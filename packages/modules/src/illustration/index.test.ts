import { expect, it, vi } from 'vitest'
import { illustration } from './index'
import { imagePresetSchema, sceneDraftSystemPrompt, selectedPreset, type ImagePreset } from '@chatsupi/core/illustration'

it('旧预设的参数列表不再限制角色，省略的参数继承实体覆盖，审批和执行使用同一组值', async () => {
  const draw = vi.fn().mockResolvedValue({ resource: { label: '图片' } }), mod = illustration(draw), id = crypto.randomUUID()
  const preset = imagePresetSchema.parse({ id, name: '插图', service: 'novelai', model: 'nai-diffusion-4-5-full', params: { steps: 15, scale: 4 }, toolParams: ['steps'], toolSize: false })
  const [tool] = mod.contributeTools!({ ...mod.defaultConfig, presetId: id, params: { scale: 6 } }, { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [preset] })
  const input = { scene: '雪', params: { steps: 26 } }
  expect(tool.tool.parameters).toMatchObject({ properties: { params: { additionalProperties: false, properties: { steps: { type: 'integer', maximum: 50 } } } } })
  expect(tool.tool.parameters).toHaveProperty('properties.params.properties.scale.description', expect.stringMatching(/提示词.*步长 0\.1/))
  expect(tool.tool.parameters).toHaveProperty('properties.params.properties.cfg_rescale.description', expect.stringContaining('步长 0.01'))
  await expect(tool.scope({ ...input, params: { steps: 51 } })).rejects.toThrow('采样步数')
  await expect(tool.scope({ ...input, params: { scale: 5.05 } })).rejects.toThrow('引导强度')
  await expect(tool.scope({ ...input, params: { scale: 5.1 } })).resolves.toContain('引导强度=5.1')
  expect(draw).not.toHaveBeenCalled()
  expect(await tool.scope(input)).toContain('采样步数=26')
  expect('execute' in tool.tool && await tool.tool.approvalPolicy?.(input)).toMatchObject({ confirmOnce: true, rules: [] })
  await tool.approvalText!.execute('call', input, { '提示词': '小雪' }, new AbortController().signal)
  expect(draw.mock.calls[0][1]).toMatchObject({ prompt: '小雪', params: { scale: 6, steps: 26 } })
})

it('兼容接口按控件的起点和步长调参，不把自定义自由文本、额外 JSON 和地址交给模型', async () => {
  const mod = illustration(vi.fn()), id = crypto.randomUUID()
  const preset: ImagePreset = { id, service: 'compatible', name: '画室', model: 'art', baseUrl: 'https://example.test/v1', edits: true,
    extra: '{"enhance":true}', controls: [{ key: 'strength', label: '力度', kind: 'slider', min: 0.1, max: 1, step: 0.2 }, { key: 'note', label: '备注', kind: 'text' }] }
  const [item] = mod.contributeTools!({ ...mod.defaultConfig, presetId: id }, { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [preset] })
  const { parameters } = item.tool
  expect(parameters).toHaveProperty('properties.params.properties.strength.description', expect.stringMatching(/0\.1.*步长 0\.2/))
  expect(parameters).toHaveProperty('properties.params.properties.background.description', expect.stringMatching(/透明.*png/i))
  expect(JSON.stringify(parameters)).not.toMatch(/note|enhance|example\.test/)
  const scene = '雪'
  await expect(item.scope({ scene, params: { strength: 0.3, background: 'transparent' } })).resolves.toContain('力度=0.3')
  for (const params of [{ strength: 0.2 }, { background: 'transparent', output_format: 'jpeg' }, { note: '改写' }, { enhance: false }]) {
    await expect(item.scope({ scene, params })).rejects.toThrow()
  }
})

it('工作流只提供已绑定的种子和可选控件，不公开节点原文或接受任意文本', async () => {
  const mod = illustration(vi.fn()), id = crypto.randomUUID()
  const preset: ImagePreset = { id, service: 'comfy', name: '画室', port: 8188, outputNode: '9', workflow: JSON.stringify({
    1: { class_type: 'KSampler', inputs: { positive: '%prompt%', seed: '%seed%', steps: 10, sampler_name: 'euler' } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: '本机目录' } },
  }), controls: [
    { key: 'n1_steps', label: '采样步数', kind: 'integer', nodeId: '1', field: 'steps', min: 1, max: 30, step: 1 },
    { key: 'method', label: '采样器', kind: 'select', nodeId: '1', field: 'sampler_name', choices: ['euler', 'ddim'] },
    { key: 'prefix', label: '文件前缀', kind: 'text', nodeId: '9', field: 'filename_prefix' },
  ] }
  const [item] = mod.contributeTools!({ ...mod.defaultConfig, presetId: id }, { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [preset] })
  expect(item.tool.parameters).toMatchObject({ properties: { params: { properties: {
    seed: { type: 'integer' }, n1_steps: { maximum: 30, description: expect.stringContaining('去噪') }, method: { enum: ['euler', 'ddim'] },
  } } } })
  expect(JSON.stringify(item.tool.parameters)).not.toMatch(/prefix|本机目录/)
  await expect(item.scope({ scene: '海边', params: { method: 'ddim', n1_steps: 20 } })).resolves.toContain('采样器=ddim')
  await expect(item.scope({ scene: '海边', params: { prefix: '另存' } })).rejects.toThrow('文件前缀')
})

it('WebUI 采样器和调度器可指定名称，重绘幅度只用于有参考图的请求', async () => {
  const mod = illustration(vi.fn()), id = crypto.randomUUID(), ref = crypto.randomUUID()
  const preset: ImagePreset = { id, service: 'webui', name: '本机', model: '', port: 7860 }
  const [item] = mod.contributeTools!({ ...mod.defaultConfig, presetId: id }, { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [preset], imageLibrary: [{ id: ref, name: '雪' }] })
  const input = { scene: '雪', params: { sampler_name: 'Euler', scheduler: 'Karras', denoising_strength: 0.5 } }
  expect(item.tool.parameters).toHaveProperty('properties.params.properties.denoising_strength.description', expect.stringContaining('参考图'))
  await expect(item.scope(input)).rejects.toThrow('参考图')
  await expect(item.scope({ ...input, references: [ref] })).resolves.toMatch(/Euler.*Karras/)
})

it('工具拒绝未知素材、文件路径以及指定服务或模型的请求', async () => {
  const draw = vi.fn(), mod = illustration(draw), id = crypto.randomUUID(), portrait = crypto.randomUUID(), ref = crypto.randomUUID()
  const p: ImagePreset = { id, service: 'google', name: '实体画室', model: 'image', ratio: '3:2' }
  const config = { ...mod.defaultConfig, presetId: id, model: 'entity-image', permanent: '常驻词' }
  const scope = { sessionId: id, userPersona: null, workspaceDirectory: null, imagePresets: [p], entityAppearance: { avatar: null, cover: null, portrait }, imageLibrary: [{ id: ref, name: '雨夜色调' }] }
  const [tool] = mod.contributeTools!(config, scope)
  expect(tool.tool.description).toContain('角色立绘'); expect(tool.tool.description).toContain('雨夜色调')
  expect(tool.tool.parameters).toMatchObject({ properties: {
    scene: { description: expect.stringContaining('场景描述') }, extras: { description: expect.stringContaining('编号') },
    ratio: { description: expect.stringContaining('画幅') }, references: { description: expect.stringContaining('素材 ID') },
  } })
  for (const input of [{ model: 'other' }, { service: 'openai' }, { references: [crypto.randomUUID()] }, { references: ['C:/other.png'] }, { extras: [99] }]) {
    await expect(tool.scope({ scene: '街景', ...input })).rejects.toThrow()
  }
  expect(draw).not.toHaveBeenCalled()
  const input = { scene: '街景', extras: [1], references: [portrait,ref] }, signal = new AbortController().signal
  expect(tool.approvalText!.fields(input)['提示词']).toBe(`常驻词\n\n${config.extras[1]}\n\n街景`)
  const image = { label: '图片', content: { kind: 'image', value: crypto.randomUUID() } }
  draw.mockResolvedValue({ resource: image })
  const result = await tool.approvalText!.execute('call', input, { '提示词': '全部改写', '负面提示词': '' }, signal)
  expect(result.resources).toEqual([image])
  expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('未附上成图') }])
  expect(result.content[0]).toMatchObject({ text: expect.stringContaining('不要在正文中另写图片链接') })
  expect(JSON.stringify(result.content)).toContain('用户已修改提示词')
  expect(JSON.stringify(result.content)).not.toContain('全部改写')
  expect(draw).toHaveBeenCalledWith({ ...p, model: 'entity-image' }, { prompt: '全部改写', negative: '', references: [portrait,ref], ratio: '3:2' }, signal, false, undefined)
  expect(config.permanent).toBe('常驻词'); expect(selectedPreset(config,[p]).service).toBe('google'); expect(() => selectedPreset(config,[])).toThrow('有效的全局绘图预设')
  const [updatedTool] = mod.contributeTools!(config, { ...scope, imageLibrary: [{ id: ref, name: '素材新名称' }], imagePresets: [{ ...p, name: '画室新名称' }] })
  expect(updatedTool.scopeIdentity).toBe(tool.scopeIdentity)
  expect(updatedTool.approvalText!.fields(input)).toEqual(tool.approvalText!.fields(input))
})

it.each([
  { service: 'siliconflow', model: 'Qwen/Qwen-Image-Edit' },
  { service: 'comfy', port: 8188, outputNode: '1', workflow: JSON.stringify({ 1: { class_type: 'SaveImage', inputs: { prompt: '%prompt%', image: '%ref1%' } } }) },
] as const)('$service 必填参考图时，空素材阻止调用，有素材时按必填描述', async (provider) => {
  const mod = illustration(vi.fn()), preset: ImagePreset = { id: crypto.randomUUID(), name: '参考图预设', ...provider }
  const config = { ...mod.defaultConfig, presetId: preset.id }
  const scope = { sessionId: crypto.randomUUID(), userPersona: null, workspaceDirectory: null, imagePresets: [preset] }
  const [unavailable] = mod.contributeTools!(config, scope)
  expect(unavailable.issue).toContain('需要参考图')
  const ref = crypto.randomUUID(), [available] = mod.contributeTools!(config, { ...scope, imageLibrary: [{ id: ref, name: '可用素材' }] })
  expect(available.issue).toBeUndefined()
  expect(available.tool.description).toContain('必须提供 1 张参考图')
  expect(available.tool.parameters).toMatchObject({ required: expect.arrayContaining(['references']), properties: { references: { minItems: 1, maxItems: 1 } } })
  await expect(available.scope({ scene: '保留人物的服装', references: [ref] })).resolves.toContain('可用素材')
  const attachment = { assetId: ref, resourceId: crypto.randomUUID() }
  const [withMessage] = mod.contributeTools!(config, { ...scope, messageImages: [attachment] })
  expect(withMessage.issue).toBeUndefined()
  await expect(withMessage.scope({ scene: '保留原图服装', references: [ref] })).rejects.toThrow('参考图')
  await expect(withMessage.scope({ scene: '保留原图服装', references: [attachment.resourceId] })).resolves.toContain('消息附图 1')
  const previous = { resourceId: crypto.randomUUID(), assetId: crypto.randomUUID(), name: '会话插画 · 第 2 条消息 · 图 1' }
  const [withIllustration] = mod.contributeTools!(config, { ...scope, sessionIllustrations: [previous] })
  expect(withIllustration.issue).toBeUndefined()
  expect(withIllustration.tool.description).toContain(previous.resourceId)
  expect(withIllustration.tool.description).not.toContain(previous.assetId)
  const reuse = { scene: '保留原图服装', references: [previous.resourceId] }
  expect(await withIllustration.scope(reuse)).toContain(previous.name)
  const exact = async (item: typeof withIllustration) => {
    const policy = 'execute' in item.tool && await item.tool.approvalPolicy?.(reuse)
    if (!policy || policy === 'automatic') throw new Error('插画引用缺少精确授权范围')
    return policy.rules.find(rule => rule.range === 'resource')!.identity
  }
  const [renumbered] = mod.contributeTools!(config, { ...scope, sessionIllustrations: [{ ...previous, name: '本轮插画 1' }] })
  expect(await renumbered.scope(reuse)).toContain('本轮插画 1')
  expect(await exact(renumbered)).toEqual(await exact(withIllustration))
  const textPreset: ImagePreset = { id: preset.id, name: '纯文字', service: 'siliconflow', model: 'Qwen/Qwen-Image' }
  const [textOnly] = mod.contributeTools!(config, { ...scope, imagePresets: [textPreset] })
  expect(textOnly.issue).toBeUndefined()
  expect(textOnly.tool.parameters).toMatchObject({ properties: { negative: { description: expect.stringContaining('不希望') } } })
  await expect(textOnly.scope({ scene: '雨夜' })).resolves.toContain('参考图：无')
})

it('必填参考图的预设可使用其他实体的已知素材 ID，不公开目录或复用自动绘图授权', async () => {
  const mod = illustration(vi.fn())
  const preset: ImagePreset = { id: crypto.randomUUID(), service: 'siliconflow', model: 'Qwen/Qwen-Image-Edit', name: '换装' }
  const image = { id: crypto.randomUUID(), name: '冬装', entityId: crypto.randomUUID(), entityName: '测试角色' }
  const scope = { sessionId: crypto.randomUUID(), userPersona: null, workspaceDirectory: null, imagePresets: [preset], otherEntityImages: () => [image] }
  const [tool] = mod.contributeTools!({ ...mod.defaultConfig, presetId: preset.id }, scope)
  expect(tool.issue).toBeUndefined()
  expect(tool.tool.description).toContain('其他实体')
  expect(tool.tool.description).not.toContain(image.id)
  expect(tool.tool.description).not.toContain(image.name)
  const input = { scene: '换成冬装', references: [image.id] }
  expect(await tool.scope(input)).toMatch(/测试角色.*冬装/u)
  expect('execute' in tool.tool && await tool.tool.approvalPolicy?.(input)).toMatchObject({ rules: [], confirmOnce: true })
  await expect(tool.scope({ ...input, references: [crypto.randomUUID()] })).rejects.toThrow('参考图不可用')
})

it('同名参考图可按分组和标签辨认，审批顺序与模型请求一致，不列仅展示素材', async () => {
  const mod = illustration(vi.fn()), preset: ImagePreset = { id: crypto.randomUUID(), service: 'google', name: '画室', model: 'image' }
  const [spring, winter, privateImage] = Array.from({ length: 3 }, () => crypto.randomUUID())
  const [tool] = mod.contributeTools!({ ...mod.defaultConfig, presetId: preset.id, permanent: '水彩' }, {
    sessionId: crypto.randomUUID(), imagePresets: [preset], userPersona: null, workspaceDirectory: null, imageLibrary: [
      { id: spring, name: '站台', group: '春天', tags: ['单轨', '樱花', '拱门', '第四个标签'] }, { id: winter, name: '站台', group: '冬季', tags: ['双轨'] },
      { id: privateImage, name: '私图', tags: ['不公开'], uses: ['visual'] },
    ],
  })
  expect(tool.tool.description).toMatch(/春天.*单轨.*拱门.*冬季.*双轨/u)
  expect(tool.tool.description).not.toMatch(/不公开|第四个标签/u)
  const input = { scene: '冬去春来', references: [winter, spring] }
  expect('execute' in tool.tool && await tool.tool.approvalPolicy?.(input)).toMatchObject({
    preview: { scene: '冬去春来', references: [{ id: winter, name: expect.stringContaining('冬季') }, { id: spring, name: expect.stringContaining('春天') }] },
  })
  await expect(tool.scope({ ...input, references: [privateImage] })).rejects.toMatchObject({ code: 'unavailable' })
})

it('工具只列最近 12 张，较早的会话插画仍可用已知资源 ID 引用', async () => {
  const mod = illustration(vi.fn())
  const preset: ImagePreset = { id: crypto.randomUUID(), service: 'google', name: '画室', model: 'image' }
  const sessionIllustrations = Array.from({ length: 500 }, (_, i) => ({ resourceId: crypto.randomUUID(), assetId: crypto.randomUUID(), name: `插画 ${i}` }))
  const [item] = mod.contributeTools!({ ...mod.defaultConfig, presetId: preset.id }, {
    sessionId: crypto.randomUUID(), imagePresets: [preset], userPersona: null, workspaceDirectory: null, sessionIllustrations,
  })
  expect(item.tool.description.match(/"resourceId":/gu)).toHaveLength(12)
  expect(item.tool.description).toContain(sessionIllustrations[11].resourceId)
  expect(item.tool.description).not.toContain(sessionIllustrations[12].resourceId)
  await expect(item.scope({ scene: '雪景', references: [sessionIllustrations[499].resourceId] })).resolves.toContain('插画 499')
})

it('所选预设的拟写要求只用于系统指令，不改变工具描述、绘图提示词和授权范围', () => {
  const mod = illustration(vi.fn())
  const preset: ImagePreset = { id: crypto.randomUUID(), service: 'google', name: '画室', model: 'image' }
  const other = { ...preset, id: crypto.randomUUID(), draftPrompt: '其他预设的要求' }
  const config = { ...mod.defaultConfig, presetId: preset.id, permanent: '水彩' }
  const scope = { sessionId: crypto.randomUUID(), userPersona: null, workspaceDirectory: null }
  const toolFor = (draftPrompt?: string) => mod.contributeTools!(config, { ...scope, imagePresets: [other, { ...preset, draftPrompt }] })[0]
  const standard = toolFor(), custom = toolFor('  用英文描述\n突出光线  ')
  expect(standard.systemInstruction).toBeUndefined()
  expect(toolFor(' \n ').systemInstruction).toBeUndefined()
  expect(custom.tool.description).toBe(standard.tool.description)
  expect(custom.systemInstruction).toContain('generate_image')
  expect(custom.systemInstruction).toContain('必须按以下要求拟写 scene：\n用英文描述\n突出光线')
  expect(custom.systemInstruction).not.toContain(other.draftPrompt)
  expect(custom.systemInstruction).not.toContain(sceneDraftSystemPrompt())
  expect(custom.approvalText!.fields({ scene: '街景' })['提示词']).toBe('水彩\n\n街景')
  expect(custom.scopeIdentity).toBe(standard.scopeIdentity)
})

it('空白拟写提示词回到内置规则，自定义要求不替换素材边界', () => {
  const standard = sceneDraftSystemPrompt()
  expect(sceneDraftSystemPrompt(' \n ')).toBe(standard)
  expect(sceneDraftSystemPrompt('用英文描述')).toBe(`${standard}\n\n本绘图预设的拟写要求：\n用英文描述`)
})
