import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { GlobalConfiguration } from '../contracts/configuration'
import { sameIds } from '../contracts/configuration-impact'
import { portableImagePreset, shareImport, sceneFileInstances, type EntityFile, type SceneFile } from '../contracts/exchange'
import type { ModuleDescriptor } from '../contracts/presets'
import type { RandomSource } from '../contracts/random-sources'
import type { StatusPanelGroup } from '../contracts/status-panel'
import type { ChatStore } from '../storage/chat-store'
import { SpeechStore } from '../storage/speech'
import { validateStatusPanelDesigns } from './global-settings'

type Content = EntityFile['content'] | SceneFile['content']

/** 相同资源可复用上次导入的冲突副本，不能把文件中两个独立的选择合并成一个。 */
function mergeItems<T extends { id: string }>(incoming: T[] = [], library: T[] = []) {
  const byId = new Map(library.map(item => [item.id, item]))
  const reserved = new Set(incoming.map(item => item.id))
  const ids = new Map<string, string>(), added: T[] = []
  for (const item of incoming) {
    const local = byId.get(item.id)
    if (local && isDeepStrictEqual(local, item)) continue
    const match = library.find(other => !reserved.has(other.id) && isDeepStrictEqual(other, { ...item, id: other.id }))
    const id = match?.id ?? (local ? randomUUID() : item.id)
    reserved.add(id)
    ids.set(item.id, id)
    if (!match) added.push({ ...item, id })
  }
  return { ids, added }
}

/** 随机源按名称引用。同名异内容时保留本机原件，重复导入复用同一份副本。 */
function mergeRandomSources(incoming: RandomSource[] = [], library: RandomSource[] = []) {
  const local = new Map(library.map(item => [item.name, item]))
  const ids = new Set(library.map(item => item.id))
  const reserved = new Set(incoming.map(item => item.name))
  const renamed = new Map<string, string>(), added: RandomSource[] = []
  for (const source of incoming) {
    let name = source.name, number = 1
    while (local.has(name) && !isDeepStrictEqual(local.get(name)!.entries, source.entries)) {
      do {
        const suffix = number === 1 ? '（导入）' : `（导入 ${number}）`
        name = source.name.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/u, '') + suffix
        number++
      } while (reserved.has(name))
    }
    reserved.add(name)
    if (name !== source.name) renamed.set(source.name, name)
    if (local.has(name)) continue
    const id = ids.has(source.id) ? randomUUID() : source.id
    ids.add(id)
    added.push({ ...source, name, id })
  }
  return { renamed, added }
}

function mergePanels(incoming: StatusPanelGroup[] = [], library: StatusPanelGroup[] = []) {
  validateStatusPanelDesigns([], incoming)
  const styleIds = new Set(library.flatMap(group => group.styles.map(style => style.id)))
  const groupIds = new Map<string, string>(), ids = new Map<string, string>()
  const groups = [...library]
  const reserved = new Set(incoming.map(group => group.id))
  let changed = false
  for (const group of incoming) {
    // 文件只含被选中的样式。本机同组的其他样式不影响复用。
    const sameFields = (other: StatusPanelGroup) => isDeepStrictEqual(other, { ...group, id: other.id, styles: other.styles })
    const local = library.find(other => other.id === group.id)
    const target = local && sameFields(local) ? local : library.find(other => !reserved.has(other.id) && sameFields(other) && group.styles.every(style =>
      other.styles.some(saved => isDeepStrictEqual(saved, { ...style, id: saved.id }))))
    const id = target?.id ?? (local ? randomUUID() : group.id)
    reserved.add(id)
    if (id !== group.id) groupIds.set(group.id, id)
    const result = mergeItems(group.styles, target?.styles)
    for (const [from, to] of result.ids) ids.set(from, to)
    if (!result.added.length) continue
    changed = true
    for (const style of result.added) {
      if (styleIds.has(style.id)) {
        const next = randomUUID()
        ids.set(style.id, next)
        style.id = next
      }
      styleIds.add(style.id)
    }
    if (target) groups[groups.indexOf(target)] = { ...target, styles: [...target.styles, ...result.added] }
    else groups.push({ ...group, id, styles: result.added })
  }
  return { ids, groupIds, groups, changed }
}

