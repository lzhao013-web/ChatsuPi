import { z } from 'zod'
import { appearancePaletteSchema } from './appearance'
import { contentRefKey, contentRefSchema, sceneSituationField, type ContentDraft, type ContentItem, type ContentRef, type ContentResult } from './entity-content'
import { isMemberStatusField } from './status-panel'
import { allowsImage, type ImageLibrary } from './illustration'

const image = z.strictObject({ $image: z.uuid() })
export const visualLookSchema = z.strictObject({
  portrait: image.optional(), background: image.optional(), palette: appearancePaletteSchema.refine(p => p.accent || p.base, '请至少选择一种颜色').optional(),
  effect: z.enum(['none', 'rain', 'snow', 'petals', 'lights']).optional(),
  motion: z.enum(['still', 'zoom', 'close', 'float', 'shake']).optional(),
  transition: z.enum(['cut', 'fade', 'slow']).optional(),
})
export type VisualLook = z.infer<typeof visualLookSchema>
export const visualKeys = visualLookSchema.keyof().options
export const visualLabels = { portrait: '立绘', background: '背景', palette: '配色', effect: '特效', motion: '立绘表现', transition: '过渡' }
export const visualOptions = {
  effect: { none: '无特效', rain: '雨丝', snow: '飘雪', petals: '花瓣', lights: '浮光' },
  motion: { still: '静止', zoom: '局部放大', close: '向前靠近', float: '轻微移动', shake: '短暂震动' },
  transition: { cut: '直接切换', fade: '淡入淡出', slow: '缓慢淡入淡出' },
}
const name = z.string().trim().min(1).max(80)
const condition = z.strictObject({
  ref: contentRefSchema, op: z.enum(['eq', 'ne', 'contains', 'notContains', 'gt', 'gte', 'lt', 'lte']),
  value: z.union([z.string(), z.number(), z.boolean()]),
}).superRefine(({ op, value }, ctx) => {
  if ((op === 'contains' || op === 'notContains') && typeof value !== 'string') ctx.addIssue({ code: 'custom', message: '包含条件需要文本' })
  if (['gt', 'gte', 'lt', 'lte'].includes(op) && typeof value !== 'number') ctx.addIssue({ code: 'custom', message: '大小比较需要数值' })
})
export type VisualCondition = z.infer<typeof condition>
export const operatorLabels = { eq: '等于', ne: '不等于', contains: '包含', notContains: '不包含', gt: '大于', gte: '至少', lt: '小于', lte: '至多' }
export const visualDesignShape = z.strictObject({
  scenes: z.array(z.strictObject({ name, set: visualLookSchema })),
  rules: z.array(z.strictObject({ name, enabled: z.boolean().optional(), when: z.array(condition), scene: name.optional(), set: visualLookSchema })),
})
export const visualDesignSchema = visualDesignShape.superRefine(({ scenes, rules }, ctx) => {
  const names = new Set(scenes.map(s => s.name))
  if (names.size !== scenes.length) ctx.addIssue({ code: 'custom', message: '视觉方案不能重名' })
  for (const scene of scenes) if (!visualKeys.some(key => scene.set[key] !== undefined)) ctx.addIssue({ code: 'custom', message: `请为「${scene.name}」设置至少一项变化` })
  for (const rule of rules) {
    if (rule.scene && !names.has(rule.scene)) ctx.addIssue({ code: 'custom', message: `「${rule.name}」引用了不存在的方案：${rule.scene}` })
    if (!rule.scene && !visualKeys.some(key => rule.set[key] !== undefined)) ctx.addIssue({ code: 'custom', message: `请为「${rule.name}」选择方案或设置至少一项变化` })
  }
})
export type VisualDesign = z.infer<typeof visualDesignSchema>
export interface VisualTrialData {
  design: VisualDesign
  fields: ContentItem[]
  library: ImageLibrary
  appearance?: import('./appearance').EntityAppearance
  notices?: string[]
}
export function visualReferences({ rules }: VisualDesign) {
  return rules.flatMap(rule => rule.when.map(test => test.ref))
}
export interface VisualResult {
  look: VisualLook
  winners: Partial<Record<keyof VisualLook, string>>
  issues: string[]
  conflicts?: string[]
}
export function visualAssets(library: ImageLibrary) {
  return library.filter(item => allowsImage(item, 'visual'))
}
export function visualConditionFields(items: readonly ContentItem[], draft: ContentDraft, memberFields?: string[]) {
  const fields = items.filter(item => item.kind !== 'image' && item.kind !== 'audio' && item.kind !== 'rows' && !isMemberStatusField(draft, item.ref, memberFields))
  if (memberFields) fields.push(sceneSituationField)
  return fields
}
export function acceptsCondition(kind: ContentItem['kind'], { op, value }: VisualCondition) {
  if (op === 'contains' || op === 'notContains') return (kind === 'list' || kind === 'text') && typeof value === 'string'
  if (op !== 'eq' && op !== 'ne') return kind === 'number' && typeof value === 'number'
  return (kind === 'text' && typeof value === 'string') || (kind === 'number' && typeof value === 'number') || (kind === 'boolean' && typeof value === 'boolean')
}
function matches(input: ContentResult, test: VisualCondition): boolean | string {
  if ('issue' in input) return input.issue
  if (!acceptsCondition(input.kind, test)) return '条件与来源类型不符'
  const { op, value } = test
  if (op === 'eq') return input.value === value
  if (op === 'ne') return input.value !== value
  if (input.kind === 'number' && typeof value === 'number') {
    if (op === 'gt') return input.value > value
    if (op === 'gte') return input.value >= value
    if (op === 'lt') return input.value < value
    return input.value <= value
  }
  return (input.kind === 'list' || input.kind === 'text') && input.value.includes(String(value)) === (op === 'contains')
}

/** 来源不可用不等于条件为假或不等于某值；无效图片只让出该项，不拦截后面的规则。 */
export function evaluateVisuals(design: VisualDesign, library: ImageLibrary, read: (ref: ContentRef) => ContentResult): VisualResult {
  const allowed = new Set(visualAssets(library).map(item => item.id))
  const scenes = new Map(design.scenes.map(s => [s.name, s.set]))
  const result: VisualResult = { look: {}, winners: {}, issues: [] }
  const inputs = new Map<string, ContentResult>()
  for (const rule of design.rules) {
    if (rule.enabled === false) continue
    const ok = rule.when.every(test => {
      const key = contentRefKey(test.ref)
      const input = inputs.get(key) ?? read(test.ref)
      inputs.set(key, input)
      const match = matches(input, test)
      if (typeof match === 'string') result.issues.push(`${rule.name} · ${test.ref.key}：${match}`)
      return match === true
    })
    if (!ok) continue
    const set = { ...(rule.scene && scenes.get(rule.scene)), ...rule.set }
    for (const key of visualKeys) {
      if (set[key] === undefined) continue
      if ((key === 'portrait' || key === 'background') && !allowed.has(set[key]!.$image)) {
        result.issues.push(`${rule.name}：${visualLabels[key]}素材已移除或未开放视觉用途`)
        continue
      }
      if (result.look[key] !== undefined) {
        result.conflicts ??= []
        result.conflicts.push(`${visualLabels[key]}已由「${result.winners[key]}」决定，跳过「${rule.name}」的这一项`)
        continue
      }
      Object.assign(result.look, { [key]: set[key] })
      result.winners[key] = rule.name
    }
  }
  return result
}
