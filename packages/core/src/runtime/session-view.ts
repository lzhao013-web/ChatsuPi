import type { ChatState, ContextPreview, Entity, MessageEntry, Session } from '../contracts/chat'
import type { ContextToolGroup } from '../contracts/tools'
import { previewContext } from '../context/compile'
import { projectReferences } from '../context/references'
import type { ModuleRegistry, ResolvedTool } from '../modules/registry'
import { resolveRegexRules } from '../regex/rules'
import { resolveTools } from './tools'

/** 无效模块仍可在编辑器修复，但不提供工具或显示正则。生成预览保留阻止请求的原因。 */
export function availableSessionTools(entity: Entity, session: Session, registry: ModuleRegistry, shared: ResolvedTool[]) {
  const moduleIssues: Record<string, string> = {}
  const availableEntity = { ...entity, instances: entity.instances.filter((instance) => {
    const issue = registry.configurationIssue(instance)
    if (issue) moduleIssues[instance.instanceId] = issue
    return !issue
  }) }
  const tools = resolveTools(availableEntity, session, registry, shared).map(({ info }) => info)
  return { availableEntity, moduleIssues, tools }
}

export async function readSessionContext(entity: Entity, session: Session, registry: ModuleRegistry, shared: ResolvedTool[], groups: ContextToolGroup[], regexMilliseconds?: number) {
  const { availableEntity, moduleIssues, tools } = availableSessionTools(entity, session, registry, shared)
  const replyRegex: ChatState['replyRegex'] = { rules: [], issue: null }
  try { replyRegex.rules = resolveRegexRules(availableEntity, session, registry) }
  catch (error) { replyRegex.issue = error instanceof Error ? error.message : '正则模块配置无效' }
  const entries = projectReferences(entity, session, registry).entries
  const messageEntries: Record<string, MessageEntry> = {}
  for (const entry of entries) if (entry.source.kind === 'message') messageEntries[entry.source.messageId] = entry as MessageEntry
  if (session.messages.some(({ id }) => !messageEntries[id])) throw new Error('消息上下文引用不存在')
  const preview = await previewContext(entity, session, registry, { kind: 'append' }, groups, true, regexMilliseconds)
    .catch((error: unknown): ContextPreview => ({ ok: false, error: error instanceof Error ? error.message : '上下文编译失败', items: [], order: [], bindings: [], variableErrors: [] }))
  return { moduleIssues, replyRegex, tools, entries, messageEntries, preview }
}
