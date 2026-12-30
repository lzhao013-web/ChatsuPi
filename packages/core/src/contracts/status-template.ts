import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { z } from 'zod'
import { automaticResourceKind, contentKind, contentKindLabels, resourceSourceLabels, resourceSourceList, resourceSourcesFor, type ContentKind, type ResourcePresentation, type ResourceSource } from './entity-content'

export const statusIdentifier = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u, '标识须以小写字母开头，只用英文、数字和下划线且不超过 32 字符').refine(id => !Object.hasOwn(Object.prototype, id), '保留标识')
const fieldReference = z.strictObject({ field: statusIdentifier })
export const fieldConditionSchema = z.union([
  z.strictObject({ field: statusIdentifier, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte']), value: z.union([z.number().min(-1_000_000).max(1_000_000), z.string().max(600), fieldReference]) }),
  z.strictObject({ field: statusIdentifier, op: z.enum(['contains', 'notContains']), value: z.string().trim().min(1).max(120) }),
])
export const statusConditionSchema = z.union([
  fieldConditionSchema,
  z.strictObject({ slot: statusIdentifier, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte']), value: z.union([z.number(), fieldReference]) }),
])
export type StatusCondition = z.infer<typeof statusConditionSchema>

const htmlTags = new Set('article aside b bdi blockquote br caption code dd details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td th thead tfoot time tr u ul wbr'.split(' '))
export const statusTemplateTagList = [...htmlTags].join('、')
const htmlAttributes = new Set(['class', 'id', 'dir', 'lang', 'title', 'role'])
const tagAttributes = new Map([
  ['details', ['name', 'open']], ['ol', ['start', 'reversed']], ['li', ['value']], ['time', ['datetime']],
  ['td', ['colspan', 'rowspan', 'headers']], ['th', ['colspan', 'rowspan', 'headers', 'scope']],
])
const globalAttribute = /^(?:aria|data)-[a-z][a-z0-9_-]*$/u
const placeholderLabel = z.string().trim().min(1).max(80)
const fieldBinding = z.strictObject({ ref: statusIdentifier, view: z.enum(['value', 'badge', 'meter']).default('value'),
  label: z.string().max(80).optional(), suffix: z.string().max(32).optional(), 'hide-value': z.string().optional() })
const contentBinding = z.strictObject({ slot: statusIdentifier, type: contentKind, label: placeholderLabel })
const resourceSources = z.union([
  z.literal('all'), z.string().trim().transform(value => value.split(/\s+/u)).pipe(resourceSourceList),
])
const resourceBinding = z.strictObject({ type: contentKind.exclude(['rows']), label: placeholderLabel, slot: statusIdentifier.optional(), sources: resourceSources.optional() })
  .refine(({ slot, sources }) => slot === undefined || sources === undefined, { path: ['sources'], message: '指定投递位置不能设置自动接管来源' })
  .refine(({ type, sources }) => !Array.isArray(sources) || sources.every(source => resourceSourcesFor(type).includes(source)), { path: ['sources'], message: '所选来源与内容类型不匹配' })
const actionBinding = z.strictObject({ source: z.enum(['fixed', 'reply']) })
const bindingSchemas = { 'panel-field': fieldBinding, 'panel-content': contentBinding, 'panel-resources': resourceBinding, 'panel-actions': actionBinding } as const

type TemplateAttributes = { props: Record<string, string | boolean>; when?: StatusCondition }
type TextBinding = { ref: string; part: 'value' | 'label' | 'min' | 'max' }
  | 'action.label' | 'action.description' | 'action.reason' | 'action.kind' | 'item' | 'resource.label'
type Scope = { kind: 'actions'; buttons: number } | { kind: 'resource'; type: ContentKind; values: number } | { kind: 'item' }
type BindingNode = TemplateAttributes & (
  | { kind: 'panel-field'; binding: z.infer<typeof fieldBinding> }
  | { kind: 'panel-content'; binding: z.infer<typeof contentBinding>; children?: StatusTemplateNode[] }
  | { kind: 'panel-resources'; binding: z.infer<typeof resourceBinding>; children?: StatusTemplateNode[] }
  | { kind: 'panel-actions'; binding: z.infer<typeof actionBinding>; children?: StatusTemplateNode[] }
)
export type StatusTemplateNode = string | BindingNode | (TemplateAttributes & (
  | { kind: 'element'; tag: string; children: StatusTemplateNode[]; text?: TextBinding; meter?: string }
  | { kind: 'list'; ref?: string; children: StatusTemplateNode[] }
  | { kind: 'resource-value' }
))
interface Template {
  nodes: StatusTemplateNode[]
  bindings: BindingNode[]
  custom: boolean
  fields: { ref: string; kind?: 'number' | 'list' }[]
  conditions: StatusCondition[]
  issues: string[]
}
const reactNames = new Map([['class', 'className'], ['datetime', 'dateTime'], ['colspan', 'colSpan'], ['rowspan', 'rowSpan']])

function textBinding(value: string, scope?: Scope): TextBinding | undefined {
  if (scope?.kind === 'actions' && (value === 'action.label' || value === 'action.description' || value === 'action.reason' || value === 'action.kind')) return value
  if (scope?.kind === 'item' && value === 'item') return value
  if (scope?.kind === 'resource' && value === 'resource.label') return value
  const [prefix, ref, part = 'value', extra] = value.split('.')
  if (prefix !== 'field' || !statusIdentifier.safeParse(ref).success || extra !== undefined) return undefined
  if (part === 'value' || part === 'label' || part === 'min' || part === 'max') return { ref, part }
}

/** 同一份解析结果用于校验、查找绑定和渲染。原始 HTML 不进入浏览器 DOM。 */
export function parseStatusTemplate(html: string): Template {
  const template: Template = { nodes: [], bindings: [], custom: false, fields: [], conditions: [], issues: [] }
  const parsed = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError: error => template.issues.push(`第 ${error.startLine} 行第 ${error.startCol} 列 HTML 语法无效（${error.code}）`),
  })
  let count = 0
  const read = (node: DefaultTreeAdapterTypes.ChildNode, depth: number, scope?: Scope): StatusTemplateNode[] => {
    if (node.nodeName === '#text' && 'value' in node) return [node.value]
    if (!('tagName' in node)) return []
    if (depth > 32 || ++count > 512) {
      if (!template.issues.length) template.issues.push('HTML 最多 512 个元素，嵌套最多 32 层')
      return []
    }
    const tag = node.tagName
    const fail = (message: string): [] => {
      const row = node.sourceCodeLocation?.startLine
      template.issues.push(`${row ? `第 ${row} 行 ` : ''}<${tag}>：${message}`)
      return []
    }
    const isBinding = Object.hasOwn(bindingSchemas, tag)
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || (!isBinding && !htmlTags.has(tag) && !['template', 'button', 'panel-value'].includes(tag))) return fail('不支持此标签')
    if (isBinding && scope) return fail('循环或资源模板内不能再声明面板插槽')
    const raw: Record<string, string> = Object.create(null)
    const props: TemplateAttributes['props'] = {}
    let when: StatusCondition | undefined
    for (const { name, value } of node.attrs) {
      if (name === 'data-when') {
        let condition: unknown
        try { condition = JSON.parse(value) } catch { return fail('data-when 必须是条件 JSON') }
        const result = statusConditionSchema.safeParse(condition)
        if (!result.success) return fail('data-when 需要有效的 field 或 slot，以及 op、value')
        when = result.data
        template.conditions.push(when)
      } else if (htmlAttributes.has(name) || globalAttribute.test(name) || tagAttributes.get(tag)?.includes(name)) {
        props[reactNames.get(name) ?? name] = name === 'open' || name === 'reversed' ? true : value
      } else if (isBinding || (tag === 'template' && name === 'panel-each')) raw[name] = value
      else if (tag === 'button' && (name === 'panel-action' || (name === 'type' && value === 'button'))) raw[name] = value
      else if ((htmlTags.has(tag) || tag === 'button') && (name === 'panel-text' || name === 'panel-meter')) raw[name] = value
      else return fail(`不支持属性 ${name}`)
    }
    const attributes = { props, when }
    const hasChildren = node.childNodes.some(child => child.nodeName !== '#text' || ('value' in child && child.value.trim()))
    if ((isBinding || tag === 'template' || tag === 'panel-value' || tag === 'button') && !node.sourceCodeLocation?.endTag) return fail('绑定标记须有结束标签')
    if (tag === 'template' && 'content' in node) {
      if (Object.keys(props).length) return fail('循环不生成容器，请把样式属性写在普通元素上')
      template.custom = true
      // parse5 把 template 的内容保存在独立片段中，所有后代仍须经过同一套校验。
      const body = (inner: Scope) => node.content.childNodes.flatMap(child => read(child, depth + 1, inner))
      const each = raw['panel-each']
      if (!scope && (each === 'actions.fixed' || each === 'actions.reply')) {
        const inner: Scope = { kind: 'actions', buttons: 0 }
        const children = body(inner)
        if (inner.buttons !== 1) return fail('每个动作模板须有一个 <button panel-action>')
        const slot: BindingNode = { ...attributes, kind: 'panel-actions', binding: { source: each === 'actions.fixed' ? 'fixed' : 'reply' }, children }
        template.bindings.push(slot)
        return [slot]
      }
      if (!scope && each?.startsWith('field.') && statusIdentifier.safeParse(each.slice(6)).success) {
        const ref = each.slice(6)
        template.fields.push({ ref, kind: 'list' })
        return [{ ...attributes, kind: 'list', ref, children: body({ kind: 'item' }) }]
      }
      if (each === 'resource.items' && scope?.kind === 'resource' && scope.type === 'list') {
        scope.values++
        return [{ ...attributes, kind: 'list', children: body({ kind: 'item' }) }]
      }
      return fail('panel-each 只允许 actions.fixed、actions.reply、field.列表ID 或列表资源内的 resource.items，不可嵌套循环')
    }
    if (tag === 'panel-value') {
      if (scope?.kind !== 'resource' || hasChildren || node.attrs.length) return fail('panel-value 只能在资源模板中使用，须为空且无属性')
      scope.values++
      return [{ ...attributes, kind: 'resource-value' }]
    }
    if (!isBinding) {
      if (tag === 'button') {
        if (scope?.kind !== 'actions' || raw['panel-action'] !== '') return fail('按钮须在动作循环内使用 panel-action，不能指定动作或脚本')
        props['panel-action'] = ''
        scope.buttons++
      }
      const value = raw['panel-text'], meter = raw['panel-meter']
      let text: TextBinding | undefined
      if (value !== undefined || meter !== undefined) {
        if (['br', 'hr', 'wbr'].includes(tag)) return fail('此元素不能绑定内容')
        template.custom = true
      }
      if (meter !== undefined) {
        if (!statusIdentifier.safeParse(meter).success || tag === 'button') return fail('panel-meter 需要数值字段 ID，不能用于按钮')
        props['panel-meter'] = meter
        template.fields.push({ ref: meter, kind: 'number' })
      }
      if (value !== undefined) {
        if (hasChildren) return fail('panel-text 元素须为空')
        props['panel-text'] = value
        text = textBinding(value, scope)
        if (!text) return fail(`此处不能绑定 panel-text="${value}"`)
        if (typeof text === 'object') template.fields.push({ ref: text.ref, kind: text.part === 'min' || text.part === 'max' ? 'number' : undefined })
      }
      return [{ ...attributes, kind: 'element', tag, text, meter, children: node.childNodes.flatMap(child => read(child, depth + 1, scope)) }]
    }
    const binding = (kind: keyof typeof bindingSchemas): BindingNode | undefined => {
      // 按标签分支保留解析结果的绑定类型。
      switch (kind) {
        case 'panel-field': return readBinding(kind, fieldBinding)
        case 'panel-content': return readBinding(kind, contentBinding)
        case 'panel-resources': return readBinding(kind, resourceBinding)
        case 'panel-actions': return readBinding(kind, actionBinding)
      }
    }
    function readBinding<K extends keyof typeof bindingSchemas, T>(kind: K, schema: z.ZodType<T>) {
      const result = schema.safeParse(raw)
      if (!result.success) {
        fail(result.error.issues.map(issue => `${issue.path.join('.') || '属性'}：${issue.message}`).join('，'))
        return undefined
      }
      return { ...attributes, kind, binding: result.data }
    }
    const slot = binding(tag as keyof typeof bindingSchemas)
    if (!slot) return []
    if (hasChildren) {
      if (slot.kind !== 'panel-content' && slot.kind !== 'panel-resources') return fail('绑定标记须为空，使用成对标签')
      if (Object.keys(props).length) return fail('资源模板不生成容器，请把样式属性写在普通元素上')
      template.custom = true
      const inner: Scope = { kind: 'resource', type: slot.binding.type, values: 0 }
      slot.children = node.childNodes.flatMap(child => read(child, depth + 1, inner))
      if (inner.values !== 1) return fail('资源模板须包含一个 <panel-value></panel-value> 或 resource.items 循环')
    }
    template.bindings.push(slot)
    return [slot]
  }
  template.nodes = parsed.childNodes.flatMap(node => read(node, 1))
  return template
}

export function statusContentSlots(html: string) {
  return parseStatusTemplate(html).bindings.flatMap(node => node.kind === 'panel-content' ? [node.binding] : [])
}

export function statusResourceAreas(html: string) {
  return parseStatusTemplate(html).bindings.flatMap(node => node.kind === 'panel-resources' ? [node.binding] : [])
}

export function statusResourcePresentation(html: string): ResourcePresentation {
  const areas = statusResourceAreas(html)
  const automatic: ResourcePresentation['automatic'] = areas.filter(({ slot }) => slot === undefined).map(({ type, sources }) =>
    Array.isArray(sources) ? { kind: type, sources } : type)
  return { automatic, slots: areas.flatMap(({ slot, type, label }) => slot === undefined ? [] : [{ slot, type, label }]) }
}

export function resourceKinds(html: string): ContentKind[] {
  return statusResourcePresentation(html).automatic.map(automaticResourceKind)
}

export function describeStatusAutomaticResources(html: string): string[] {
  return statusResourceAreas(html).filter(({ slot }) => slot === undefined).map(({ label, type, sources }) =>
    `${label}（${contentKindLabels[type]}）：${Array.isArray(sources) ? sources.map(source => resourceSourceLabels[source]).join('、') : '全部同类来源'}`)
}

export function statusContentTag(type: ContentKind, label: string, target?: { mode: 'source' | 'placement'; slot: string } | { mode: 'automatic'; sources: readonly ResourceSource[] | 'all' }, custom = false): string {
  const escaped = label.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  const tag = target?.mode === 'source' ? 'panel-content' : 'panel-resources'
  const selector = !target ? '' : target.mode === 'automatic' ? ` sources="${target.sources === 'all' ? 'all' : target.sources.join(' ')}"` : ` slot="${target.slot}"`
  const content = custom ? '<figure><figcaption panel-text="resource.label"></figcaption><panel-value></panel-value></figure>' : ''
  return `<${tag}${selector} type="${type}" label="${escaped}">${content}</${tag}>`
}
