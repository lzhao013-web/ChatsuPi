import { assembleContext, compileContext } from '../context/compile'
import type { Entity, Session } from '../contracts/chat'
import { resolveSessionSettings, type GlobalConfiguration } from '../contracts/configuration'
import { flowNodes, type FlowTrial, type FlowTrialProgress, type ProcessingDetail } from '../contracts/processing'
import { ModuleRegistry } from '../modules/registry'
import { executeOnce, formatRunLimit } from '../pi/execute'
import { toPiMessages } from '../pi/messages'
import { draftText, freezeNode, selectMaterial, usedBudget, type ProcessingIO, type Work } from './processing'
import { emptyDetail, processAfter, processBefore, splitAfter } from './processing-turn'
import { appendMessage } from './run-input'

/** 试运行只有手填样本和步骤配置，不接入会话存储、实体模块、工具或结果投递。 */
export async function trialFlow(input: FlowTrial, global: GlobalConfiguration, io: ProcessingIO, progress?: (update: FlowTrialProgress) => void): Promise<ProcessingDetail> {
  const entity: Entity = { id: io.sessionId, name: '试运行', revision: 1, instances: [] }
  const session: Session = { id: io.sessionId, entityId: entity.id, title: entity.name, version: 1, messages: [],
    settings: { modelProfileId: input.modelId, userPersonaId: null, workspaceDirectory: null },
    context: { entries: [], includedInstances: [], instanceStates: {}, variableOverrides: {}, disabledTools: [] } }
  const registry = new ModuleRegistry()
  const plan = flowNodes(input.flow).filter(n => n.enabled).map(node => {
    const needsSample = !!(node.step.modules.length || node.step.contentInputs?.length)
    const sample = input.materials[node.id]
    if (needsSample && node.step.triggers.includes('send') && !sample?.trim()) throw new Error(`请填写「${node.name}」的模拟资料。`)
    return freezeNode({ ...node, sources: needsSample ? [{ label: '模拟模块与公开资料', result: sample ? { kind: 'text', value: sample } : { issue: '没有模拟资料' } }] : [] }, global, session.settings)
  })
  const { profile, model, connection } = resolveSessionSettings(global, session.settings)
  const detail = emptyDetail()
  io.changed = () => {
    const attempt = detail.attempts.at(-1)
    if (attempt) progress?.({ attempt })
  }
  const work: Work = { detail, trigger: 'send', target: 'append', previous: {} }
  for (const line of input.history) appendMessage(session, line, 'user', 'user', null)
  const user = appendMessage(session, input.sample, 'user', 'user', null)
  const context = await compileContext(entity, session, registry, { kind: 'append' }, [], false)
  if (await processBefore(plan, context, session, user.id, work, io)) return detail
  const compiled = assembleContext(entity, session, registry, { kind: 'append' }, [], false, context, registry.macroRuntime())
  if (!compiled.ok) throw new Error(compiled.error)
  io.signal.throwIfAborted()
  const prepared = io.prepare(model, connection, io.sessionId)
  detail.main = { profile: profile.name, connection: connection.name }
  progress?.({ main: detail.main })
  const started = performance.now()
  const result = await executeOnce({ ...prepared, signal: io.signal, messages: toPiMessages(compiled.value.messages, prepared.model),
    budget: io.budget, priorUsage: usedBudget(io), onUsage: usage => { io.usage = usage }, onEvent: () => {} })
  if (result.status !== 'succeeded') throw new Error(result.status === 'cancelled' ? '试运行已停止' : result.error === 'limit' ? formatRunLimit(result.limit) : '主模型未完成应答')
  detail.main.milliseconds = Math.round(performance.now() - started)
  detail.raw = result.text
  progress?.({ main: detail.main, raw: detail.raw })
  const steps = plan.filter(p => p.stage === 'after').map(p => ({ p, material: selectMaterial(p.step, compiled.value, session, user.id) }))
  const { drafting, extras } = splitAfter(steps, work.trigger)
  const failures = await processAfter(drafting, work, io)
  if (failures.some(a => a.routes.some(f => f.to === 'draft')) || io.signal.aborted) return detail
  detail.final = draftText(detail)
  await processAfter(extras, work, io)
  return detail
}