function restoreVoices(content: Content, global: GlobalConfiguration, store: ChatStore) {
  const audio = new SpeechStore(store.db)
  const ids = new Map<string, string>()
  for (const [source, encoded] of Object.entries(content.recordings ?? {})) {
    const wav = Buffer.from(encoded, 'base64')
    const current = audio.reference(source)
    if (current?.equals(wav)) continue
    const existing = audio.findReference(wav)
    const id = existing ?? (current ? randomUUID() : source)
    if (!existing) audio.saveReference(id, wav)
    ids.set(source, id)
  }
  const voices = content.voiceLibrary?.map(voice => {
    const ref = voice.reference
    return ref ? { ...voice, reference: { ...ref, id: ids.get(ref.id) ?? ref.id } } : voice
  })
  return mergeItems(voices, global.voiceLibrary)
}

// 面板公开内容的 key 由字段组 ID 和字段 ID 组成。普通字符串和其他模块的字段名不参与替换。
function remapPanelKeys(content: Content, groupIds: Map<string, string>, panels: Map<string, string>) {
  if (!groupIds.size) return
  const items = 'modules' in content ? content.modules : sceneFileInstances(content)
  const sources = new Map<string, Map<string, string>>()
  for (const group of content.statusPanels ?? []) {
    const id = groupIds.get(group.id)
    if (!id) continue
    const keys = new Map(group.fields.map(field => [`${group.id}:${field.id}`, `${id}:${field.id}`]))
    for (const [source, styleId] of panels) if (group.styles.some(style => style.id === styleId)) sources.set(source, keys)
  }
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return
    if ('key' in value && typeof value.key === 'string' && 'source' in value && value.source && typeof value.source === 'object'
      && '$instance' in value.source && typeof value.source.$instance === 'string') {
      value.key = sources.get(value.source.$instance)?.get(value.key) ?? value.key
    }
    Object.values(value).forEach(visit)
  }
  for (const item of items) visit(item.config)
}

/** 在创建实体或场景的事务内写入随附资源，只改写本次导入的副本。 */
export function restoreResources(content: Content, catalog: ModuleDescriptor[], global: GlobalConfiguration, store: ChatStore, confirmedMissingBookIds: string[] = []) {
  const { bindings, missing, panels: panelSources, updates, random } = shareImport(content, catalog, global)
  if ('members' in content && !sameIds([...missing.worldBooks], confirmedMissingBookIds)) {
    throw new Error(missing.worldBooks.size ? `缺少 ${missing.worldBooks.size} 本世界书，请重新确认是否跳过。` : '世界书库已更新，请重新确认导入。')
  }
  const sources = mergeRandomSources(content.randomSources, global.randomSources)
  if (sources.renamed.size) random?.rename(sources.renamed)
  const books = mergeItems(content.worldBooks, global.worldBooks)
  const drawings = mergeItems(content.imagePresets, global.imagePresets?.map(portableImagePreset))
  const panels = mergePanels(content.statusPanels, global.statusPanels)
  const speech = mergeItems(content.speechPresets, global.speechPresets)
  const voices = restoreVoices(content, global, store)
  const replacements = { worldBooks: books.ids, imagePresets: drawings.ids, speechPresets: speech.ids, statusPanels: panels.ids, voiceLibrary: voices.ids, models: new Map<string, string>() }
  for (const { kind, apply } of bindings) apply(id => missing[kind].has(id) ? null : replacements[kind].get(id) ?? id)
  for (const update of updates) update.apply()
  remapPanelKeys(content, panels.groupIds, panelSources)
  if (!sources.added.length && !books.added.length && !drawings.added.length && !speech.added.length && !voices.added.length && !panels.changed) return global
  const next = { ...global, revision: global.revision + 1 }
  if (sources.added.length) next.randomSources = [...global.randomSources ?? [], ...sources.added]
  if (books.added.length) next.worldBooks = [...global.worldBooks ?? [], ...books.added]
  if (drawings.added.length) next.imagePresets = [...global.imagePresets ?? [], ...drawings.added]
  if (speech.added.length) next.speechPresets = [...global.speechPresets ?? [], ...speech.added]
  if (voices.added.length) next.voiceLibrary = [...global.voiceLibrary ?? [], ...voices.added]
  if (panels.changed) next.statusPanels = panels.groups
  store.configs.saveGlobal(next)
  return next
}
