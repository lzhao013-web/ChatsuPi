import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ActiveRun, ChatEvent, ChatMessage, Entity, MessageEntry, RunIntent, Session } from '../contracts/chat'
import type { ModelSettings } from '../contracts/model'
import type { OutputCarrierResponse, ToolApprovalMemory } from '../contracts/tools'
import { compileContext } from '../context/compile'
import { inputSourceIdentity } from '../context/input-preview'
import { describeWorldBookActivity } from '../context/world-book-activity'
import type { ModuleRegistry } from '../modules/registry'
import { executeOnce, formatRunLimit, type ExecuteInput } from '../pi/execute'
import { reportedCacheRead } from '../pi/cache-read'
import { assistantDisplay, requestFields, toPiMessages } from '../pi/messages'
import { requestMapper } from '../pi/request-mapping'
import type { ChatStore } from '../storage/chat-store'
import { StatusStore, type StatusTurn } from '../storage/status-store'
import { sessionStatus, settleStatus, statusBudget, statusTurn } from './status-panel'
import { resolveOperation } from './operations'
import { rememberReplyEdit } from './reply-versions'
import { sessionMemory } from './memory'
import { formatMemoryNotice, formatRestoreNotice, operationMemoryPlan } from './memory-sync'
import { MemoryStore } from '../storage/memory-store'
import { ToolStore } from '../storage/tool-store'
import { resolveTools, RunTools } from './tools'
import { resolveRegexRules } from '../regex/rules'
import { resolveSessionSettings, type GlobalConnection } from '../contracts/configuration'

export type PrepareModel = (settings: ModelSettings, connection: GlobalConnection, sessionId: string) => Pick<ExecuteInput, 'model' | 'streamFn' | 'options' | 'onFailure' | 'diagnosticKey'>
const failures = {
  provider: '供应商返回错误，请检查模型、输入形态、容量或接口设置。未自动重试。',
  execution: '执行失败，请检查网络和接入配置。未自动重试。',
  'unsupported-response': '未收到有效的最终回答。工具执行情况请检查调用记录。',
  'output-limit': '模型达到本次输出长度上限。若接口支持，请在全局模型配置中调高「最大输出 Token」。未自动重试。',
}
interface Running { memory: { id: string; write: boolean }[]; state: Omit<ActiveRun, 'awaitingApproval'>; controller: AbortController; done: Promise<void>; tools: RunTools }

