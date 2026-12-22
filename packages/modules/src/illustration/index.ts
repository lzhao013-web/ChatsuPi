import { z } from 'zod'
import type { ModuleSessionScope } from '@chatsupi/core/configuration'
import type { ResourcePublication } from '@chatsupi/core/entity-content'
import { ToolError, type ImageContent, type ModuleToolResult, type ModuleDefinition, type ToolExecutionContext } from '@chatsupi/core/modules'
import { aspectRatio, pixelSize, resolveDrawingOptions, legacyToolRatios, parseDimensions, checkResolution, resolutionKey, resolveFrame, framePixels, resolution, drawingLimits, referenceRange, type DrawingLimits, drawingSchema, drawingPromptIssue, drawingFields, drawingParams, parameterSchema, imageRatio, illustrationConfig, imageSources, imageServices, promptText, selectedPreset, type Drawing, type ImagePreset, type IllustrationConfig } from '@chatsupi/core/illustration'

import { parseToolArguments } from '../tool-arguments'

export type DrawTool = (preset: ImagePreset, request: Drawing, signal: AbortSignal, includePreview: boolean, report?: (text: string) => void) => Promise<{ resource: ResourcePublication; preview?: ImageContent }>
const recentIllustrationLimit = 12
const scene = z.string().min(1).describe('要绘制的场景描述。常驻提示词由应用加入。使用参考图时，在这里说明各图用途。')
const extras = z.array(z.int().nonnegative()).optional().describe('要加进提示词的附加词编号，按工具说明里的从 0 开始的编号选择。')
const ratio = imageRatio.describe('画幅比例。可省略时沿用预设或服务默认值。')
const negative = z.string().optional().describe('不希望出现在插画中的内容。')
const args = z.strictObject({ params: drawingParams.optional(), ratio: ratio.optional(), tier: resolution.optional(), dimensions: z.string().optional(), width: z.int().optional(), height: z.int().optional(), scene, extras, references: z.array(z.uuid()).max(8).optional(), negative })
const flexibleFields = {
  ratio: aspectRatio.describe('宽高比，如 16:9 或 9:16。按约 2048 × 2048 的像素总量计算，两边对齐到 32。不能与 width、height 同传。').optional(),
  width: pixelSize.shape.width.describe('指定宽度（像素），与 height 同传，两边均为 32 的倍数，总计不超过 3200 万像素。').optional(),
  height: pixelSize.shape.height.describe('指定高度（像素），与 width 同传。').optional(),
}
const flexibleArgs = args.extend(flexibleFields)

function toolFrame(p: ImagePreset, limits: DrawingLimits) {
  if (limits.flexibleSize) return flexibleFields
  const unlocked = p.toolSize
  const legacy = legacyToolRatios(p)
  const ratios = limits.ratios?.filter(r => unlocked || !p.size && !p.tier && legacy.includes(r))
  const ratio = limits.ratio && ratios?.length ? z.enum(ratios).describe('画幅比例，不能与宽高或档位同时指定。') : undefined
  const rule = limits.pixels
  const edge = unlocked && rule ? z.int().min(rule.minSide).max(rule.maxSide).multipleOf(rule.step) : undefined
  return {
    ...(ratio && { ratio: p.service === 'comfy' && !p.ratio ? ratio : ratio.optional() }),
    ...(edge && rule && { width: edge.describe(`与 height 同传，不能与比例或档位同时指定。总像素 ${rule.minPixels}–${rule.maxPixels}${rule.maxAspect ? `，长短边比不超过 ${rule.maxAspect}:1` : ''}。`).optional(), height: edge.describe('指定高度（像素）。').optional() }),
    ...(unlocked && limits.fixed && { dimensions: z.enum(limits.fixed).describe('从固定尺寸中选择一组宽高。').optional() }),
    ...(unlocked && limits.tiers?.length && { tier: z.enum(limits.tiers).describe('分辨率档位，不能与宽高或比例同时指定。').optional() }),
  }
}

