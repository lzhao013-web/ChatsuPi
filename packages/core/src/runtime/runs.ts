import type { Handoff } from '../context/handoff'
import { activeInstance, speaker as sceneSpeaker, speakerSettings } from './scene-profile'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ActiveRun, ChatEvent, CompiledContext, Entity, RunIntent, RunProgress, Session, ToolApprovalCommand } from '../contracts/chat'
import { savedModelReply } from '../contracts/conversation'
import type { PrepareModel } from './chat-dependencies'
import type { ProcessingResume, SettlementInput } from '../contracts/processing-resume'
import type { OutputCarrierResponse } from '../contracts/tools'
import { appendMessage, prepareRunInput, resolvePanelModel } from './run-input'
import { panelResources, preparePlacements } from './panel-resources'
import { businessArguments } from '../pi/tool-turn'
import { planCompression } from './compression'
import { saveArchive } from '../context/archives'
import type { SelectTokenCounter } from '../context/token-count'
import { inputSourceIdentity } from '../context/input-preview'
import { describeWorldBookActivity } from '../context/world-book-activity'
import { ToolError, type ModuleRegistry } from '../modules/registry'
import { executeOnce, formatRunLimit, type ExecuteInput } from '../pi/execute'
import { reportedCacheRead } from '../pi/cache-read'
import { assistantDisplay, hasImageInput, imageInputIssue, requestFields, toPiMessages } from '../pi/messages'
import { requestMapper } from '../pi/request-mapping'
import type { ChatStore } from '../storage/chat-store'
import { createSnapshotPacker } from '../storage/run-snapshots'
import { StatusStore, type StatusTurn } from '../storage/status-store'
import { archiveStatusIssue, sessionStatus, settlementInput, stagePanelBatch, settleStatus, statusBudget, statusFinishIssue, statusTurn } from './status-panel'
import { DataTables } from '../storage/data-tables'
import { adoptTableChanges } from './table-turns'
import { publishReply, type ReplyWrite } from './publish-reply'
import { syncSceneVersion, type SceneVersion } from './scene-status'
import type { SceneMemberActions } from './scene-member-actions'
import { ProcessingTurn, previousFields, holdsDraft, splitAfter, emptyDetail } from './processing-turn'
import { selectMaterial } from './processing'
import { ProcessingStore } from '../storage/processing-store'
import { assembleContext } from '../context/compile'
import type { ExecutionResult } from '../pi/execute'
import { formatMemoryNotice, formatRestoreNotice, planMemorySync, runMemoryChanges } from './memory-sync'
import { writableMemoryBooks } from './memory'
import { MemoryStore } from '../storage/memory-store'
import { ToolStore } from '../storage/tool-store'
import { RunTools } from './tools'
import { ReplyRelations, resumeParent } from '../contracts/reply-relations'
import { resolveRegexRules } from '../regex/rules'
import { resolveSessionScope, resolveSessionSettings, type GlobalConnection } from '../contracts/configuration'
import { toolConnectionKey } from './tool-permissions'
import { vertexEndpoint } from '../contracts/model'

type SettlementTarget = Readonly<{ sessionId: string; replyId: string; runId: string }>

function permissionContext(entity: Entity, session: Session, connection: GlobalConnection, autoApproveAllTools: boolean) {
  const address = connection.vertex ? vertexEndpoint(connection.vertex) : connection.baseUrl ?? connection.kind
  const route = connection.proxyUrl ? `（经代理 ${connection.proxyUrl}）` : ''
  return { actorId: entity.id, actor: entity.name, direct: !session.scene, autoApproveAllTools,
    connection: `${connection.name} · ${address}${route}`, connectionKey: toolConnectionKey(connection) }
}

const failures = {
  provider: '供应商返回错误，请检查模型、输入形态、容量或接口设置。未自动重试。',
  execution: '执行失败，请检查网络和接入配置。未自动重试。',
  'unsupported-response': '未收到有效的最终回答。工具执行情况请检查调用记录。',
  'missing-reply': '模型未输出正文。',
  'output-limit': '模型达到本次输出长度上限。若接口支持，请在全局模型配置中调高「最大输出 Token」。未自动重试。',
}
interface Running { panels: readonly SettlementInput[]; resumePartialId?: string | null; memory: { id: string; write: boolean }[]; state: Omit<ActiveRun, 'awaitingApproval' | 'hasRunGrant' | 'processingStep'>; controller: AbortController; done: Promise<void>; tools: RunTools; turn?: ProcessingTurn }
export interface SpeakerSelection { speakerId: string; payloadJson?: string }

