import { createHash } from 'node:crypto'
import type { Entity, ModuleEntry, ModuleInstance, Session } from '../contracts/chat'
import type { Contribution, KeywordCondition, ModuleRegistry } from '../modules/registry'

function selectedResources(session: Session, instance: ModuleInstance, field: string): string[] {
  return session.context.resourceSelections?.[instance.instanceId] ?? (instance.config[field] as string[])
}

export function referenceEntryId(sessionId: string, instanceId: string, contributionId: string): string {
  const hex = createHash('sha256').update(JSON.stringify([sessionId, instanceId, contributionId])).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** 书库是默认值的唯一来源。未选中的书保留已保存覆盖，但不投影到有效上下文。 */
export function projectReferences(entity: Entity, session: Session, registry: ModuleRegistry) {
  const fields = entity.instances.flatMap((instance) => {
    const field = registry.resourceField(instance)
    return field === undefined ? [] : [{ instance, field }]
  })
  const sourceIds = new Set(fields.map(({ instance }) => instance.instanceId))
  const recorded = new Map(session.context.entries.map((entry) => [entry.id, entry]))
  const declarations = new Map<string, Contribution>()
  const selections: { instanceId: string; ids: string[] }[] = []
  const references: ModuleEntry[] = []
  const errors: string[] = []
  const shared = new Set(session.scene?.options?.instances?.map(i => i.instanceId))
  const owner = new Map<string, string>()
  const active: { instance: ModuleInstance; ids: string[] }[] = []
  // 先确定每本书的来源，实体优先，不改变其他书的注入顺序。
  for (const { instance, field } of fields) {
    if (!instance.enabled || session.context.instanceStates[instance.instanceId] === false || !session.context.includedInstances.includes(instance.instanceId)) continue
    const ids = selectedResources(session, instance, field)
    active.push({ instance, ids })
    for (const id of ids) {
      if (!owner.has(id) || !shared.has(instance.instanceId)) owner.set(id, instance.instanceId)
    }
  }
  for (const { instance, ids: selected } of active) {
    const ids = selected.filter(id => owner.get(id) === instance.instanceId)
    selections.push({ instanceId: instance.instanceId, ids })
    let contributions: Contribution[]
    try { ({ contributions } = registry.resolve(instance, ids)) }
    catch (error) {
      errors.push(`${instance.name}：${error instanceof Error ? error.message : '无法加载世界书'}`)
      continue
    }
    for (const contribution of contributions) {
      const id = referenceEntryId(session.id, instance.instanceId, contribution.contributionId)
      declarations.set(id, contribution)
      const saved = recorded.get(id) as ModuleEntry | undefined
      references.push(saved ? {
        ...saved,
        mode: saved.referenceOverrides?.mode ? saved.mode : contribution.mode,
        template: saved.referenceOverrides?.template ? saved.template : contribution.template,
      } : {
        id, source: { kind: 'module', instanceId: instance.instanceId, contributionId: contribution.contributionId },
        enabled: true, override: null, mode: contribution.mode, template: contribution.template,
      })
    }
  }
  references.sort((a, b) => (declarations.get(a.id)?.reference?.order ?? 0) - (declarations.get(b.id)?.reference?.order ?? 0))
  const available = session.scene?.options && new Set(entity.instances.map(i => i.instanceId))
  const ordinary = session.context.entries.filter(({ source }) => source.kind !== 'module' ||
    ((!available || available.has(source.instanceId)) && !sourceIds.has(source.instanceId))).map((entry) => {
    if (!('followPlacement' in entry) || !entry.followPlacement) return entry
    const instance = entity.instances.find((item) => item.instanceId === entry.source.instanceId)
    if (!instance || registry.configurationIssue(instance)) return entry // 保留无法解析的来源供用户修正。
    const contribution = registry.resolve(instance).contributions.find((item) => item.contributionId === entry.source.contributionId)
    return contribution ? { ...entry, mode: contribution.mode } : entry
  })
  return {
    entries: [...ordinary, ...references],
    declarations, selections, errors,
  }
}

type Message = { messageId: string; text: string }
function contains(text: string, keyword: string, condition: KeywordCondition): boolean {
  if (!condition.caseSensitive) { text = text.toLowerCase(); keyword = keyword.toLowerCase() }
  if (!condition.wholeWords || /\s/u.test(keyword)) return text.includes(keyword)
  for (let start = text.indexOf(keyword); start !== -1; start = text.indexOf(keyword, start + 1)) {
    if (!/\w/u.test(text.charAt(start - 1)) && !/\w/u.test(text.charAt(start + keyword.length))) return true
  }
  return false
}

export function matchKeywords(condition: KeywordCondition, ordinary: Message[]): { messageId: string; keyword: string } | undefined {
  if (!condition.depth) return undefined
  const recent = ordinary.slice(-condition.depth).reverse()
  const primary = condition.keys.map((word) => word.trim()).filter(Boolean)
  const message = recent.find(({ text }) => primary.some((keyword) => contains(text, keyword, condition)))
  if (!message) return undefined
  const secondary = condition.secondaryKeys.map((word) => word.trim()).filter(Boolean)
  if (secondary.length) {
    const checks = secondary.map((keyword) => recent.some(({ text }) => contains(text, keyword, condition)))
    if (!(condition.logic === 'and-any' ? checks.some(Boolean) : condition.logic === 'and-all' ? checks.every(Boolean)
      : condition.logic === 'not-any' ? !checks.some(Boolean) : !checks.every(Boolean))) return undefined
  }
  return { messageId: message.messageId, keyword: primary.find((keyword) => contains(message.text, keyword, condition))! }
}