export function appendMessage(session: Session, text: string, role: 'user' | 'assistant', author: Exclude<ChatMessage['author'], 'initial'>, runId: string | null, status: ChatMessage['status'] = 'complete', id: string = randomUUID()): ChatMessage {
  const message: ChatMessage = { id, text, author, edited: false, runId, status, createdAt: new Date().toISOString() }
  const entry: MessageEntry = { id: randomUUID(), source: { kind: 'message', messageId: message.id }, enabled: status === 'complete', mode: { kind: 'message', role } }
  session.messages.push(message); session.context.entries.push(entry)
  return message
}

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
    private readonly onReplySaved: (sessionId: string) => void,
  ) { this.status = new StatusStore(store.db) }
  list(): ActiveRun[] { return [...this.active.values()].map(({ state, tools }) => ({ ...state, awaitingApproval: tools.awaitingApproval })) }
  memoryOwner(id: string, writersOnly = false): string | null {
    for (const [sessionId, memory] of this.preparing) if (memory.some((book) => book.id === id && (!writersOnly || book.write))) return sessionId
    for (const [sessionId, run] of this.active) if (run.memory.some((book) => book.id === id && (!writersOnly || book.write))) return sessionId
    return null
  }
  isActive(sessionId: string): boolean { return this.active.has(sessionId) || this.preparing.has(sessionId) || this.statusRetries.has(sessionId) }
  settling(sessionId: string): string | undefined {
    const state = this.active.get(sessionId)?.state
    return state?.phase === 'settling' ? state.runId : this.statusRetries.get(sessionId)?.runId
  }
  assertMessageEditable(sessionId: string, messageId: string): void {
    const state = this.active.get(sessionId)?.state
    const statusRunId = this.settling(sessionId)
    if (statusRunId && this.store.session(sessionId).messages.some((message) => message.id === messageId && message.runId === statusRunId)) {
      throw new Error('请等待状态结算结束后再修改此回复')
    }
    if (state?.userMessageId === messageId) throw new Error('本次发送的用户消息在运行结束前不能修改、删除或调序')
    if (state?.result.kind === 'replace' && state.result.messageId === messageId) throw new Error('替换目标及其上下文引用在运行结束前不能修改、删除或调序')
    if (state?.result.kind === 'extend' && state.result.messageId === messageId) throw new Error('续写目标及其上下文引用在运行结束前不能修改、删除或调序')
  }
  assertCanInsert(sessionId: string): void {
    const kind = this.active.get(sessionId)?.state.result.kind
    if (kind === 'replace') throw new Error('替换运行结束前不能插入消息使替换目标离开聊天末尾')
    if (kind === 'extend') throw new Error('续写运行结束前不能插入消息使续写目标离开聊天末尾')
  }
  async start(entity: Entity, session: Session, intent: RunIntent): Promise<string> {
    if (this.closing) throw new Error('应用正在退出')
    if (this.isActive(session.id)) throw new Error('本会话已有活动运行或状态结算')
    const latest = this.store.runs(session.id)[0]
    const operation = resolveOperation(session, intent, latest)
    const global = this.store.configs.global()
    const resolved = resolveSessionSettings(global, session.settings)
    const memoryStore = new MemoryStore(this.store.db)
    const toolStore = new ToolStore(this.store.db)
    const memoryPlan = operationMemoryPlan(memoryStore, toolStore.calls(session.id), entity, session, this.registry, operation, latest)
    for (const bookId of memoryPlan.nextEntries.keys()) {
      const owner = this.memoryOwner(bookId, true)
      const name = memoryPlan.bookLabels.get(bookId)?.bookName ?? '记忆本'
      if (owner) throw new Error(`「${name}」正在被会话「${this.store.session(owner).title}」写入。请等待运行结束后再执行此操作`)
    }
    const panel = sessionStatus(this.status, this.registry.forSession(resolved.scope), entity, session, operation.result)
    if (panel?.view.current?.state === 'failed' && operation.result.kind !== 'replace') {
      throw new Error('请先重试或跳过上一条回复的状态结算')
    }
    const { registry, shared, books } = sessionMemory(memoryStore, this.registry, { ...resolved.scope, ...panel?.scope }, entity, session, memoryPlan.nextEntries)
    const runId = randomUUID()
    const user = intent.type === 'send' ? appendMessage(session, intent.text, 'user', 'user', runId) : null
    const targetId = operation.result.kind === 'replace' || operation.result.kind === 'extend' ? operation.result.messageId : null
    const replyId = targetId ?? (intent.type === 'retry' && latest.replyId && latest.outputMessageId === null ? latest.replyId : randomUUID())
    const afterMessageId = session.messages.at(-1)?.id ?? null
    const previous = session.messages.at(operation.result.kind === 'replace' ? -2 : -1)
    const statusUser = panel && operation.result.kind !== 'extend' && previous?.author === 'user' && session.context.entries.some((entry) =>
      entry.source.kind === 'message' && entry.source.messageId === previous.id && entry.enabled && entry.mode.kind === 'message' && entry.mode.role === 'user')
      ? previous.text : null
    const groups = toolStore.contextGroups(session.id)
    const allowTools = !('allowTools' in intent) || intent.allowTools !== false
    const resolvedTools = allowTools ? resolveTools(entity, session, registry, shared).filter((item) => item.info.enabled && !item.info.issue) : []
    const writeTool = resolvedTools.some((tool) => tool.info.instanceId === 'memory-router')
    const memory = books.filter((book) => book.active).map((book) => {
      const write = (writeTool && book.writable) || memoryPlan.nextEntries.has(book.id)
      const owner = write && this.memoryOwner(book.id, true)
      if (owner) throw new Error(`「${book.name}」正在被会话「${this.store.session(owner).title}」写入。请等待运行结束，或在当前会话将这本记忆设为只读`)
      return { id: book.id, write }
    })
    for (const bookId of memoryPlan.nextEntries.keys()) {
      if (!memory.some((item) => item.id === bookId)) memory.push({ id: bookId, write: true })
    }
    this.preparing.set(session.id, memory)
    const compiled = await compileContext(entity, session, registry, operation.result, groups, allowTools, global.operationTimeouts?.regex)
      .finally(() => { this.preparing.delete(session.id) })
    if (this.closing) throw new Error('应用正在退出')
    if (this.store.session(session.id).version !== session.version || this.store.entity(entity.id).revision !== entity.revision
      || this.store.configs.global().revision !== global.revision) throw new Error('编译期间会话或设置已更新，请重新生成')
    const regexRules = resolveRegexRules(entity, session, registry)
    const macroChanged = JSON.stringify(compiled.macroVariables) !== JSON.stringify(session.context.macroVariables ?? {})
    if (macroChanged) session.context.macroVariables = compiled.macroVariables
    const sessionChanged = user !== null || macroChanged
    const selectedWorldBooks = compiled.selectedResources?.flatMap(({ ids }) => ids.map((id) => {
      const book = global.worldBooks!.find((candidate) => candidate.id === id)!
      return { id, name: book.name }
    }))
    const prepared = this.prepare(resolved.model, resolved.connection, session.id)
    const messages = toPiMessages(compiled.outputCarrier?.messages ?? compiled.messages, prepared.model)
    const modules = this.registry.list()
    const tools = resolvedTools.map((item) => item.info)
    const mapRequest = requestMapper(compiled, inputSourceIdentity(session, entity, modules, null), tools, !!global.runBudget && Object.values(global.runBudget).some((value) => value !== undefined))
    this.store.transaction(() => {
      for (const [bookId, entries] of memoryPlan.nextEntries) memoryStore.restore(bookId, entries)
      if (sessionChanged) this.store.saveSession(session)
      this.store.beginRun(runId, session.id, operation, {
        ...operation, replyId, afterMessageId, entity, session: { ...session, version: session.version + (sessionChanged ? 1 : 0) },
        registeredModules: modules, resolvedGlobal: { revision: global.revision, model: resolved.model, userPersona: resolved.scope.userPersona, runBudget: global.runBudget,
          ...(selectedWorldBooks ? { worldBooks: selectedWorldBooks } : {}),
        }, compiled, tools, allowTools,
      }, replyId, afterMessageId)
    })
    const startNotice = formatMemoryNotice(operation.result.kind === 'replace' ? 'regenerate-start' : 'retry', memoryPlan)
    if (startNotice) this.emit({ type: 'memory.notice', sessionId: session.id, message: startNotice })
    const controller = new AbortController()
    const runTools = new RunTools(toolStore, session.id, runId, resolvedTools,
      () => this.emit({ type: 'tools', sessionId: session.id, runId }),
      (callId, pending) => this.emit({ type: 'tool.approval', sessionId: session.id, runId, callId, pending }),
      global.runBudget?.toolMilliseconds)
    const state: Running['state'] = {
      ...operation, regexRules, runId, replyId, sessionId: session.id, userMessageId: user?.id ?? null, text: '', thinking: '', phase: 'waiting', sequence: 0,
      worldBooks: describeWorldBookActivity(compiled, session, global.worldBooks ?? [], null),
    }
    const done = Promise.resolve().then(async () => {
      try {
        let sequence = 0, cacheReadReported = false
        let usage = { requests: 0, calls: 0, milliseconds: 0 }
        let carrierResponse: OutputCarrierResponse | undefined
        const publishProgress = () => this.emit({ type: 'progress', sessionId: session.id, runId, text: state.text, thinking: state.thinking, phase: state.phase, sequence: state.sequence })
        const result = await executeOnce({
          ...prepared, messages, signal: controller.signal, budget: global.runBudget,
          onUsage: panel ? (used) => { usage = used } : undefined,
          ...(resolved.connection.kind === 'chatgpt-subscription' ? { promptCacheSessionId: session.id } : {}),
          tools: runTools.tools(), beforeToolCall: runTools.beforeToolCall,
          ...(compiled.outputCarrier ? { outputCarrier: { tool: compiled.outputCarrier.tool, onResponse: (response: OutputCarrierResponse) => { carrierResponse = response } } } : {}),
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
              if (event.type === 'message_end') state.phase = event.message.content.some((block) => block.type === 'toolCall') ? 'tools' : 'waiting'
              publishProgress()
            }
            await runTools.event(event, requestDurationMs, cacheReadReported, event.type === 'message_end' ? carrierResponse : undefined)
            if (event.type === 'message_end') carrierResponse = undefined
          },
          options: { ...prepared.options, onProviderStreamEvent: (chunk, model) => {
            cacheReadReported = reportedCacheRead(model.api, chunk) ?? cacheReadReported
          }, onPayload: (payload, model) => {
            cacheReadReported = false
            this.store.snapshot(runId, ++sequence, requestFields(payload), mapRequest(payload, model, runTools.groups))
            return undefined
          } },
          // 实时界面按步骤展示，已完成步骤由 runTools.event 保存。
          onText: () => {},
        })
        runTools.settle()
        let finishNotice: string | null = null
        let pendingStatus: { turn: StatusTurn; budget: NonNullable<ExecuteInput['budget']> } | undefined
        this.store.transaction(() => {
          // 重新读取当前业务状态，保留流式期间用户对其他消息和设置的编辑。
          const current = this.store.session(session.id)
          let answerId: string | null = null
          let savedRunText = result.text
          if (operation.result.kind === 'replace') {
            if (result.status === 'succeeded') {
              const targetId = operation.result.messageId
              const target = current.messages.find((message) => message.id === targetId)!
              answerId = targetId
              rememberReplyEdit(target)
              target.text = result.text; target.status = 'complete'; target.runId = runId; target.edited = false
              this.store.saveSession(current)
              finishNotice = formatMemoryNotice('regenerate-done', memoryPlan)
            } else {
              const restored: { bookName: string; scope: 'session' | 'entity' }[] = []
              for (const [bookId, baseline] of memoryPlan.restoreEntries) {
                if (!memoryStore.has(bookId) || isDeepStrictEqual(memoryStore.load(bookId).entries, baseline)) continue
                memoryStore.restore(bookId, baseline)
                restored.push(memoryPlan.bookLabels.get(bookId) ?? { bookName: '记忆本', scope: 'session' })
              }
              if (restored.length) finishNotice = formatRestoreNotice(restored)
            }
          } else if (operation.result.kind === 'extend') {
            if (result.status === 'succeeded' && (result.text.length > 0 || result.stopReason === 'toolUse')) {
              const targetId = operation.result.messageId
              const target = current.messages.find((message) => message.id === targetId)!
              const combined = `${target.text}${result.text}`
              answerId = targetId
              savedRunText = combined
              if (target.author === 'model') {
                rememberReplyEdit(target)
                target.text = combined; target.status = 'complete'; target.runId = runId; target.edited = false
              } else {
                target.text = combined; target.edited = true
              }
              this.store.saveSession(current)
            }
          } else if (result.text || result.status === 'succeeded') {
            answerId = appendMessage(current, result.text, 'assistant', 'model', runId, result.status === 'succeeded' ? 'complete' : result.status, replyId).id
            this.store.saveSession(current)
          }
          if (panel && answerId && result.status === 'succeeded' && current.messages.some((message) => message.id === answerId && message.runId === runId)) {
            let turn = statusTurn(panel, statusUser, result.text, allowTools)
            if (turn.state === 'pending') {
              const budget = statusBudget(global.runBudget, usage)
              if (budget) pendingStatus = { turn, budget }
              else turn = { ...turn, state: 'failed', issue: '本轮运行预算不足，未发送状态结算请求。' }
            }
            this.status.save(runId, turn)
          }
          for (const group of runTools.groups) {
            group.beforeMessageId = answerId
            if (answerId) group.textInReply = true
            group.enabled = group.messages.every((message) => message.role !== 'toolResult' || !message.isError)
            toolStore.saveGroup(session.id, group)
          }
          this.store.finishRun(runId, result.status, savedRunText, result.status === 'failed' ? result.error === 'limit' ? formatRunLimit(result.limit)
            : result.error === 'output-limit' && resolved.model.maxTokens === null ? '模型达到服务端的输出长度上限。可缩短请求内容后重试。'
            : result.error === 'provider' ? result.hint ?? failures.provider : failures[result.error] : null, answerId)
        })
        if (pendingStatus) {
          state.phase = 'settling'
          publishProgress()
          this.emit({ type: 'status.changed', sessionId: session.id })
          await this.finishStatus(session.id, runId, pendingStatus.turn, prepared, controller.signal, pendingStatus.budget)
        }
        this.active.delete(session.id)
        if (finishNotice) this.emit({ type: 'memory.notice', sessionId: session.id, message: finishNotice })
        const replySaved = result.status === 'succeeded' && !!result.text.trim()
        this.emit({ type: 'finished', sessionId: session.id, runId, replySaved })
        if (replySaved) this.onReplySaved(session.id)
      } finally {
        runTools.settle()
        this.active.delete(session.id)
      }
    })
    this.active.set(session.id, { state, controller, done, tools: runTools, memory })
    void done.catch(this.onFatal)
    return runId
  }
  retryStatus(session: Session, runId: string): void {
    if (this.isActive(session.id)) throw new Error('请等待当前生成或结算结束')
    const entity = this.store.entity(session.entityId)
    const global = this.store.configs.global()
    const { model, connection, scope } = resolveSessionSettings(global, session.settings)
    const current = sessionStatus(this.status, this.registry.forSession(scope), entity, session)?.view
    if (current?.current?.runId !== runId || current.current.state !== 'failed') throw new Error('只能重试当前回复未完成的结算')
    const turn = this.status.selected([runId]).get(runId)!
    if (!turn.material) throw new Error('本轮没有可重新结算的素材，请跳过后手动调整')
    const writable = new Set(current.design.fields.filter((field) => field.model).map((field) => field.id))
    const protectedFields = [...new Set([...turn.protectedFields, ...turn.fields.filter((field) => !writable.has(field.id)).map((field) => field.id)])]
    if (!turn.fields.some((field) => field.model && !protectedFields.includes(field.id))) throw new Error('当前没有可由模型更新的字段，请跳过结算')
    const prepared = this.prepare(model, connection, session.id)
    const budget = statusBudget(global.runBudget, { requests: 0, calls: 0, milliseconds: 0 })!
    const controller = new AbortController()
    const pending = { ...turn, protectedFields, state: 'pending' as const, issue: undefined }
    this.status.save(runId, pending)
    const done = Promise.resolve().then(() => this.finishStatus(session.id, runId, pending, prepared, controller.signal, budget)).finally(() => {
      this.statusRetries.delete(session.id)
      this.emit({ type: 'status.changed', sessionId: session.id })
    })
    this.statusRetries.set(session.id, { runId, controller, done })
    void done.catch(this.onFatal)
  }
  private async finishStatus(sessionId: string, runId: string, turn: StatusTurn, prepared: ReturnType<PrepareModel>, signal: AbortSignal, budget: NonNullable<ExecuteInput['budget']>): Promise<void> {
    let sequence = this.status.lastRequest(runId)
    const finished = await settleStatus(turn, { ...prepared, signal, budget, options: { ...prepared.options, onPayload: (payload) => {
      const body = payload as Record<string, unknown>
      const locations = ['system', 'messages', 'systemInstruction', 'contents', 'input', 'tools'].filter((key) => key in body).map((key) => ({ path: [key] }))
      this.store.snapshot(runId, ++sequence, requestFields(payload), [{ id: 'status-settlement', kind: 'system', title: '状态结算', origin: '状态面板', locations }])
      return undefined
    } } })
    // 单独重试或停止结算也不能让已失效的结算覆盖其他回复版本。
    if (this.store.session(sessionId).messages.some((message) => message.runId === runId)) this.status.save(runId, finished)
  }
  approve(sessionId: string, runId: string, callId: string, allow: boolean, remember: ToolApprovalMemory, textEdits?: Record<string,string>): void {
    const run = this.active.get(sessionId)
    if (!run || run.state.runId !== runId || run.controller.signal.aborted) throw new Error('此运行不再接受授权')
    run.tools.approve(callId, allow, remember, textEdits)
  }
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
