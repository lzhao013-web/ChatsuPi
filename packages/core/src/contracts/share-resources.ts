import { z } from 'zod'
import { randomSourceReferences } from '../context/macros'
import { builtinRandomSource } from './random-sources'
import type { GlobalConfiguration } from './configuration'
import type { EntityFile, SceneFile, ShareResources } from './exchange'
import type { ModuleDescriptor } from './presets'
import { worldBookIds } from './world-books'
import { panelUpdateModeSchema } from './status-panel'
import { speechSpeakerSchema } from './speech'
import { flowNodes, processingFlowSchema, type ProcessingStep } from './processing'
import type { ImagePreset } from './illustration'

type SceneSource = Pick<SceneFile['content'], 'members' | 'options'>
type Source = (SceneSource | Pick<EntityFile['content'], 'modules'>) & Pick<ShareResources, 'initialSessions'>
function sceneAssemblies({ members, options }: SceneSource) {
  return [{ label: '场景装配', instances: options.instances ?? [] }, ...members.flatMap(member => {
    const name = member.profile?.name ?? member.name
    return [
      { label: `「${name}」的原实体`, instances: member.instances },
      { label: `「${name}」的独立装配`, instances: member.profile?.instances ?? [] },
    ]
  })]
}
export function sceneFileInstances(content: SceneSource) {
  return sceneAssemblies(content).flatMap(owner => owner.instances)
}

/** 仅检查会展开宏的字段，不执行抽取或读取会话变量。 */
export function shareRandomSources(content: Source & ShareResources, catalog: ModuleDescriptor[]) {
  const names = new Set<string>()
  const rewrites: ((renamed: Map<string, string>) => void)[] = []
  let dynamic = false
  function collect(text: unknown, update: (next: string) => void) {
    if (typeof text !== 'string') return
    const refs = randomSourceReferences(text)
    if (!refs.length) return
    for (const { name } of refs) {
      if (name === null) dynamic = true
      else if (name !== builtinRandomSource.name) names.add(name)
    }
    rewrites.push(renamed => {
      let result = '', offset = 0
      for (const { name, start, end } of refs) {
        const next = name && renamed.get(name)
        if (!next) continue
        result += text.slice(offset, start) + next
        offset = end
      }
      if (offset) update(result + text.slice(offset))
    })
  }
  for (const item of 'modules' in content ? content.modules : sceneFileInstances(content)) {
    const descriptor = catalog.find(m => m.moduleId === item.moduleId && m.configVersion === item.configVersion)
    if (!descriptor) continue
    const { config } = item
    const allText = Object.entries(descriptor.shareBindings ?? {}).some(([key, mode]) => mode === 'template-switch' && config[key] === true)
    for (const field of descriptor.fields) {
      const value = config[field.key]
      if (field.kind === 'message-list' && allText && Array.isArray(value)) {
        for (const message of value) collect(message?.content, text => { message.content = text })
      }
      if (!('template' in field)) continue
      if (!allText && !(typeof field.template === 'object' ? config[field.template.field] === true : field.template)) continue
      if (field.kind === 'textarea-list' && Array.isArray(value)) {
        value.forEach((entry, index) => collect(entry, text => { value[index] = text }))
      } else collect(value, text => { config[field.key] = text })
    }
  }
  for (const item of content.initialSessions ?? []) for (const member of item.members) {
    for (const entry of member.entries) {
      if ('template' in entry && entry.template) {
        if ('text' in entry) collect(entry.text, text => { entry.text = text })
        else collect(entry.override, text => { entry.override = text })
      }
    }
  }
  for (const book of content.worldBooks ?? []) for (const entry of book.entries) {
    if (entry.template) collect(entry.content, text => { entry.content = text })
  }
  return { names, dynamic, rename: (map: Map<string, string>) => rewrites.forEach(apply => apply(map)) }
}

const units = { worldBooks: '本世界书', statusPanels: '个状态面板', imagePresets: '个绘图预设', speechPresets: '个语音预设', voiceLibrary: '个音色', models: '个处理模型' }
type Kind = keyof typeof units
type Binding = { kind: Kind; ids: string[]; label: string; apply: (map: (id: string) => string | null) => void }

