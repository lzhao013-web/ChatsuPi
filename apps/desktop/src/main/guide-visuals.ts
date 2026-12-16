import { isDeepStrictEqual } from 'node:util'
import { isMemberStatusField } from '@chatsupi/core/status-panel'
import { contentRefKey, type ContentDraft } from '@chatsupi/core/entity-content'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { ToolError, type ModuleRegistry } from '@chatsupi/core/modules'
import { configSchemaFor } from '@chatsupi/core/processing'
import { acceptsCondition, operatorLabels, visualAssets, visualDesignSchema, visualOptions, visualReferences, type VisualTrialData } from '@chatsupi/core/visuals'

function conditions(registry: ModuleRegistry, draft: ContentDraft, personal?: string[]) {
  return registry.contentFor(draft).list().filter(f => f.kind !== 'image' && f.kind !== 'audio' && !isMemberStatusField(draft, f.ref, personal))
}

/** 只列字段定义、素材元数据和现有联动配置。不读取字段值、图片正文或处理指令。 */
export function inspectVisualLink(registry: ModuleRegistry, draft: ContentDraft, personal?: string[]) {
  const link = draft.instances.find(i => i.moduleId === 'visual-link')
  const fields = conditions(registry, draft, personal)
  const library = visualAssets(draft.imageLibrary ?? [])
  const newInstance = (moduleId: string, instanceId: string) => {
    const descriptor = registry.list().find(m => m.moduleId === moduleId)!
    return { instanceId, moduleId, name: descriptor.name, enabled: true, configVersion: descriptor.configVersion, config: descriptor.defaultConfig }
  }
  if (personal) return {
    fields, library, operators: operatorLabels, existing: link ?? null,
    path: link ? ['options', 'instances', link.instanceId, 'config', 'design'] : ['options', 'instances'],
    ...(!link && { append: newInstance('visual-link', '$new:联动') }),
    example: { scenes: [], rules: [{ name: '环境', when: [], set: { effect: 'lights' } }] },
    usage: '只调整公共背景、配色、特效和过渡。复制 fields 的 ref，已有实例只 set 指定 path 的设计，否则补齐 append.config.design 后追加到 path。',
  }
  const extractor = newInstance('after-response', '$new:表情')
  const { step } = configSchemaFor('after').parse(extractor.config)
  extractor.config = { step: { ...step, history: 0, user: false, instruction: '仅根据原答判断表情，输出微笑、平静或惊讶。', outputs: [{ key: '表情', type: 'text', to: 'field', retain: false, publish: true }] } }
  return {
    fields, library, operators: operatorLabels, options: visualOptions, portraitMode: draft.appearance?.portraitLayout?.mode ?? 'sidecard',
    existing: link ?? null, path: link ? ['instances', link.instanceId, 'config', 'design'] : ['instances'],
    ...(!link && { append: newInstance('visual-link', '$new:联动') }),
    optionalExtractor: extractor,
    example: { scenes: [{ name: '晴天', set: { effect: 'lights' } }], rules: [{ name: '微笑时靠近', scene: '晴天', when: [{ ref: { source: { $instance: extractor.instanceId }, key: '表情' }, op: 'eq', value: '微笑' }], set: { motion: 'close', ...(library[0] && { portrait: { $image: library[0].id } }) } }] },
    usage: '已有实例仅 set 指定 path 的设计，保留其余规则。否则复制 append 对象，填 config.design 后追加到 instances。优先复制 fields 的 ref。仅在需要新增模型请求且用户同意时才一并追加 optionalExtractor，按需改指令和输出，step.model 可填全局模型配置 ID 或 null 跟随会话。示例用的 $new:表情 只在同一提议追加该处理器时可用。',
  }
}

