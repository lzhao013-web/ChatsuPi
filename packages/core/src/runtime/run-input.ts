import { DataTables } from '../storage/data-tables'
import { speakerSettings } from './scene-profile'
import { compressionStepId } from '../contracts/compression'
import { replyPublications } from './reply-publications'
import { resourceScope } from './resource-presentation'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ChatMessage, Entity, MessageEntry, RunIntent, Session } from '../contracts/chat'
import { resolveSessionSettings, type GlobalConfiguration } from '../contracts/configuration'
import { panelToolName } from '../contracts/status-panel'
import { assembleContext, previewContext, type AttemptContext } from '../context/compile'
import { ProcessingStore } from '../storage/processing-store'
import { IllustrationStore } from '../storage/illustrations'
import { checkpoint } from './checkpoint'
import { ReplyRelations } from '../contracts/reply-relations'
import { processingPlan, projectFields, selectMaterial } from './processing'
import type { ModuleRegistry } from '../modules/registry'
import type { ChatStore } from '../storage/chat-store'
import { MemoryStore } from '../storage/memory-store'
import { StatusStore } from '../storage/status-store'
import { ToolStore } from '../storage/tool-store'
import { sessionModules } from './session-modules'
import { operationMemoryPlan } from './memory-sync'
import { resolveOperation } from './operations'
import { versionToolGroups } from './reply-versions'
import type { Handoff } from '../context/handoff'
import { isEnabledMainTool, resolveTools, type MainTool } from '../context/tools'

export function appendMessage(session: Session, text: string, role: 'user' | 'assistant', author: Exclude<ChatMessage['author'], 'initial'>, runId: string | null, status: ChatMessage['status'] = 'complete', id: string = randomUUID()): ChatMessage {
  const message: ChatMessage = { id, text, author, edited: false, runId, status, createdAt: new Date().toISOString() }
  const entry: MessageEntry = { id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: status === 'complete', mode: { kind: 'message', role } }
  session.messages.push(message); session.context.entries.push(entry)
  return message
}

export function resolvePanelModel(global: GlobalConfiguration, session: Session, model: string | null) {
  if (model && !global.models.some(profile => profile.id === model)) throw new Error('状态面板指定的结算模型已不存在，请重新选择结算模型。')
  const settings = speakerSettings(session)
  return resolveSessionSettings(global, { ...settings, modelProfileId: model ?? settings.modelProfileId })
}

