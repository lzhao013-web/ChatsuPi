import { z } from 'zod'
import type { ResourcePublication } from '@chatsupi/core/entity-content'
import { ToolError, type ModuleToolResult, type ModuleDefinition } from '@chatsupi/core/modules'
import { aspectRatio, pixelSize, resolvePixels, checkDrawingInputs, drawingLimits, referenceRange, type DrawingLimits, drawingSchema, imageRatio, illustrationConfig, imageSources, imageServices, promptText, selectedPreset, type Drawing, type ImagePreset, type IllustrationConfig } from '@chatsupi/core/illustration'

import { parseToolArguments } from '../tool-arguments'

export type DrawTool = (preset: ImagePreset, request: Drawing, signal: AbortSignal) => Promise<ResourcePublication>
const scene = z.string().min(1).describe('要绘制的场景描述。常驻提示词由应用加入。使用参考图时，在这里说明各图用途。')
const extras = z.array(z.int().nonnegative()).optional().describe('要加进提示词的附加词编号，按工具说明里的从 0 开始的编号选择。')
const ratio = imageRatio.describe('画幅比例。可省略时沿用预设或服务默认值。')
const negative = z.string().optional().describe('不希望出现在插画中的内容。')
const args = z.strictObject({ ratio: ratio.optional(), scene, extras, references: z.array(z.uuid()).max(8).optional(), negative })
const flexibleFields = {
  ratio: aspectRatio.describe('宽高比，如 16:9 或 9:16。按约 2048 × 2048 的像素总量计算，两边对齐到 32。不能与 width、height 同传。').optional(),
  width: pixelSize.shape.width.describe('指定宽度（像素），与 height 同传，两边均为 32 的倍数。').optional(),
  height: pixelSize.shape.height.describe('指定高度（像素），与 width 同传。').optional(),
}
const flexibleArgs = args.extend(flexibleFields)
export function illustration(draw: DrawTool): ModuleDefinition<IllustrationConfig> {
  return {
    moduleId: 'illustration', name: '对话插画', version: '1.0.0', configVersion: 1, repeatable: false,
    configSchema: illustrationConfig, defaultConfig: { presetId: '', ratio: '', model: '', permanent: '', extras: ['人物特写，突出神态和视线。', '环境空镜，不出现人物。', '水彩插画，保留纸张肌理。'] },
    globalSettings: { editor: 'image-presets', label: '绘图预设', description: '管理本机工作流和云端生图模型。', saveMode: 'global' },
    editor: { category: 'tools', description: '根据对话生成插画，或允许角色调用绘图工具。', variables: [], hints: ['参考图仅在选用时发送给绘图服务。角色不能更换服务或模型。'], fields: [
      { key: 'presetId', kind: 'image-preset', label: '绘图预设', modelField: 'model', ratioField: 'ratio' },
      { key: 'permanent', kind: 'textarea', template: false, label: '常驻提示词' }, { key: 'extras', kind: 'textarea-list', template: false, label: '可选附加词', itemLabel: '附加词', addLabel: '添加附加词' }] },
    publishContent: config => [{ key: 'permanent', label: '常驻提示词', kind: 'text', value: config.permanent }, { key: 'extras', label: '可选附加词', kind: 'list', value: config.extras }],
    contributeTools(config, scope) {
      const sources = imageSources(scope.imageLibrary ?? [], scope.entityAppearance)
      const attached = scope.messageImages ?? []
      const illustrations = new Map(scope.sessionIllustrations?.map(i => [i.resourceId, i]))
      let runIllustrationCount = 0
      const assetFor = (ref: string) => illustrations.get(ref)?.assetId ?? attached.find(i => i.resourceId === ref)?.assetId ?? sources.find(s => s.id === ref)?.id
      let preset: ImagePreset | undefined, limits: DrawingLimits | undefined, issue: string | undefined
      try {
        preset = selectedPreset(config, scope.imagePresets ?? []); limits = drawingLimits(preset)
        if (preset.ratio && !limits.ratio) throw new Error('此绘图预设不接受画幅设置，请清空预设和实体的画幅覆盖。')
        if (limits.minRefs > 0 && !sources.length && !attached.length && !illustrations.size) issue = `此绘图预设需要参考图（${referenceRange(limits)}）。请附图发送，或为实体添加图片素材。`
      } catch (error) { issue = (error as Error).message }
      const negativeSupported = limits?.negative
      const refs = z.array(z.uuid()).min(limits?.minRefs ?? 0).max(limits?.maxRefs ?? 0).describe('按用途顺序填写消息附图或会话插画的 resourceId，或工具说明列出的实体素材 ID。')
      const parameters = z.strictObject({ scene, extras,
        ...(limits?.flexibleSize ? flexibleFields : limits?.ratio ? { ratio: preset?.service === 'comfy' && !preset.ratio ? ratio : ratio.optional() } : {}),
        ...(limits?.maxRefs ? { references: limits.minRefs ? refs : refs.optional() } : {}), ...(negativeSupported ? { negative } : {}),
      })
      const prepare = (input: unknown) => {
        if (!limits || issue) throw new ToolError(issue ?? '绘图预设未就绪')
        const a = limits.flexibleSize ? parseToolArguments(flexibleArgs, input) : parseToolArguments(args, input)
        let size: Drawing['size']
        try {
          if (limits.flexibleSize) size = resolvePixels(a) ?? resolvePixels({ ratio: preset?.ratio })
          checkDrawingInputs(limits, a.references?.length ?? 0, size ? undefined : a.ratio ?? preset?.ratio, a.negative ?? '', size)
        } catch (error) { throw new ToolError((error as Error).message) }
        if (preset?.service === 'comfy' && limits.ratio && !limits.flexibleSize && !(a.ratio ?? preset.ratio)) throw new ToolError('此工作流需要指定画幅')
        const extras = (a.extras ?? []).map(i => { if (i >= config.extras.length) throw new ToolError('附加词编号无效'); return config.extras[i] })
        const referenceIds = a.references ?? []
        const references = referenceIds.map(id => {
          const assetId = assetFor(id)
          if (!assetId) throw new ToolError('参考图不可用，请选用当前会话的插画、消息附图或实体素材。')
          return assetId
        })
        return { referenceIds, drawing: drawingSchema.parse({ ...(size ? { size } : { ratio: a.ratio ?? preset?.ratio }), prompt: promptText(config.permanent, extras, a.scene), negative: a.negative ?? '', references }) }
      }
      const target = preset ? `${imageServices[preset.service]} · ${preset.name} · ${preset.service === 'comfy' ? `127.0.0.1:${preset.port}` : preset.service === 'compatible' ? `${preset.baseUrl} · ${preset.model}` : preset.model}` : '未配置'
      const execute = async (d: Drawing, signal: AbortSignal): Promise<ModuleToolResult> => {
        if (!preset || !scope.sessionId) throw new Error(issue ?? '缺少绘图会话')
        const resource = await draw(preset, d, signal)
        return { content: [{ type: 'text' as const, text: '插画已作为本条回复的资源保存，由应用展示。不要在正文中另写图片链接。' }], details: undefined, resources: [resource] }
      }
      // 拟写要求只指导模型填写 scene，不改变绘图授权范围。
      const toolPreset = preset && { ...preset, name: undefined, draftPrompt: undefined, draftModelProfileId: undefined }
      const automatic = {
        range: 'all' as const, durations: ['session' as const], identity: [],
        scope: `本会话自动绘图 · ${target}`, label: '本会话自动绘图', confirmLabel: '开启自动绘图',
        notice: `此角色可用当前配置连续绘图，不再逐张确认。${limits?.maxRefs ? `选用的会话插画、实体素材${attached.length ? '和当前消息附图' : ''}会作为参考图发送给绘图服务。` : ''}每次绘图都可能产生费用。`,
      }
      const sizeGuide = limits?.flexibleSize ? `用户指定比例时传 ratio，指定像素时传 width 和 height。未指定时省略三项，${preset?.ratio ? `沿用 ${preset.ratio}` : '由工作流自动决定尺寸'}。` : ''
      const draftPrompt = preset?.draftPrompt?.trim()
      const referenceGuide = limits?.maxRefs
        ? `${limits.minRefs > 0 ? '必须提供' : '可提供'} ${referenceRange(limits)}参考图。references 按顺序填写消息附图或会话插画的 resourceId，或实体素材 ID。实体素材：${JSON.stringify(sources)}。会话插画（最新生成的在前）：${JSON.stringify(Array.from(illustrations.values(), ({ resourceId, name }) => ({ resourceId, name })))}。同一轮要先出图再参考它绘图时，等上一批出图成功，再在下次调用的 references 填入结果里注明可用作绘图参考图的 resourceId。在 scene 中说明各图用途。`
        : '不接受参考图。'
      return [{
        toolId: 'draw', issue,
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
            illustrations.set(id, { resourceId: id, assetId: content.value, name })
            return [{ resourceId: id, name }]
          })
          if (references.length) return `本轮可用作绘图参考图：${JSON.stringify(references)}`
        } : undefined,
        // 会话插画可直接引用。新增插画不改变绘图授权的工具标识。
        scopeIdentity: JSON.stringify([config.permanent, config.extras, toolPreset, sources.map(s => s.id).sort(), ...(limits?.maxRefs && attached.length ? [attached] : [])]),
        approvalText: {
          fields: input => {
            const { drawing } = prepare(input)
            return { '提示词': drawing.prompt, ...(negativeSupported ? { '负面提示词': drawing.negative } : {}) }
          },
          execute: (_id, input, fields, signal) => execute(drawingSchema.parse({ ...prepare(input).drawing, prompt: fields['提示词'], negative: fields['负面提示词'] ?? '' }), signal),
        },
        scope: async input => {
          const { drawing, referenceIds } = prepare(input)
          const names = drawing.references.map((assetId, i) => illustrations.get(referenceIds[i])?.name
            ?? sources.find(s => s.id === assetId)?.name ?? `消息附图 ${attached.findIndex(image => image.assetId === assetId) + 1}`)
          const frame = drawing.size ? `${drawing.size.width} × ${drawing.size.height} 像素` : drawing.ratio ?? (limits?.flexibleSize ? '工作流自动' : '服务默认')
          return `${target}，可能产生费用。画幅：${frame}。参考图：${names.join('、') || '无'}。`
        },
        tool: {
          name: 'generate_image', label: '生成插画', parameters: z.toJSONSchema(parameters),
          description: `根据本轮对话拟写 scene 并画一张图。常驻词自动加入。extras 可选编号：${JSON.stringify(config.extras.map((text, i) => [i, text]))}。${sizeGuide}${referenceGuide}`,
          approvalPolicy: input => {
            const { drawing, referenceIds } = prepare(input)
            return { onceLabel: '允许这次绘图', rules: [
              { range: 'resource', durations: ['session'], identity: [JSON.stringify(drawing), ...referenceIds], scope: `绘图请求「${drawing.prompt.slice(0, 48)}」 · ${target}`, label: '本会话记住相同绘图请求' },
              { ...automatic, durations: ['run'], scope: `本轮自动绘图 · ${target}`, label: '本轮自动绘图', confirmLabel: '开启本轮自动绘图' }, automatic,
            ] }
          },
          execute: (_callId, input, signal) => execute(prepare(input).drawing, signal!),
        },
      }]
    },
  }
}