/** 仅处理模块明确声明的资源字段。预览和写入使用同一份引用清单。 */
export function shareReferences(content: Source, catalog: ModuleDescriptor[], direction: 'export' | 'import' = 'export') {
  const bindings: Binding[] = []
  const panels = new Map<string, string>()
  const processors: { step: ProcessingStep; name: string; save: () => void }[] = []
  const bookModules = new Map<string, string[]>()
  const assemblies = 'modules' in content ? [{ label: '', instances: content.modules }] : sceneAssemblies(content)
  for (const owner of assemblies) for (const item of owner.instances) {
    const descriptor = catalog.find(m => m.moduleId === item.moduleId && m.configVersion === item.configVersion)
    if (!descriptor) continue
    const { config } = item, label = owner.label || `「${item.name}」`
    if (descriptor.resourceBinding) {
      const { field } = descriptor.resourceBinding
      const ids = worldBookIds.safeParse(config[field])
      if (!ids.success) throw new Error(`${label}的世界书选择无效。`)
      bookModules.set('templateId' in item ? item.templateId : item.instanceId, ids.data)
      bindings.push({ kind: 'worldBooks', ids: ids.data, label, apply: map => { config[field] = ids.data.flatMap(id => map(id) ?? []) } })
    }
    const single = (kind: Kind, id: string | null, set: (id: string | null) => void) => {
      if (id) bindings.push({ kind, ids: [id], label, apply: map => set(map(id)) })
    }
    for (const [field, binding] of Object.entries(descriptor.shareBindings ?? {})) {
      const value = config[field]
      switch (binding) {
        case 'panel': {
          const styleId = z.uuid().nullable().parse(value)
          const update = panelUpdateModeSchema.optional().parse(config.update)
          if (update?.mode === 'external') single('models', update.model, model => { config.update = { ...update, model } })
          if (styleId) panels.set('templateId' in item ? item.templateId : item.instanceId, styleId)
          single('statusPanels', styleId, id => {
            config[field] = id
            if (!id) {
              delete config.memberFields
              if ('options' in content && owner.instances === content.options.instances) delete content.options.memberFields
            }
          })
          break
        }
        case 'drawing':
          single('imagePresets', value === '' ? '' : z.uuid().parse(value), id => { config[field] = id ?? '' })
          break
        case 'speech':
          if (value !== undefined) single('speechPresets', z.uuid().nullable().parse(value), id => { config[field] = id })
          break
        case 'voice':
          single('voiceLibrary', z.uuid().nullable().parse(value), id => { config[field] = id })
          break
        case 'cast': {
          const speakers = speechSpeakerSchema.array().parse(value)
          for (const speaker of speakers) single('voiceLibrary', speaker.voiceId, id => { speaker.voiceId = id; config[field] = speakers })
          break
        }
        case 'processor': {
          const flow = processingFlowSchema.parse(value)
          const save = () => { config[field] = flow }
          for (const { step, name } of flowNodes(flow)) {
            processors.push({ step, name, save })
            single('models', step.model, id => { step.model = id; save() })
          }
          break
        }
      }
    }
  }
  for (const item of content.initialSessions ?? []) for (const member of item.members) {
    // 本地切书时保留旧覆盖。分享时只带当前所选书的覆盖，不能据旧覆盖捎带整本书。
    const entries = member.entries.filter(entry => {
      const source = entry.source
      if (source.kind !== 'module' || !bookModules.has(source.instanceId)) return true
      const [book, key, extra] = source.contributionId.split('/')
      if (extra !== undefined || !z.uuid().safeParse(key).success || !z.uuid().safeParse(book).success) throw new Error(`初始会话「${item.title}」的世界书条目无效。`)
      const selected = member.resourceSelections?.[source.instanceId] ?? bookModules.get(source.instanceId)!
      if (!selected.includes(book)) {
        if (direction === 'import') throw new Error(`初始会话「${item.title}」包含未选用的世界书条目。`)
        return false
      }
      bindings.push({ kind: 'worldBooks', ids: [book], label: `初始会话「${item.title}」`, apply: map => {
        const id = map(book)
        if (id) source.contributionId = `${id}/${key}`
        else member.entries = member.entries.filter(e => e !== entry)
      } })
      return true
    })
    if (direction === 'export') member.entries = entries
    for (const [instance, ids] of Object.entries(member.resourceSelections ?? {})) {
      if (!bookModules.has(instance)) throw new Error(`初始会话「${item.title}」的选书来源无效。`)
      bindings.push({ kind: 'worldBooks', ids, label: `初始会话「${item.title}」`, apply: map => { member.resourceSelections![instance] = ids.flatMap(id => map(id) ?? []) } })
    }
  }
  const ids = { worldBooks: new Set<string>(), statusPanels: new Set<string>(), imagePresets: new Set<string>(), speechPresets: new Set<string>(), voiceLibrary: new Set<string>(), models: new Set<string>() }
  for (const binding of bindings) for (const id of binding.ids) ids[binding.kind].add(id)
  return { bindings, ids, panels, processors }
}