export function prepareVisualLink(registry: ModuleRegistry, global: GlobalConfiguration, previous: ContentDraft, next: ContentDraft, lines: string[], personal?: string[]): VisualTrialData | undefined {
  const links = next.instances.filter(i => i.moduleId === 'visual-link')
  if (links.length > 1) throw new ToolError('每个对象只能装配一个视觉联动，请编辑现有实例。')
  const [link] = links
  if (!link) return
  const before = previous.instances.find(i => i.instanceId === link.instanceId)
  if (isDeepStrictEqual(before, link) && isDeepStrictEqual(previous.imageLibrary, next.imageLibrary) && isDeepStrictEqual(previous.instances.filter(i => i.moduleId === 'after-response'), next.instances.filter(i => i.moduleId === 'after-response'))) return
  const notices: string[] = []
  const changedDesign = !isDeepStrictEqual(before?.config, link.config)
  const parsed = visualDesignSchema.safeParse(link.config.design)
  if (!parsed.success) throw new ToolError(parsed.error.issues.map(i => `${i.path.join('.')}：${i.message}`).join('\n'))
  const design = parsed.data, available = visualAssets(next.imageLibrary ?? [])
  const references = visualReferences(design).map(contentRefKey)
  const fields = conditions(registry.forGlobal(global), next, personal).filter(f => references.includes(contentRefKey(f.ref)))
  const ids = new Set<string>()
  for (const { name, set } of [...design.scenes, ...design.rules]) {
    if (personal && (set.portrait || set.motion)) throw new ToolError('场景环境不控制立绘和动作，请在成员的视觉联动中设置。')
    for (const image of [set.portrait, set.background]) if (image) {
      if (!available.some(a => a.id === image.$image)) {
        if (changedDesign) throw new ToolError(`「${name}」需要可用于视觉展示的素材，请重新查 ${personal ? 'scene' : 'entity'} / visualLink。`)
        notices.push(`「${name}」使用的素材将不可用。`)
      }
      ids.add(image.$image)
    }
  }
  for (const rule of design.rules) for (const test of rule.when) {
    const field = fields.find(f => contentRefKey(f.ref) === contentRefKey(test.ref))
    if (!field || !acceptsCondition(field.kind, test)) {
      if (changedDesign) throw new ToolError(`「${rule.name}」的 ${test.ref.key} 未公开或条件类型不符。请查 ${personal ? 'scene' : 'entity'} / visualLink 并复制 fields 中的 ref。`)
      notices.push(`「${rule.name}」的 ${test.ref.key} 将不可用。`)
    }
  }
  for (const i of next.instances) {
    if (i.moduleId !== 'after-response' || !fields.some(f => typeof f.ref.source === 'object' && '$instance' in f.ref.source && f.ref.source.$instance === i.instanceId)) continue
    const { step } = configSchemaFor('after').parse(i.config)
    const model = global.models.find(m => m.id === step.model)
    if (step.model && !model) throw new ToolError(`请为「${i.name}」选择有效的处理模型。`)
    notices.push(`「${i.name}」启用后会额外请求${model ? `模型「${model.name}」· ${global.connections.find(c => c.id === model.connectionId)?.name}` : '会话模型'}，按步骤配置发送材料，可能产生费用。`)
  }
  if (!link.enabled) notices.push('此联动实例默认停用。')
  if (design.rules.some(r => r.set.portrait || r.set.motion) || design.scenes.some(s => s.set.portrait || s.set.motion)) {
    if (!next.appearance?.portraitLayout || next.appearance.portraitLayout.mode === 'sidecard') notices.push('当前立绘仅在实体侧卡显示。需要常驻时，请在实体外观中调整。')
  }
  if (!personal && next.instances.some(i => !previous.instances.some(old => old.instanceId === i.instanceId))) notices.push('已有单聊须在上下文中纳入新增模块。')
  lines.push(`视觉联动 · ${design.scenes.length} 个方案，${design.rules.length} 条规则。`, ...notices)
  return { design, notices, library: available.filter(a => ids.has(a.id)), fields, appearance: next.appearance }
}