/** session 是本次读取的独立副本。预览和运行准备均不提交草稿或记忆变更。 */
export function prepareRunInput(store: ChatStore, base: ModuleRegistry, entity: Entity, session: Session, intent: RunIntent, runId: string | null) {
  const runs = store.executions(session.id)
  const relations = new ReplyRelations(session, runs)
  const latest = intent.type === 'retry' || intent.type === 'resume' ? relations.runs.at(-1) : undefined
  const operation = resolveOperation(session, intent, latest)
  const global = store.configs.global(), resolved = resolveSessionSettings(global, speakerSettings(session))
  const scoped = base.forSession(resolved.scope).forInstances(entity.instances)
  const tools = new ToolStore(store.db), memory = new MemoryStore(store.db)
  const calls = operation.result.kind === 'replace' || latest ? tools.calls(session.id) : []
  const savedGroups = tools.groups(session.id, session.scene && entity.id)
  const retained = intent.type === 'resume' && latest ? checkpoint(session, relations, latest, savedGroups, calls, store.dismissedRunIds(session.id)) : null
  if (intent.type === 'resume' && (!retained || retained.issue)) throw new Error(retained?.issue ?? '这次运行没有可继续的完整工具批次，请使用重试。')
  const groups = versionToolGroups(session, relations, savedGroups)
  const attempt = latest ? { excludedRuns: new Set(relations.runChain(latest, 'retry').map(run => run.id)), checkpoint: retained?.groups } satisfies AttemptContext : undefined
  const compileTarget = retained?.partialId ? { kind: 'replace' as const, messageId: retained.partialId } : operation.result
  const memoryPlan = operationMemoryPlan(memory, calls, entity, scoped, operation, relations)
  const user = intent.type === 'send' ? appendMessage(session, intent.text, 'user', 'user', runId) : null
  if (user && intent.type === 'send' && intent.imageIds?.length) user.images = intent.imageIds.map(assetId => ({ assetId, resourceId: randomUUID() }))
  const { panels, registry, shared, books } = sessionModules(memory, new StatusStore(store.db), scoped, entity, session, {
    tables: new DataTables(store.db), tableRun: {
      runId, prior: operation.result.kind === 'replace' ? relations.saved.get(operation.result.messageId) : undefined,
      resume: retained?.chain.map(r => r.id) ?? [],
      allowReply: operation.result.kind === 'append' || session.messages.at(-1)?.author === 'model',
    },
    processing: new ProcessingStore(store.db), replies: replyPublications(store, session.id, runs).filter(resourceScope(entity, session.context, session.messages)),
    illustrations: new IllustrationStore(store.db).resources(session.id), entities: () => store.entityCatalog().entities,
    target: compileTarget, memoryEntries: memoryPlan.nextEntries,
  })
  const origin = retained?.chain[0] ?? latest
  const plan = processingPlan(entity, session, registry, global)
  const processingTrigger = retained ? retained.chain[0].trigger : operation.trigger
  if (processingTrigger === 'resume') throw new Error('断点的原始运行已失效')
  const allowTools = !('allowTools' in intent) || intent.allowTools !== false
  const settlements = new Map(panels.flatMap(panel => allowTools && panel.update?.mode === 'external' && (panel.optionKinds.length || panel.slots?.length ||
    panel.view.design.fields.some(field => field.model && !panel.protectedFields.includes(field.id)))
    ? [[panel.view.instanceId, resolvePanelModel(global, session, panel.update.model)] as const] : []))
  const retainedProposals = allowTools && retained && panels.some(p => p.update?.mode === 'tool') ? calls.filter(call => call.status === 'succeeded' &&
    call.name === panelToolName && retained.chain.some(run => run.id === call.runId)) : []
  const processingUserId = user?.id ?? (plan.length && origin ? (store.runInput(session.id, origin.id) as { processingUserId?: string | null }).processingUserId
    ?? session.messages.find(m => m.author === 'user' && m.runId === origin.id)?.id : null) ?? null
  const before = retained && origin?.processing ? new ProcessingStore(store.db).detail(session.id, origin.id).attempts.filter(a => a.stage === 'before' && a.instanceId !== compressionStepId) : []
  // 编译系统指令、预览工具定义和执行调用共用本轮的同一组工具。
  let handoff: Handoff | undefined
  let enabledTools: MainTool[] | undefined
  const mainTools = () => enabledTools ??= allowTools ? resolveTools(entity, session, registry, shared, next => { handoff = next }).filter(isEnabledMainTool) : []
  return { latest, operation, global, resolved, memoryPlan, panels, settlements, retainedProposals, registry, books, user, groups, allowTools, attempt, retained, compileTarget, plan, processingTrigger, processingUserId, before,
    tools: mainTools, handoff: () => handoff,
    compile: async (deferCarrier = false) => {
      const preview = await previewContext(entity, session, registry, compileTarget, groups, allowTools, global.operationTimeouts?.regex, {
        mainTools, deferCarrier: deferCarrier || before.length > 0, attempt,
      })
      if (!preview.ok || !before.length) return preview
      for (const step of before) {
        if (step.state !== 'done' || !step.outputs) continue
        const p = plan.find(p => p.stage === 'before' && p.id === step.instanceId)
        const material = p && selectMaterial(p.step, preview.value, session, processingUserId)
        if (!p || !material || !isDeepStrictEqual(p.step.outputs, step.routes) || step.routes.some(f => f.to === 'user' && !material.user || f.to === 'history' && !material.history.length)) {
          return { ok: false as const, error: '发送前处理的输出或位置已改变，不能从断点继续。请使用重试。' }
        }
        // 只复用已完成的处理结果，不在断点续跑时重新请求处理模型。
        projectFields(preview.value, p, material, { ...step, changes: [] }, step.outputs)
      }
      return assembleContext(entity, session, registry, compileTarget, groups, allowTools, preview.value, registry.macroRuntime(preview.value.macroVariables), attempt)
    },
  }
}