export class RunService {
  private readonly active = new Map<string, Running>()
  private readonly preparing = new Map<string, Running['memory']>()
  private closing = false
  private readonly statusRetries = new Map<string, { runId: string; controller: AbortController; done: Promise<void> }>()
  private readonly status: StatusStore
  constructor(
    private readonly store: ChatStore,
    private readonly registry: ModuleRegistry,
    private readonly prepare: PrepareModel,
    private readonly emit: (event: ChatEvent) => void,
    private readonly onFatal: () => void,
    private readonly onReplySaved: (sessionId: string, handoff?: Handoff) => void,
    private readonly memberActions: SceneMemberActions,
    private readonly readMessageImage: (id: string) => import('@earendil-works/pi-ai').ImageContent,
    private readonly fetchImage?: (url: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number | null) => void) => Promise<string>,
    private readonly selectTokenCounter?: SelectTokenCounter,
  ) { this.status = new StatusStore(store.db) }
  private readonly prepareRetained: PrepareModel = (model, connection, sessionId) => {
    const current = this.store.configs.global().connections.find(c => c.id === connection.id)
    if (!current || !isDeepStrictEqual({ ...current, name: connection.name }, connection)) throw new Error(`「${connection.name}」的连接设置已变更，未向原地址发送材料。`)
    return this.prepare(model, current, sessionId)
  }
  list(): ActiveRun[] {
    return [...this.active.values()].map(({ state, tools, controller, turn }) => {
      const step = turn?.detail.attempts.at(-1)
      return { ...state, processingStep: step?.state === 'running' ? step.name : undefined,
        ...tools.permissions.activity(controller.signal) }
    })
  }
  panelInputs(sessionId: string, runId: string) {
    const run = this.active.get(sessionId)
    return run?.state.runId === runId ? { speakerId: run.state.speakerId, panels: run.panels } : undefined
  }
  memoryOwner(id: string, writersOnly = false): string | null {
    for (const [sessionId, memory] of this.preparing) if (memory.some((book) => book.id === id && (!writersOnly || book.write))) return sessionId
    for (const [sessionId, run] of this.active) if (run.memory.some((book) => book.id === id && (!writersOnly || book.write))) return sessionId
    return null
  }
  isActive(sessionId: string): boolean { return this.active.has(sessionId) || this.preparing.has(sessionId) || this.statusRetries.has(sessionId) }
  settling(sessionId: string): string | undefined {
    const state = this.active.get(sessionId)?.state
    if (state?.phase === 'settling' || (state?.phase === 'attaching' && this.status.selected([state.runId]).get(state.runId)?.some(t => t.state === 'pending'))) return state.runId
    return this.statusRetries.get(sessionId)?.runId
  }
  assertMessageEditable(sessionId: string, messageId: string): void {
    const state = this.active.get(sessionId)?.state
    const statusRunId = this.settling(sessionId)
    if (statusRunId && this.store.session(sessionId).messages.some((message) => message.id === messageId && message.runId === statusRunId)) {
      throw new Error('请等待状态结算结束后再修改此回复')
    }
    if (this.active.get(sessionId)?.resumePartialId === messageId) throw new Error('断点续跑期间不能修改未完成的回复')
    if (state?.userMessageId === messageId) throw new Error('本次发送的用户消息在运行结束前不能修改、删除或调序')
    if (state?.result.kind === 'replace' && state.result.messageId === messageId) throw new Error('替换目标及其上下文引用在运行结束前不能修改、删除或调序')
    if (state?.result.kind === 'extend' && state.result.messageId === messageId) throw new Error('续写目标及其上下文引用在运行结束前不能修改、删除或调序')
  }
  assertCanInsert(sessionId: string): void {
    const active = this.active.get(sessionId)
    if (active?.resumePartialId) throw new Error('断点续跑期间不能在未完成的回复后插入消息')
    const kind = active?.state.result.kind
    if (kind === 'replace') throw new Error('替换运行结束前不能插入消息使替换目标离开聊天末尾')
    if (kind === 'extend') throw new Error('续写运行结束前不能插入消息使续写目标离开聊天末尾')
  }
  async start(entity: Entity, session: Session, intent: RunIntent, controller = new AbortController(), speakerSelection?: SpeakerSelection): Promise<string> {
    if (this.closing) throw new Error('应用正在退出')
    if (this.isActive(session.id)) throw new Error('本会话已有活动运行或状态结算')
    controller.signal.throwIfAborted()
    const runId = randomUUID(), memoryStore = new MemoryStore(this.store.db), toolStore = new ToolStore(this.store.db)
    const input = prepareRunInput(this.store, this.registry, entity, session, intent, runId)
    const { operation, latest, resolved, global, memoryPlan, panels, books, user, registry, allowTools, retained, plan, processingTrigger, processingUserId } = input
    if (panels.some(p => p.view.current?.state === 'failed') && operation.result.kind !== 'replace') {
      throw new Error('请先重试或跳过上一条回复的状态结算')
    }
    const targetId = operation.result.kind === 'replace' || operation.result.kind === 'extend' ? operation.result.messageId : null
    const replyId = targetId ?? retained?.partialId ?? (latest?.replyId && latest.outputMessageId === null && !session.messages.some(message => message.id === latest.replyId) ? latest.replyId : randomUUID())
    const afterMessageId = retained ? retained.anchor : session.messages.at(-1)?.id ?? null
    const previous = session.messages.at(input.compileTarget.kind === 'replace' ? -2 : -1)
    const statusUser = panels.length > 0 && operation.result.kind !== 'extend' && previous?.author === 'user' && !session.context.hiddenMessages?.includes(previous.id) && session.context.entries.some((entry) =>
      entry.source.kind === 'message' && entry.source.messageId === previous.id && entry.enabled && entry.mode.kind === 'message' && entry.mode.role === 'user')
      ? previous.text : null
    const resolvedTools = input.tools()
    const writers = new Set([...memoryPlan.nextEntries.keys(), ...memoryPlan.interruptedBaseline.keys(), ...writableMemoryBooks(books, resolvedTools)])
    const memory = [...new Set([...books.filter((book) => book.active).map((book) => book.id), ...writers])].map((id) => ({ id, write: writers.has(id) }))
    const label = (id: string) => {
      const book = books.find((book) => book.id === id)
      return book ? { bookName: book.name, scope: book.scope } : memoryPlan.labels.get(id)!
    }
    for (const id of writers) {
      const owner = this.memoryOwner(id, true)
      if (owner) throw new Error(`「${label(id).bookName}」正在被会话「${this.store.session(owner).title}」写入。请等待运行结束，或在当前会话将这本记忆设为只读`)
    }
    const restoreEntries = new Map(operation.result.kind === 'replace' ? [...writers].map((id) =>
      [id, memoryPlan.interruptedBaseline.get(id) ?? memoryStore.load(id).entries] as const) : [])
    const hasPre = !retained && plan.some(p => p.stage === 'before')
    const hold = holdsDraft(plan, processingTrigger)
    const verify = () => {
      controller.signal.throwIfAborted()
      if (this.closing) throw new Error('应用正在退出')
      if (this.store.sessionVersion(session.id) !== session.version || this.store.entity(entity.id).revision !== entity.revision
        || this.store.configs.global().revision !== global.revision) throw new Error('编译期间会话或设置已更新，请重新生成')
    }
    this.preparing.set(session.id, memory)
    let compiled: CompiledContext
    let compression: Awaited<ReturnType<typeof planCompression>>
    try {
      const preview = await input.compile(hasPre)
      verify()
      if (!preview.ok) throw new Error(preview.error)
      compiled = preview.value
      const skipAutoCompression = intent.type === 'retry' && intent.skipAutoCompression === true
      if (!skipAutoCompression && session.context.compression?.settings.mode === 'auto') {
        compression = await planCompression(session, entity, input, compiled, { automatic: true }, this.selectTokenCounter)
        verify()
      }
    } finally { this.preparing.delete(session.id) }
    const regexRules = resolveRegexRules(entity, session, registry)
    const macroVariablesBefore = session.context.macroVariables ?? {}
    const macroChanged = JSON.stringify(compiled.macroVariables) !== JSON.stringify(macroVariablesBefore)
    if (macroChanged) session.context.macroVariables = compiled.macroVariables
    const sessionChanged = user !== null || macroChanged
    const selectedWorldBooks = compiled.selectedResources?.flatMap(({ ids }) => ids.map((id) => {
      const book = global.worldBooks!.find((candidate) => candidate.id === id)!
      return { id, name: book.name }
    }))
    const prepared = this.prepare(resolved.model, resolved.connection, session.id)
    const { settlements } = input
    const panelModels = new Map([...settlements].map(([id, s]) => [id, s.profile.id !== resolved.profile.id ? this.prepare(s.model, s.connection, session.id) : prepared]))
    if (!prepared.model.input.includes('image') && compiled.messages.some(hasImageInput)) throw new Error(imageInputIssue)
    const attachments = compiled.messages.flatMap(m => m.images ?? [])
    const frames = panels.map(settlementInput)
    const toolPanel = panels.find(p => p.update?.mode === 'tool' && resolvedTools.some(t => t.info.instanceId === p.view.instanceId && t.resourceSlots))
    const inheritFrom = new Set(retained?.chain.map(run => run.id))
    const sourceRuns = new Set([runId, ...inheritFrom])
    const captureResources = () => {
      for (const frame of frames) if (frame.slots?.length) frame.candidates = panelResources(this.store, session, entity, frame, attachments, sourceRuns,
        operation.result.kind === 'replace' ? operation.result.messageId : undefined)
    }
    if (input.retainedProposals.length) {
      captureResources()
      for (const call of input.retainedProposals) stagePanelBatch(frames, businessArguments(call.args), call.tool?.instanceId)
    }
    const imageData = new Map([...new Set(attachments.map(i => i.assetId))].map(id => [id, this.readMessageImage(id)]))
    const data = new ProcessingStore(this.store.db)
    const previousFieldsUsed = previousFields(data, plan, compiled, session, entity)
    const modules = this.registry.list()
    const tools = resolvedTools.map((item) => item.info)
    const turn = plan.length || compression ? new ProcessingTurn(this.store, runId, hold, {
      trigger: processingTrigger, target: operation.result.kind, previous: previousFieldsUsed,
      detail: { ...emptyDetail(), attempts: input.before.map(step => ({ ...step, request: undefined, tokens: undefined })), main: { profile: `${resolved.profile.name} · ${resolved.profile.modelId}`, connection: resolved.connection.name } },
    }, this.prepareRetained, controller.signal, session.id, global.runBudget, detailOnly => this.emit({ type: 'processing.changed', sessionId: session.id, detailOnly })) : undefined
    this.store.transaction(() => {
      for (const [bookId, entries] of memoryPlan.nextEntries) memoryStore.restore(bookId, entries)
      if (sessionChanged) this.store.saveSession(session)
      this.store.beginRun(runId, session.id, operation, {
        ...operation, replyId, afterMessageId, macroVariablesBefore, entity, session: { ...session, version: session.version + (sessionChanged ? 1 : 0) },
        ...(turn && { processingUserId }), ...(retained && { resumePartialId: retained.partialId, continuedGroups: retained.groups.map(group => group.id) }), registeredModules: modules, resolvedGlobal: { revision: global.revision, model: resolved.model, userPersona: resolved.scope.userPersona, runBudget: global.runBudget,
          ...(selectedWorldBooks ? { worldBooks: selectedWorldBooks } : {}),
        }, compiled, tools, allowTools, speakerSelection,
      }, replyId, afterMessageId, entity.id)
    })
    this.emit({ type: 'history.changed', sessionId: session.id })
    const startNotice = retained ? null : formatMemoryNotice(operation.result.kind === 'replace' ? 'regenerate-start' : 'retry', memoryPlan)
    if (startNotice) this.emit({ type: 'memory.notice', sessionId: session.id, message: startNotice })
    const runTools: RunTools = new RunTools(toolStore, session.id, runId, resolvedTools,
      update => this.emit({ type: 'tools', sessionId: session.id, runId, update, ...runTools.permissions.activity(controller.signal) }),
      (callId, pending, approvalId) => this.emit({ type: 'tool.approval', sessionId: session.id, runId, callId, approvalId, pending }),
      { ...permissionContext(entity, session, resolved.connection, global.autoApproveAllTools), modelAcceptsImages: prepared.model.input.includes('image') },
      global.runBudget?.toolMilliseconds, attachments, this.fetchImage, user?.images, session.context.hiddenMessages)
    const state: Running['state'] = {
      ...operation, speakerId: entity.id, regexRules, runId, replyId, sessionId: session.id, userMessageId: user?.id ?? null, text: '', thinking: '', phase: 'waiting', sequence: 0,
      worldBooks: describeWorldBookActivity(compiled, session, global.worldBooks ?? [], null),
    }
    if (turn) { if (hasPre || compression) state.phase = 'preparing'; turn.save() }
    const done = Promise.resolve().then(async () => {
      try {
        let sequence = 0, cacheReadReported = false
        let usage = { requests: 0, calls: 0, milliseconds: 0 }
        let carrierResponse: OutputCarrierResponse | undefined
        let lastProgress: RunProgress | undefined
        const publishProgress = () => {
          const { text, thinking, phase, sequence } = state
          if (lastProgress?.sequence === sequence && lastProgress.phase === phase && lastProgress.text === text && lastProgress.thinking === thinking) return
          lastProgress = { text, thinking, phase, sequence }
          this.emit({ type: 'progress', sessionId: session.id, runId, ...lastProgress })
        }
        let processingError: string | null = null
        const main = async (): Promise<ExecutionResult> => {
          if (turn && compression) {
            try {
              turn.detail.attempts.push(compression.attempt)
              const result = await compression.run(turn.io)
              controller.signal.throwIfAborted()
              this.store.transaction(() => {
                const current = this.store.session(session.id, entity.id)
                if (current.version !== session.version + Number(sessionChanged) || this.store.configs.global().revision !== global.revision || this.store.entity(entity.id).revision !== entity.revision) throw new Error('压缩期间会话或设置已改变，请重试。')
                for (const archive of result.archives) saveArchive(current, archive)
                this.store.saveSession(current)
                this.store.freezeProcessedContext(runId, result.value)
              })
              compiled = result.value
              this.emit({ type: 'history.changed', sessionId: session.id })
            } catch (error) {
              processingError = error instanceof Error ? error.message : '压缩失败，尚未请求主模型。'
              if (compression.attempt.state !== 'failed') {
                compression.attempt.state = 'failed'; compression.attempt.note = processingError
              }
              if (controller.signal.aborted) {
                turn.save()
                return { status: 'cancelled', text: '' }
              }
              turn.save('compression', processingError)
              return { status: 'failed', error: 'execution', text: '' }
            }
          }
          if (turn && hasPre) {
            try {
              await turn.before(plan, compiled, session, processingUserId)
              controller.signal.throwIfAborted()
              const packed = assembleContext(entity, session, registry, input.compileTarget, input.groups, allowTools, compiled, registry.macroRuntime(compiled.macroVariables), input.attempt)
              if (!packed.ok) throw new Error(packed.error)
              this.store.transaction(() => {
                if (!isDeepStrictEqual(compiled.macroVariables, packed.value.macroVariables)) {
                  const current = this.store.session(session.id, entity.id)
                  if (!isDeepStrictEqual(current.context.macroVariables ?? {}, compiled.macroVariables)) throw new Error('宏变量在输入准备期间已改变，请重试')
                  current.context.macroVariables = packed.value.macroVariables; this.store.saveSession(current)
                }
                this.store.freezeProcessedContext(runId, packed.value)
              })
              compiled = packed.value
            } catch (error) {
              processingError = error instanceof Error ? error.message : '输入准备失败，主模型尚未收到请求。'
              return controller.signal.aborted ? { status: 'cancelled', text: '' } : { status: 'failed', error: 'execution', text: '' }
            }
          }
          const messages = toPiMessages(compiled.outputCarrier?.messages ?? compiled.messages, prepared.model, id => imageData.get(id)!)
          const packSnapshot = createSnapshotPacker()
          const mapRequest = requestMapper(compiled, inputSourceIdentity(session, entity, modules, null), tools, !!global.runBudget && Object.values(global.runBudget).some(v => v !== undefined))
          return executeOnce({
            ...prepared, messages, signal: controller.signal, budget: global.runBudget, requireReplyText: true, completedText: retained?.text,
            priorUsage: turn?.usage, onUsage: panels.length || turn ? used => { usage = used; if (turn) turn.io.usage = used } : undefined,
            ...(resolved.connection.kind === 'chatgpt-subscription' ? { promptCacheSessionId: session.id } : {}),
            tools: runTools.tools({
              proposePanelUpdate: toolPanel ? proposal => {
                captureResources()
                try { stagePanelBatch(frames, proposal, toolPanel.view.instanceId) }
                catch (error) { throw new ToolError(error instanceof Error ? error.message : '面板更新无效。') }
              } : undefined,
            }), beforeToolCall: runTools.beforeToolCall,
            ...(compiled.outputCarrier && { outputCarrier: { tool: compiled.outputCarrier.tool, onResponse: (response: OutputCarrierResponse) => { carrierResponse = response } } }),
            onRequestStart: () => {
              state.sequence++; state.phase = 'waiting'; state.text = ''; state.thinking = ''
              publishProgress()
            },
            onEvent: async (event, requestDurationMs) => {
              if ((event.type === 'message_update' || event.type === 'message_end') && event.message.role === 'assistant') {
                Object.assign(state, assistantDisplay(event.message))
                if (event.type === 'message_update') {
                  const kind = event.assistantMessageEvent.type
                  if (kind.startsWith('thinking_')) state.phase = 'thinking'
                  else if (kind.startsWith('text_')) state.phase = 'output'
                  else if (kind.startsWith('toolcall_')) state.phase = 'tools'
                }
                if (event.type === 'message_end') state.phase = event.message.content.some(block => block.type === 'toolCall') ? 'tools' : 'waiting'
                publishProgress()
              }
              await runTools.event(event, requestDurationMs, cacheReadReported, event.type === 'message_end' ? carrierResponse : undefined)
              if (event.type === 'message_end') carrierResponse = undefined
            },
            options: { ...prepared.options, onProviderStreamEvent: (chunk, model) => {
              cacheReadReported = reportedCacheRead(model.api, chunk) ?? cacheReadReported
            }, onPayload: async (payload, model) => {
              cacheReadReported = false
              const n = turn ? data.nextRequest(runId) : ++sequence
              const sources = mapRequest(payload, model, runTools.groups)
              // SDK 等待 onPayload 完成才发出请求。只移走纯计算，事务与通知仍按原顺序执行。
              const snapshot = await packSnapshot(requestFields(payload))
              this.store.snapshot(runId, n, snapshot, sources)
              turn?.recordMainRequest(n)
              this.emit({ type: 'history.changed', sessionId: session.id })
            } },
          })
        }
        let result = await main()
        runTools.settle()
        if (settlements.size && result.status === 'succeeded') captureResources()
        let resume: ProcessingResume | undefined
        let extras: ProcessingResume['steps'] = []
        if (turn && result.status === 'succeeded') {
          turn.detail.raw = result.text
          const steps = plan.filter(p => p.stage === 'after').map(p => ({ p, material: selectMaterial(p.step, compiled, session, processingUserId) }))
          const phases = splitAfter(steps, processingTrigger)
          extras = phases.extras
          if (steps.length) {
            const frozen: ProcessingResume = { steps, previous: previousFieldsUsed, trigger: processingTrigger, version: this.store.sessionVersion(session.id),
              panels: frames, statusUser, allowTools, mainModel: resolved.model, mainConnection: resolved.connection,
              settlementModels: Object.fromEntries([...settlements].map(([id, s]) => [id, { model: s.model, connection: s.connection }])) }
            resume = frozen
            this.store.transaction(() => { turn.persist(); turn.data.checkpoint(runId, frozen) })
            turn.notify(false)
            state.text = result.text; state.thinking = ''; state.phase = hold ? 'finalizing' : 'attaching'; publishProgress()
          }
          const failed = await turn.after(phases.drafting)
          const blocked = failed.find(a => a.routes.some(f => f.to === 'draft'))
          if (blocked) {
            processingError = `原答已保留，尚未采用。「${blocked.name}」：${blocked.note}`
            result = controller.signal.aborted ? { status: 'cancelled', text: '' } : { status: 'failed', text: '', error: 'execution' }
            turn.save('draft')
          } else result = { ...result, text: turn.finalize() }
        } else if (turn && hold && result.text) {
          turn.detail.raw = result.text; turn.save()
        }
        let finishNotice: string | null = null
        let advancedBy: string | undefined
        let pendingStatus: StatusTurn[] = []
        this.store.transaction(() => {
          // 重新读取当前业务状态，保留流式期间用户对其他消息和设置的编辑。
          const current = this.store.session(session.id,entity.id)
          let answerId: string | null = null
          let savedRunText = result.text
          if (result.status === 'succeeded' && (operation.result.kind !== 'extend' || result.text.length > 0 || result.stopReason === 'toolUse')) {
            answerId = replyId
            const saved = this.adoptReply(current, entity, { operation, runId, replyId, text: result.text,
              partialId: retained?.partialId ?? null, linkedGroups: retained?.groups ?? [], inheritFrom }, { frames, statusUser, allowTools })
            savedRunText = saved.text
            pendingStatus = saved.pending
            if (operation.result.kind === 'append' && current.scene && !current.scene.speakerPinned) advancedBy = entity.id
            finishNotice = [saved.tableNotice, operation.result.kind === 'replace' && formatMemoryNotice('regenerate-done', memoryPlan)].filter(Boolean).join('')
          } else if (result.status !== 'succeeded' && operation.result.kind === 'replace') {
            const restored: { bookName: string; scope: 'session' | 'entity' | 'scene' }[] = []
            for (const [bookId, baseline] of restoreEntries) {
              if (!memoryStore.has(bookId) || isDeepStrictEqual(memoryStore.load(bookId).entries, baseline)) continue
              memoryStore.restore(bookId, baseline)
              restored.push(label(bookId))
            }
            if (restored.length) finishNotice = formatRestoreNotice(restored)
          } else if (result.status !== 'succeeded' && operation.result.kind === 'append' && result.text && !hold && !retained?.partialId) {
            const reply = appendMessage(current, result.text, 'assistant', 'model', runId, result.status, replyId)
            reply.speaker = {id:entity.id,name:entity.name}; answerId = reply.id
            this.store.saveSession(current)
          }
          // 生成中删除定位消息时，等运行结束后才能判断卡片是否随之消失。
          const detached = operation.result.kind === 'append' && !answerId && !retained?.partialId
            && afterMessageId !== null && !current.messages.some(message => message.id === afterMessageId)
          if (detached) this.store.dismissRuns([runId])
          for (const group of runTools.groups) {
            group.beforeMessageId = answerId
            if (answerId || turn?.detail.raw !== undefined) group.textInReply = true
            group.enabled = !detached && group.messages.every((message) => message.role !== 'toolResult' || !message.isError)
            toolStore.saveGroup(session.id, group)
          }
          if (turn && result.status === 'succeeded') turn.persist()
          this.store.finishRun(runId, result.status, savedRunText, processingError ?? (result.status === 'failed' ? result.error === 'limit' ? formatRunLimit(result.limit)
            : result.error === 'output-limit' && resolved.model.maxTokens === null ? '模型达到服务端的输出长度上限。可缩短请求内容后重试。'
            : result.error === 'provider' ? result.hint ?? failures.provider
            : result.error === 'missing-reply' && runTools.groups.some(group => group.messages.some(message => message.role === 'toolResult' && !message.isError))
              ? '有工具已执行，但模型未输出正文。请查看调用记录。未自动重试。'
            : failures[result.error] : null), answerId)
        })
        if (turn && resume && result.status === 'succeeded') {
          state.phase = 'attaching'; state.text = ''; publishProgress(); turn.notify(false)
          if (extras.length) await turn.after(extras)
          const failed = turn.detail.attempts.some(a => a.stage === 'after' && a.state === 'failed')
          this.finishProcessing(turn, failed)
        }
        if (pendingStatus.length) {
          state.phase = 'settling'; publishProgress()
          await this.finishPanels({ sessionId: session.id, replyId, runId }, pendingStatus, id => panelModels.get(id)!, controller.signal, global.runBudget, turn?.usage ?? usage)
        }
        this.active.delete(session.id)
        try { this.memberActions.finish(session.id, advancedBy) }
        catch (error) {
          this.emit({ type: 'scene.turn.changed', sessionId: session.id, notice: `已批准的本场变更未生效：${error instanceof Error ? error.message : '请核对成员与会话设置。'}` })
        }
        if (finishNotice) this.emit({ type: 'memory.notice', sessionId: session.id, message: finishNotice })
        const replySaved = result.status === 'succeeded' && !!result.text.trim()
        this.emit({ type: 'finished', sessionId: session.id, runId, replySaved })
        if (replySaved) this.onReplySaved(session.id, controller.signal.aborted || this.closing ? undefined : input.handoff())
      } finally {
        runTools.settle()
        this.active.delete(session.id)
      }
    })
    this.active.set(session.id, { state, controller, done, tools: runTools, memory, turn, panels: frames, resumePartialId: retained?.partialId })
    void done.catch(this.onFatal)
    return runId
  }
  /** 两个入口都在各自的终态事务中采用回复。正文和同步面板一起生效，外部结算留到提交后。 */
  private adoptReply(current: Session, entity: Entity, change: ReplyWrite, settlement: {
    frames: readonly SettlementInput[]; statusUser: string | null; allowTools: boolean
  }) {
    const prior = change.operation.result.kind !== 'append' ? current.messages.find(m => m.id === change.replyId) : undefined
    const previousId = prior && savedModelReply(prior) ? prior.runId : undefined
    const previous = current.scene && previousId ? this.status.selected([previousId]).get(previousId) : undefined
    const registry = current.scene && settlement.frames.length ? this.registry.forGlobal(this.store.configs.global()) : this.registry
    const { reply, inherited } = publishReply(this.store, current, entity, change)
    const pending: StatusTurn[] = []
    if (savedModelReply(reply)) for (const frame of settlement.frames) {
      const turn = statusTurn(frame, settlement.statusUser, change.text, settlement.allowTools, reply.text)
      const old = previous?.find(item => item.instanceId === turn.instanceId && item.groupId === turn.groupId)
      this.savePanel(current, registry, reply.runId, turn, previousId && old ? { runId: previousId, turn: old } : undefined, inherited)
      if (turn.state === 'pending') pending.push(turn)
    }
    const tableNotice = adoptTableChanges(new DataTables(this.store.db), previousId, change)
    return { text: reply.text, pending, tableNotice }
  }
  private finishProcessing(turn: ProcessingTurn, failed: boolean) {
    this.store.transaction(() => {
      turn.persist(failed ? 'extra' : undefined)
      if (!failed) turn.data.checkpoint(turn.runId, null)
    })
    turn.notify(false)
  }
  wait(sessionId: string): Promise<void> | undefined { return this.active.get(sessionId)?.done }
  recoverProcessing(session: Session, runId: string, action: 'retry' | 'adopt'): void {
    if (this.isActive(session.id)) throw new Error('请等待当前处理结束')
    const relations = new ReplyRelations(session, this.store.executions(session.id))
    const run = relations.byId.get(runId), mode = run?.processing?.recovery
    if (!run?.replyId || !mode || (action === 'adopt' && mode !== 'draft')) throw new Error('这次应答没有对应的恢复操作')
    const data = new ProcessingStore(this.store.db), resume = data.resume(session.id, runId), detail = data.detail(session.id, runId)
    const speaker = this.store.session(session.id, run.speakerId), entity = sceneSpeaker(this.store, this.registry, speaker), replyId = run.replyId
    const { resumePartialId, continuedGroups } = run.trigger === 'resume' ? this.store.runInput(session.id, runId) as { resumePartialId: string | null; continuedGroups: string[] } : {}
    const checkTarget = () => {
      const current = this.store.session(session.id, entity.id)
      if (mode === 'draft' ? current.version !== resume.version || this.store.latestRun(session.id)?.id !== runId : !current.messages.some(m => m.id === replyId && m.runId === runId)) throw new Error('会话或采用的版本已经改变，不能将这次处理覆盖到当前回复。原答仍可在生成记录查看。')
      return current
    }
    checkTarget()
    const global = this.store.configs.global(), controller = new AbortController(), toolStore = new ToolStore(this.store.db)
    const notify = () => this.emit({ type: 'processing.changed', sessionId: session.id })
    const turn = new ProcessingTurn(this.store, runId, run.processing!.hold, { detail, previous: resume.previous, trigger: resume.trigger, target: run.result.kind }, this.prepareRetained, controller.signal, session.id, global.runBudget, notify)
    const state: Running['state'] = { ...run, speakerId: entity.id, regexRules: [], runId, replyId, userMessageId: null, text: detail.raw ?? '', thinking: '', sequence: 0, phase: mode === 'draft' ? 'finalizing' : 'attaching', worldBooks: [] }
    const tools = new RunTools(toolStore, session.id, runId, [], notify, notify,
      permissionContext(entity, speaker, resolveSessionSettings(global, speakerSettings(speaker)).connection, global.autoApproveAllTools))
    const target = { sessionId: session.id, replyId, runId }
    const panels = resume.panels ?? (resume.panel ? [resume.panel] : [])
    const done = Promise.resolve().then(async () => {
      let adopted = false
      try {
        const phases = splitAfter(resume.steps, resume.trigger)
        // 正文已采用时仍需补跑可能排在定稿之前的附加步骤。已成功的步骤不会再次请求。
        const pendingSteps = mode === 'extra' ? resume.steps : phases.drafting
        let failures = action === 'retry' ? await turn.after(pendingSteps) : []
        if (failures.some(a => a.routes.some(f => f.to === 'draft'))) { turn.save('draft'); return }
        let notice: string | null = null
        let pending: StatusTurn[] = []
        this.store.transaction(() => {
          const current = checkTarget()
          if (mode === 'draft') {
            if (run.result.kind === 'replace') {
              const previous = relations.saved.get(replyId), memory = new MemoryStore(this.store.db), calls = toolStore.calls(session.id)
              const changes = (id: string) => runMemoryChanges(calls, relations, id, entity, this.registry)
              const sync = planMemorySync(memory, previous ? changes(previous) : [], changes(runId))
              for (const [id, entries] of sync.nextEntries) { if (this.memoryOwner(id)) throw new Error('记忆本正在其他会话使用，请稍后采用'); memory.restore(id, entries) }
              notice = formatMemoryNotice('version', sync)
            }
            const text = turn.finalize(action === 'adopt')
            const linkedGroups = toolStore.groups(session.id).filter(g => g.runId === runId || continuedGroups?.includes(g.id))
            const parent = resumeParent(run)
            const inheritFrom = parent ? relations.resumedRunIds(parent) : new Set<string>()
            const saved = this.adoptReply(current, entity, { operation: run, runId, replyId, text, linkedGroups, inheritFrom, partialId: resumePartialId ?? null },
              { frames: panels, statusUser: resume.statusUser, allowTools: resume.allowTools })
            this.store.adoptProcessedReply(session.id, runId, saved.text, replyId)
            notice = [saved.tableNotice, notice].filter(Boolean).join('')
            pending = saved.pending
          }
          turn.persist(failures.length ? 'extra' : undefined)
          if (!failures.length && !(mode === 'draft' && action === 'retry' && phases.extras.length)) data.checkpoint(runId, null)
        })
        adopted = mode === 'draft'
        if (notice) this.emit({ type: 'memory.notice', sessionId: session.id, message: notice })
        if (adopted && action === 'retry' && phases.extras.length) {
          state.phase = 'attaching'; state.text = ''; notify()
          failures = await turn.after(phases.extras)
          this.finishProcessing(turn, failures.length > 0)
        }
        if (pending.length) {
          state.phase = 'settling'; notify()
          await this.finishPanels(target, pending, id => {
            const { model, connection } = resume.settlementModels?.[id] ?? resume.settlementModel ?? { model: resume.mainModel, connection: resume.mainConnection }
            return this.prepareRetained(model, connection, session.id)
          }, controller.signal, global.runBudget, turn.usage)
        }
      } catch (error) {
        const issue = error instanceof Error ? error.message : '无法采用处理结果'
        if (!adopted) turn.save(mode, issue)
        else if (state.phase === 'settling') {
          for (const item of this.status.selected([runId]).get(runId) ?? []) {
            if (item.state === 'pending') this.saveSettlement(target, item, statusFinishIssue(item, issue))
          }
        } else turn.save('extra', issue)
      } finally { this.active.delete(session.id); this.emit({ type: 'finished', sessionId: session.id, runId, replySaved: adopted }); if (adopted) this.onReplySaved(session.id) }
    })
    this.active.set(session.id, { state, tools, controller, done, memory: [], turn, panels }); notify(); void done.catch(this.onFatal)
  }
  retryStatus(session: Session, runId: string, instanceId?: string): void {
    if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
    const entity = sceneSpeaker(this.store, this.registry, session)
    const global = this.store.configs.global()
    const scope = resolveSessionScope(global, speakerSettings(session))
    const { panels } = sessionStatus(this.status, this.registry.forSession(scope), entity, session)
    const frame = panels.find(p => instanceId ? p.view.instanceId === instanceId : panels.length === 1)
    const current = frame?.view
    if (current?.current?.runId !== runId || current.current.state !== 'failed') throw new Error('只能重试当前回复未完成的结算')
    const turn = this.status.selected([runId]).get(runId)!.find(t => t.instanceId === current.instanceId)!
    if (!turn.material) throw new Error('本轮没有可重新结算的素材，请跳过后手动调整')
    const writable = new Set(current.design.fields.filter((field) => field.model).map((field) => field.id))
    const protectedFields = [...new Set([...turn.protectedFields, ...turn.fields.filter((field) => !writable.has(field.id)).map((field) => field.id)])]
    if (!turn.fields.some((field) => field.model && !protectedFields.includes(field.id))) throw new Error('当前没有可由模型更新的字段，请跳过结算')
    if (frame?.update?.mode !== 'external') throw new Error('当前使用工具调用，请跳过旧结算或改回外部调用。')
    const { model, connection } = resolvePanelModel(global, session, frame.update.model)
    const prepared = this.prepare(model, connection, session.id)
    const budget = statusBudget(global.runBudget, { requests: 0, calls: 0, milliseconds: 0 })!
    const controller = new AbortController()
    const optionKinds = turn.optionKinds?.filter(kind => frame.optionKinds.includes(kind))
    const slots = turn.slots?.filter(slot => frame.slots?.some(active => active.slot === slot.slot && active.type === slot.type))
    const candidates = turn.candidates?.filter(resource => slots?.some(slot => slot.type === resource.type))
    const pending: StatusTurn = { ...turn, ...archiveStatusIssue(current.current), protectedFields, optionKinds, slots, candidates, state: 'pending' }
    this.status.save(runId, pending)
    const target = { sessionId: session.id, replyId: current.current.messageId, runId }
    const done = Promise.resolve().then(() => this.finishStatus(target, pending, prepared, controller.signal, budget)).finally(() => {
      this.statusRetries.delete(session.id)
      this.emit({ type: 'status.changed', sessionId: session.id })
    })
    this.statusRetries.set(session.id, { runId, controller, done })
    void done.catch(this.onFatal)
  }
  /** 调用方在保存正文或完成外部调用的事务中提交，失败时不留下部分变更。 */
  private savePanel(session: Session, registry: ModuleRegistry, runId: string, turn: StatusTurn, previous?: SceneVersion, inherited?: ReadonlyMap<string, string>) {
    if (turn.state !== 'applied' && inherited && turn.candidates) {
      turn.candidates = turn.candidates.map(ref => ({ ...ref, resourceId: inherited.get(ref.resourceId) ?? ref.resourceId }))
    }
    const place = turn.state === 'applied' ? preparePlacements(new ToolStore(this.store.db), session.id, runId, turn, inherited) : undefined
    const sync = (next: StatusTurn) => syncSceneVersion(this.status, session, registry, previous, { runId, turn: next }, 'settle')
    if (place === null || !sync(turn)) {
      const issue = place === null ? '可投递资源已失效，面板更新未写入。' : '其他会话已修改同一场景字段，本次结算未写入。'
      const failed = previous?.runId === runId ? statusFinishIssue(previous.turn, issue)
        : { ...turn, values: turn.base, nextActions: undefined, placements: undefined, optionsIssue: issue }
      // 正文已经采用。即使整批提议被拒绝，仍要撤出旧版本未发生冲突的字段。
      if (previous && previous.runId !== runId && !sync(failed)) failed.optionsIssue = `${issue}场景状态未同步，请核对当前值。`
      this.status.save(runId, failed)
      return
    }
    place?.()
    this.status.save(runId, turn)
  }
  private async finishPanels(target: SettlementTarget, pending: StatusTurn[], model: (id: string) => ReturnType<PrepareModel>,
    signal: AbortSignal, limits: ExecuteInput['budget'], usage: Parameters<typeof statusBudget>[1]) {
    const { sessionId } = target
    const used = { ...usage }
    for (const item of pending) {
      const budget = statusBudget(limits, used)
      if (!budget || signal.aborted) {
        this.saveSettlement(target, item, statusFinishIssue(item, signal.aborted ? '回复后处理已停止' : '本轮运行预算不足，未发送回复后处理请求。'))
        continue
      }
      this.emit({ type: 'status.changed', sessionId })
      let prepared: ReturnType<PrepareModel>
      try { prepared = model(item.instanceId) }
      catch (error) {
        this.saveSettlement(target, item, statusFinishIssue(item, error instanceof Error ? error.message : '无法连接结算模型。'))
        continue
      }
      await this.finishStatus(target, item, prepared, signal, budget, cost => {
        used.requests += cost.requests; used.calls += cost.calls; used.milliseconds += cost.milliseconds
      })
    }
  }
  private async finishStatus(target: SettlementTarget, turn: StatusTurn, prepared: ReturnType<PrepareModel>, signal: AbortSignal, budget: NonNullable<ExecuteInput['budget']>, onUsage?: ExecuteInput['onUsage']): Promise<void> {
    const { runId } = target
    let sequence = this.status.lastRequest(runId)
    const finished = await settleStatus(turn, { ...prepared, signal, budget, onUsage, options: { ...prepared.options, onPayload: (payload) => {
      const body = payload as Record<string, unknown>
      const locations = ['system', 'messages', 'systemInstruction', 'contents', 'input', 'tools'].filter((key) => key in body).map((key) => ({ path: [key] }))
      this.store.snapshot(runId, ++sequence, requestFields(payload), [{ id: 'status-settlement', kind: 'system', title: `面板更新 · ${turn.label ? `${turn.label} · ` : ''}${prepared.model.id}`, origin: '状态面板', locations }])
      return undefined
    } } })
    this.saveSettlement(target, turn, finished)
  }
  private saveSettlement({ sessionId, replyId, runId }: SettlementTarget, turn: StatusTurn, finished: StatusTurn) {
    this.store.transaction(() => {
      const current = this.store.session(sessionId)
      const reply = current.messages.find(message => message.id === replyId)
      if (!reply || !savedModelReply(reply) || reply.runId !== runId) return
      const pending = this.status.selected([runId]).get(runId)?.find(item => item.instanceId === turn.instanceId)
      if (pending?.state !== 'pending' || pending.groupId !== turn.groupId) return
      const view = this.store.forMessage(current, replyId)
      const entity = sceneSpeaker(this.store, this.registry, view)
      const instance = entity.instances.find(item => item.instanceId === turn.instanceId)
      const scope = resolveSessionScope(this.store.configs.global(), speakerSettings(view))
      const registry = this.registry.forSession(scope)
      if (!instance || !activeInstance(view.context, instance) || registry.statusPanel(instance)?.group.id !== turn.groupId) {
        this.status.save(runId, statusFinishIssue(turn, '面板或字段组已改变，未应用本次结算。'))
        return
      }
      this.savePanel(view, registry, runId, finished, { runId, turn })
    })
  }
  approve(command: ToolApprovalCommand): void {
    const run = this.active.get(command.sessionId)
    if (!run || run.state.runId !== command.runId || run.controller.signal.aborted) throw new Error('此运行不再接受授权')
    run.tools.permissions.approve(command)
  }
  rules(sessionId: string) { return this.active.get(sessionId)?.tools.permissions.rules ?? [] }
  revokeRule(sessionId: string, id: string) { return this.active.get(sessionId)?.tools.permissions.revoke(id) ?? false }
  revoke(sessionId: string): void { this.active.get(sessionId)?.controller.abort() }
  stop(sessionId: string, runId: string): void {
    const running = this.active.get(sessionId)
    const retry = this.statusRetries.get(sessionId)
    if (running?.state.runId === runId) running.controller.abort()
    else if (retry?.runId === runId) retry.controller.abort()
    else throw new Error('指定运行当前未活动')
  }
  async shutdown(): Promise<void> {
    this.closing = true
    const runs = [...this.active.values(), ...this.statusRetries.values()]
    for (const run of runs) run.controller.abort()
    await Promise.all(runs.map((run) => run.done))
  }
}