export function portableImagePreset(preset: ImagePreset) {
  const result = { ...preset }
  delete result.draftModelProfileId
  return result
}

function styles(resources: ShareResources) { return resources.statusPanels?.flatMap(group => group.styles) ?? [] }
export function shareSummary(resources: ShareResources) {
  return [resources.initialSessions?.length && `${resources.initialSessions.length} 个初始会话`, resources.worldBooks?.length && `${resources.worldBooks.length} 本世界书`,
    resources.randomSources?.length && `${resources.randomSources.length} 个随机源`,
    styles(resources).length && `${styles(resources).length} 个状态面板`,
    resources.imagePresets?.length && `${resources.imagePresets.length} 个绘图预设`,
    resources.speechPresets?.length && `${resources.speechPresets.length} 个语音预设`,
    resources.voiceLibrary?.length && `${resources.voiceLibrary.length} 个音色`,
    resources.recordings && `${Object.keys(resources.recordings).length} 段参考录音`].filter(Boolean).join('、')
}

export function shareImport(content: Source & ShareResources, catalog: ModuleDescriptor[], global: Pick<GlobalConfiguration, Kind>) {
  const { bindings, ids: missing, panels, processors } = shareReferences(content, catalog, 'import')
  const random = content.randomSources?.length ? shareRandomSources(content, catalog) : undefined
  for (const source of content.randomSources ?? []) {
    if (!random?.names.has(source.name)) throw new Error(`文件包含未引用的随机源「${source.name}」。`)
  }
  const warnings: string[] = []
  const affected = new Set<string>(), modelUsers = new Set<string>()
  for (const kind of ['worldBooks', 'statusPanels', 'imagePresets', 'speechPresets', 'voiceLibrary', 'models'] as const) {
    const supplied = kind === 'statusPanels' ? styles(content) : kind === 'models' ? [] : content[kind] ?? []
    for (const item of supplied) if (!missing[kind].delete(item.id)) throw new Error(`文件包含未引用的${units[kind].slice(1)}「${item.name}」。`)
    const library = kind === 'statusPanels' ? styles(global) : global[kind] ?? []
    for (const item of library) missing[kind].delete(item.id)
    const count = missing[kind].size
    if (!count) continue
    const owners = kind === 'models' ? modelUsers : affected
    for (const b of bindings) if (b.kind === kind && b.ids.some(id => missing[kind].has(id))) owners.add(b.label)
    if (kind !== 'models') warnings.push(`${count} ${units[kind]}`)
  }
  const skipped = new Set([...panels].filter(([, id]) => missing.statusPanels.has(id)).map(([source]) => source))
  const updates = processors.flatMap(({ step, name, save }) => {
    const inputs = step.contentInputs?.filter(ref => typeof ref.source !== 'object' || !('$instance' in ref.source) || !skipped.has(ref.source.$instance))
    if (!inputs || inputs.length === step.contentInputs?.length) return []
    return [{ name, apply: () => { step.contentInputs = inputs; save() } }]
  })
  let warning = warnings.length ? `缺少 ${warnings.join('、')}，影响${[...affected].join('、')}。导入时跳过缺失项。` : ''
  if (updates.length) warning += `「${updates.map(u => u.name).join('」「')}」将跳过缺失的面板资料。`
  if (modelUsers.size) warning += `${[...modelUsers].join('、')}缺少指定的处理或面板结算模型，确认导入后将跟随会话模型。`
  return { bindings, missing, panels, updates, random, warning, onlyBooksMissing: !modelUsers.size && warnings.length === 1 && missing.worldBooks.size > 0 }
}