function drawingReferences(scope: ModuleSessionScope) {
  const library = scope.imageLibrary ?? []
  const metadata = new Map(library.map(item => [item.id, item]))
  const sources = imageSources(library, scope.entityAppearance).map(({ id, name }) => {
    const item = metadata.get(id)
    if (!item) return { id, name }
    const labels = [item.group, name, item.name !== name && item.name, ...(item.tags?.slice(0, 3) ?? [])]
    return { id, name: labels.filter(Boolean).join(' · ') }
  })
  const attached = scope.messageImages ?? [], illustrations = scope.sessionIllustrations ?? []
  const local = new Map<string, { assetId: string; name: string }>()
  for (const { id, name } of sources) local.set(id, { assetId: id, name })
  attached.forEach(({ resourceId, assetId }, index) => local.set(resourceId, { assetId, name: `消息附图 ${index + 1}` }))
  for (const image of illustrations) local.set(image.resourceId, image)

  // 仅在需要跨实体查找时读取目录，审批和执行共用同一份来源信息。
  let otherNames: Map<string, string> | undefined
  const otherImages = () => {
    if (otherNames) return otherNames
    const names = new Map<string, string>()
    for (const { id, name, entityId, entityName } of scope.otherEntityImages?.() ?? []) {
      const label = `实体「${entityName}」（${entityId.slice(-8)}）· ${name}`
      const previous = names.get(id)
      names.set(id, previous ? `${previous} / ${label}` : label)
    }
    otherNames = names
    return names
  }
  const resolve = (id: string) => {
    const image = local.get(id)
    if (image) return { ...image, crossEntity: false }
    const name = otherImages().get(id)
    if (!name) throw new ToolError('参考图不可用，请核对本会话的插画或附图资源 ID，或确认实体素材 ID 和「绘图参考」用途。', { code: 'unavailable' })
    return { assetId: id, name, crossEntity: true }
  }
  return { sources, attached, illustrations, local, resolve, available: () => local.size > 0 || otherImages().size > 0 }
}

export function illustration(draw: DrawTool): ModuleDefinition<IllustrationConfig> {
  return {
    moduleId: 'illustration', name: '对话插画', version: '1.1.0', configVersion: 1, repeatable: false,
    configSchema: illustrationConfig, defaultConfig: { presetId: '', ratio: '', model: '', permanent: '', extras: ['人物特写，突出神态和视线。', '环境空镜，不出现人物。', '水彩插画，保留纸张肌理。'] },
    shareBindings: { presetId: 'drawing' },
    globalSettings: { editor: 'image-presets', label: '绘图预设', description: '管理本机工作流和云端生图模型。', saveMode: 'global' },
    editor: { category: 'tools', description: '根据对话生成插画，或允许角色调用绘图工具。', variables: [], hints: ['参考图仅在选用时发送给绘图服务。角色不能更换服务或模型。'], fields: [
      { key: 'presetId', kind: 'image-preset', label: '绘图预设', modelField: 'model', catalogField: 'catalog', ratioField: 'ratio', sizeField: 'size', tierField: 'tier', paramsField: 'params' },
      { key: 'permanent', kind: 'textarea', template: false, label: '常驻提示词' }, { key: 'extras', kind: 'textarea-list', template: false, label: '可选附加词', itemLabel: '附加词', addLabel: '添加附加词' }] },
    publishContent: config => [{ key: 'permanent', label: '常驻提示词', kind: 'text', value: config.permanent }, { key: 'extras', label: '可选附加词', kind: 'list', value: config.extras }],
    contributeTools(config, scope) {
      const images = drawingReferences(scope)
      const { sources, attached, illustrations } = images
      let runIllustrationCount = 0
      let preset: ImagePreset | undefined, limits: DrawingLimits | undefined, issue: string | undefined
      try {
        preset = selectedPreset(config, scope.imagePresets ?? []); limits = drawingLimits(preset)
        checkResolution(limits, resolveFrame(limits, preset), preset.params?.[resolutionKey(preset) ?? ''])
        if (limits.minRefs > 0 && !images.available()) issue = `此绘图预设需要参考图（${referenceRange(limits)}）。请附图发送，或为实体添加图片素材。`
      } catch (error) { issue = (error as Error).message }
      const negativeSupported = limits?.negative
      const refs = z.array(z.uuid()).min(limits?.minRefs ?? 0).max(limits?.maxRefs ?? 0).describe('按用途顺序填写消息附图或会话插画的 resourceId，或已知的实体素材 ID。引用其他实体的图片需逐次批准。')
      const allFields = preset && !issue ? drawingFields(preset) : []
      const fields = allFields.filter(f => preset?.toolParams?.includes(f.key))
      const options = Object.fromEntries(fields.map(f => [f.key, parameterSchema(f).describe(f.label).optional()]))
      const frameFields = preset && limits ? toolFrame(preset, limits) : {}
      const parameters = z.strictObject({ scene, extras,
        ...(fields.length && { params: z.strictObject(options).optional() }),
        ...frameFields,
        ...(limits?.maxRefs ? { references: limits.minRefs ? refs : refs.optional() } : {}), ...(negativeSupported ? { negative } : {}),
      })
      const prepare = (input: unknown) => {
        if (!preset || !limits || issue) throw new ToolError(issue ?? '绘图预设未就绪')
        const a = limits.flexibleSize ? parseToolArguments(flexibleArgs, input) : parseToolArguments(args, input)
        let resolved: ReturnType<typeof resolveDrawingOptions>
        try {
          const { ratio, width, height, tier, dimensions } = a
          parseToolArguments(z.strictObject(frameFields), Object.fromEntries(Object.entries({ ratio, width, height, tier, dimensions }).filter(([,v]) => v !== undefined)))
          if ((width === undefined) !== (height === undefined)) throw new Error('请同时指定宽度和高度。')
          const size = dimensions ? parseDimensions(dimensions) : width !== undefined && height !== undefined ? { width, height } : undefined
          resolved = resolveDrawingOptions(preset, { size, ratio, tier, params: a.params, negative: a.negative ?? '' }, a.references?.length ?? 0, 'tool')
        } catch (error) { throw new ToolError((error as Error).message) }
        const { frame, params } = resolved
        const extras = (a.extras ?? []).map(i => { if (i >= config.extras.length) throw new ToolError('附加词编号无效'); return config.extras[i] })
        const referenceIds = a.references ?? []
        const references = referenceIds.map(images.resolve)
        const drawing = drawingSchema.parse({ ...(Object.keys(params).length && { params }), ...frame, prompt: promptText(config.permanent, extras, a.scene), negative: a.negative ?? '', references: references.map(image => image.assetId) })
        return { scene: a.scene, referenceIds, references, drawing }
      }
      const target = preset ? `${imageServices[preset.service]} · ${preset.name} · ${preset.service === 'comfy' ? `127.0.0.1:${preset.port}` : preset.service === 'webui' ? `127.0.0.1:${preset.port} · ${preset.model || '当前模型'}` : preset.service === 'compatible' ? `${preset.baseUrl} · ${preset.model}` : preset.model}` : '未配置'
      const frameLabel = (drawing: Drawing) => {
        const pixels = limits && framePixels(limits, drawing)
        return pixels ? `${drawing.ratio ? drawing.ratio + ' · ' : ''}${pixels.join(' × ')} 像素` : drawing.tier ?? drawing.ratio ?? (limits?.flexibleSize ? '工作流自动' : '服务默认')
      }
      const execute = async (d: Drawing, signal: AbortSignal, context?: ToolExecutionContext, edited = false): Promise<ModuleToolResult> => {
        if (!preset || !scope.sessionId) throw new Error(issue ?? '缺少绘图会话')
        const { resource, preview } = await draw(preset, d, signal, context?.modelAcceptsImages === true, context?.reportProgress)
        const feedback = preview ? '已附上成图预览。' : '当前模型未启用图片输入，未附上成图。'
        const change = edited ? '用户已修改提示词，请勿按原提示词推断成图内容。' : ''
        const text = `插画已保存，由应用展示。${change}${feedback}不要在正文中另写图片链接。`
        return { content: [{ type: 'text', text }, ...(preview ? [preview] : [])], details: undefined, resources: [resource] }
      }
      // 拟写要求只指导模型填写 scene，不改变绘图授权范围。
      const toolPreset = preset && { ...preset, name: undefined, draftPrompt: undefined, draftModelProfileId: undefined }
      const automatic = {
        range: 'all' as const, durations: ['session' as const], identity: [],
        scope: `本会话自动绘图 · ${target}`, label: '本会话自动绘图', confirmLabel: '开启自动绘图',
        notice: `此角色可用当前配置连续绘图，不再逐张确认。${limits?.maxRefs ? `选用的会话插画、本实体素材${attached.length ? '和当前消息附图' : ''}会作为参考图发送给绘图服务。引用其他实体的图片仍需逐次批准。` : ''}每次绘图都可能产生费用。`,
      }
      const sizeGuide = limits?.flexibleSize ? `用户指定比例时传 ratio，指定像素时传 width 和 height。未指定时省略三项，${preset?.size ? `沿用 ${preset.size.width} × ${preset.size.height}` : preset?.ratio ? `沿用 ${preset.ratio}` : '由工作流自动决定尺寸'}。`
        : preset && preset.service !== 'comfy' && preset.capabilities?.followInput ? '传参考图时请省略尺寸、比例和分辨率。' : ''
      const draftPrompt = preset?.draftPrompt?.trim()
      const referenceGuide = limits?.maxRefs
        ? `${limits.minRefs > 0 ? '必须提供' : '可提供'} ${referenceRange(limits)}参考图。references 按顺序填写消息附图或会话插画的 resourceId，或实体素材 ID。本实体素材：${JSON.stringify(sources)}。也可用其他实体的头像、立绘或绘图素材 ID，每次须用户批准。若有 inspect_app_settings 工具，可查询来源实体的 appearance 或 imageLibrary。不要猜测 ID。最近的会话插画（最多 ${recentIllustrationLimit} 张，最新生成的在前）：${JSON.stringify(illustrations.filter(i => !i.unlisted).slice(0, recentIllustrationLimit).map(({ resourceId, name }) => ({ resourceId, name })))}。也可直接引用本会话之前工具结果中的插画 resourceId。同一轮要先出图再参考它绘图时，等上一批出图成功，再在下次调用的 references 填入结果里注明可用作绘图参考图的 resourceId。在 scene 中说明各图用途。`
        : '不接受参考图。'
      return [{
        toolId: 'draw', issue, executionMode: 'parallel',
        systemInstruction: draftPrompt ? [
          '<image_generation_rules>',
          '以下规则只适用于 generate_image 的 scene 参数，不适用于普通回复，也不要求你调用绘图工具。',
          '调用 generate_image 时，必须按以下要求拟写 scene：',
          draftPrompt,
          '</image_generation_rules>',
        ].join('\n') : undefined,
        onResourcesPublished: limits?.maxRefs ? resources => {
          const references = resources.flatMap(({ id, content }) => {
            if (content.kind !== 'image') return []
            const name = `本轮插画 ${++runIllustrationCount}`
            images.local.set(id, { assetId: content.value, name })
            return [{ resourceId: id, name }]
          })
          if (references.length) return `本会话可用作绘图参考图：${JSON.stringify(references)}`
        } : undefined,
        // 会话插画可直接引用。新增插画不改变绘图授权的工具标识。
        scopeIdentity: JSON.stringify([config.permanent, config.extras, toolPreset, sources.map(s => s.id).sort(), ...(limits?.maxRefs && attached.length ? [attached] : [])]),
        approvalText: {
          fields: input => {
            const { drawing } = prepare(input)
            return { '提示词': drawing.prompt, ...(negativeSupported ? { '负面提示词': drawing.negative } : {}) }
          },
          execute: async (_id, input, fields, signal, context) => {
            const error = drawingPromptIssue(fields)
            if (error) throw new ToolError(error)
            const { drawing } = prepare(input)
            const approved = drawingSchema.parse({ ...drawing, prompt: fields['提示词'], negative: fields['负面提示词'] ?? '' })
            return execute(approved, signal, context, approved.prompt !== drawing.prompt || approved.negative !== drawing.negative)
          },
        },
        scope: async input => {
          const { drawing, references } = prepare(input)
          const names = references.map(image => image.name)
          const frame = frameLabel(drawing)
          const params = drawing.params ? `参数：${Object.entries(drawing.params).map(([k, v]) => `${allFields.find(f => f.key === k)?.label ?? k}=${v}`).join('、')}。` : ''
          return `${target}，可能产生费用。画幅：${frame}。${params}参考图：${names.join('、') || '无'}。`
        },
        tool: {
          name: 'generate_image', label: '生成插画', parameters: z.toJSONSchema(parameters),
          description: `根据本轮对话拟写 scene 并画一张图。支持图片输入时，工具结果会附上成图预览。需要检查画面时，等收到结果再回答。常驻词自动加入。extras 可选编号：${JSON.stringify(config.extras.map((text, i) => [i, text]))}。${sizeGuide}${referenceGuide}`,
          approvalPolicy: input => {
            const { drawing, scene, referenceIds, references } = prepare(input)
            const preview = { kind: 'drawing' as const, target, scene, frame: frameLabel(drawing), references: references.map(({ assetId, name }) => ({ id: assetId, name })) }
            const approval = { onceLabel: '允许这次绘图', preview }
            if (references.some(image => image.crossEntity)) return {
              ...approval, confirmOnce: true, rules: [], notice: '本次会把其他实体的图片发送给绘图服务。跨实体引用仅限本次，自动绘图授权不适用。',
            }
            if (preset?.service === 'novelai') return { ...approval, confirmOnce: true, rules: [], notice: 'NovelAI 要求每次生成由用户决定，本次确认仅限一张。' }
            return { ...approval, rules: [
              { range: 'resource', durations: ['session'], identity: [JSON.stringify(drawing), ...referenceIds], scope: `绘图请求「${drawing.prompt.slice(0, 48)}」 · ${target}`, label: '本会话记住相同绘图请求' },
              { ...automatic, durations: ['run'], scope: `本轮自动绘图 · ${target}`, label: '本轮自动绘图', confirmLabel: '开启本轮自动绘图' }, automatic,
            ] }
          },
          execute: (_callId, input, signal, _update, context) => execute(prepare(input).drawing, signal!, context),
        },
      }]
    },
  }
}
