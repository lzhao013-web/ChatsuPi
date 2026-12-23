import { sceneMember } from '@chatsupi/core/chat-contracts'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod'
import type { ChatMessage, Entity, Session } from '@chatsupi/core/chat-contracts'
import type { ChatStore } from '@chatsupi/core/chat-store'
import type { ModuleRegistry } from '@chatsupi/core/modules'
import { resolveCharacterDefinition } from '@chatsupi/core/context'
import { processRegex } from '@chatsupi/core/regex'
import { resolveRegexRules } from '@chatsupi/core/regex-rules'
import { listVoices, cloneMiniMax } from './voices'
import { selectedSpeechPreset, speechConnection, newSpeechPreset, type VoiceQuery, speechModeMatches, voiceMatches, type SpeechConnection, type RemoteVoice, type SpeechPreset, activeSpeech, isDrama3Model, speechMessage, speechModuleConfig, speechReferenceSchema, speechTextSchema,
  speechVersion, type SpeechDirectionDiagnostic, type SpeechDirectionResult, type SpeechEvent, type SpeechGenerateOptions, type SpeechJob, type SpeechReference, type SpeechSpeakerIds, type SpeechState, type SpeechTarget, type VoicePreset } from '@chatsupi/core/speech'
import type { SpeechStore } from '@chatsupi/core/speech-store'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { extractDialogue, speechPassages, speechVisibleText } from './dialogue-text'
import { SpeechOutcomeUnknown, SpeechRejected } from './http'
import type { SpeechDraft, SpeechPreview } from '@chatsupi/core/speech'
import type { SpeechDirectionMaterial, SpeechDirector } from './direction'
import { synthesizeCloudTurns, synthesizeSpeechTurns, waveDuration } from './audio'
import { KeyedConcurrencyLimiter } from '../concurrency'
import { isPrivateUrl } from '../model-proxy'

import { directorCast, planSpeakerTurns, speechCast } from './cast'

const cloudSpeechConcurrency = 3

function speechPool(config: SpeechConnection): { key: string; limit: number } {
  if (config.provider === 'local' || config.provider === 'sovits' || (config.provider === 'compatible' && isPrivateUrl(config.baseUrl))) {
    return { key: `local:${config.baseUrl}`, limit: 1 }
  }
  return { key: `cloud:${config.provider}:${config.baseUrl}`, limit: cloudSpeechConcurrency }
}

type Target = { session: Session; entity: Entity; message: ChatMessage }
type JobOwner = {
  owner: { entityId: string; instanceId: string }; sessionId: string; job: SpeechJob; sourceText: string; controller: AbortController
  retry?: { draft: SpeechDraft; presetId: string; provider: SpeechConnection['provider']; baseUrl: string }
}
type DirectionInput = { session: Pick<Session, 'id' | 'settings'>; global: GlobalConfiguration; material: Omit<SpeechDirectionMaterial, 'cast'> }
type SpeechTurn = { voice: VoicePreset; text: string }
type SynthesisRequest = { config: SpeechConnection; key: string; cast: ReturnType<typeof speechCast>; voices: VoicePreset[]; text: string; autoPlayPresetId?: string; continuePerformance: boolean; direction?: DirectionInput; turns?: SpeechTurn[] }

export class SpeechService {
  private readonly jobs = new Map<string, JobOwner>()
  private readonly manualDirections = new Map<string, { sessionId: string; controller: AbortController }>()
  private readonly voiceRequests = new Map<string, AbortController>()
  private readonly limiter = new KeyedConcurrencyLimiter()
  private readonly activeTasks = new Set<Promise<void>>()
  private readonly stopping = new AbortController()

  constructor(private readonly store: SpeechStore, private readonly chat: ChatStore, private readonly registry: ModuleRegistry,
    private readonly director: SpeechDirector, private readonly changed: (event: SpeechEvent) => void,
    private readonly serviceKey: (config: SpeechConnection) => string,
    private readonly speechTimeout?: () => number | undefined) {}

  private runWithPool<T>(config: SpeechConnection, signal: AbortSignal, work: (effectiveSignal: AbortSignal) => Promise<T>, onAcquire?: () => void): Promise<T> {
    const pool = speechPool(config)
    return this.limiter.run(pool.key, pool.limit, signal, () => {
      onAcquire?.()
      // 拿到后端执行槽位后再开始语音超时计时，避免本地串行排队触发误超时。
      const milliseconds = this.speechTimeout?.()
      const timeout = milliseconds === undefined ? undefined : AbortSignal.timeout(milliseconds)
      const effective = timeout ? AbortSignal.any([signal, timeout]) : signal
      return work(effective).catch((error: unknown) => {
        if (timeout?.aborted && !signal.aborted && !(error instanceof SpeechRejected)) {
          const detail = error instanceof SpeechOutcomeUnknown ? error.message : ''
          throw new SpeechOutcomeUnknown(`语音请求达到 ${milliseconds! / 1000} 秒超时上限。${detail}`)
        }
        throw error
      })
    })
  }

  private async voiceRequest<T>(id: string, config: SpeechConnection, work: (signal: AbortSignal, key: string, proxyUrl?: string) => Promise<T>) {
    if (this.voiceRequests.has(id)) throw new Error('此音色请求已在进行。')
    const key = this.key(config), proxy = this.chat.configs.global().webProxyUrl
    const controller = new AbortController()
    this.voiceRequests.set(id, controller)
    try {
      return await this.runWithPool(config, AbortSignal.any([controller.signal, this.stopping.signal]), signal => work(signal, key, proxy))
    } finally { this.voiceRequests.delete(id) }
  }
  cancelVoiceRequest(id: string) { this.voiceRequests.get(id)?.abort() }

  listVoices(id: string, preset: SpeechPreset, query: VoiceQuery) {
    const config = speechConnection(preset)
    if (!config) throw new Error('请先补齐语音预设。')
    return this.voiceRequest(id, config, (signal, key, proxyUrl) => listVoices(config, query, { signal, key, proxyUrl }))
  }

  cloneMiniMax(id: string, { referenceId, voiceId }: { referenceId: string; voiceId: string }) {
    const wav = this.store.reference(referenceId)
    if (!wav || waveDuration(wav, true) < 10) throw new Error('请提供 10 至 30 秒的参考录音。')
    const config = speechConnection(newSpeechPreset('minimax'))!
    let started = false
    return this.voiceRequest(id, config, (signal, key, proxyUrl) => {
      started = true
      return cloneMiniMax(wav, voiceId, { signal, key, proxyUrl })
    }).catch((error: unknown) => {
      if (!started && error instanceof Error && error.name === 'AbortError') throw new Error('已取消排队，未上传录音或提交复刻。')
      throw error
    })
  }

  audition(id: string, service: SpeechPreset, voice: RemoteVoice) {
    const config = speechConnection(service)
    if (!config || config.provider === 'local' || !voiceMatches(voice, config)) throw new Error('请先选择此音色对应的语音服务。')
    return this.voiceRequest(id, config, async (signal, key, proxy) => {
      const wav = await synthesizeCloudTurns(config, [{ voiceId: voice.voiceId, voice, text: '你好，这是我的声音。' }], key, signal, proxy)
      return new Uint8Array(wav)
    })
  }

  private key(config: SpeechConnection) {
    return config.provider === 'local' || config.provider === 'sovits' ? '' : this.serviceKey(config)
  }

  importReference(name: unknown, bytes: unknown): SpeechReference {
    if (typeof name !== 'string' || name !== basename(name) || !/\.(wav|mp3)$/iu.test(name) || !(bytes instanceof ArrayBuffer)) {
      throw new Error('请选择本地 MP3 或 WAV 参考音频。')
    }
    const reference = speechReferenceSchema.parse({ id: randomUUID(), name }), wav = Buffer.from(bytes)
    waveDuration(wav, true)
    this.store.saveReference(reference.id, wav)
    return reference
  }

  state(sessionId: string): SpeechState {
    const messages = new Set(this.chat.session(sessionId).messages.map(({ id }) => id))
    return { clips: this.store.list(sessionId), jobs: [...this.jobs.values()]
      .filter((entry) => entry.sessionId === sessionId && messages.has(entry.job.messageId)).map(({ job }) => job) }
  }

  async preview(target: SpeechTarget): Promise<SpeechPreview> {
    const owner = this.checkedTarget(target)
    const global = this.chat.configs.global(), preset = this.preset(owner, global), config = speechConnection(preset)
    const speakers = this.cast(owner)
    const voices = config ? (global.voiceLibrary ?? []).filter(v => voiceMatches(v.remote, config))
      .map(v => ({ id: v.id, name: v.name, issue: this.voiceIssue(v) })) : []
    const failed = this.jobFor(owner)
    const saved = failed?.job.phase === 'failed' && failed.owner.entityId === owner.entity.id && failed.owner.instanceId === target.instanceId
      && failed.sourceText === owner.message.text ? failed.retry : undefined
    const retry = saved && saved.presetId === preset?.id && saved.provider === config?.provider && saved.baseUrl === config.baseUrl ? saved.draft : undefined
    const result = { preset, speakers, voices, retry, uncertain: failed?.job.phase === 'failed' ? failed.job.uncertain : undefined }
    if (retry?.options.voiceIds) {
      const ids = new Set(speakers.map(s => s.id))
      const voiceIds = Object.fromEntries(Object.entries(retry.options.voiceIds).filter(([id]) => ids.has(id)))
      result.retry = { text: retry.text, options: { ...retry.options, voiceIds } }
    }
    try { return { ...result, ...speechPassages(await this.displayText(owner, global), owner.message.author === 'model') } }
    catch (error) { return { ...result, text: '', fullText: '', issue: error instanceof Error ? error.message : '无法提取台词。' } }
  }

  async direct(target: SpeechTarget, text: string, requestId: string, modelProfileId?: string): Promise<SpeechDirectionResult> {
    const owner = this.checkedTarget(target)
    const global = this.chat.configs.global()
    if (this.manualDirections.has(requestId)) throw new Error('此表演指导请求已在进行。')
    const controller = new AbortController()
    this.manualDirections.set(requestId, { sessionId: owner.session.id, controller })
    try {
      const displayed = await this.displayText(owner, global)
      const { session, material } = this.directionInput(owner, global, displayed)
      return await this.director(session, global, { ...material, cast: directorCast(this.cast(owner)) }, text,
        AbortSignal.any([controller.signal, this.stopping.signal]), modelProfileId)
    } finally { this.manualDirections.delete(requestId) }
  }

  generate(target: SpeechTarget, text: string, options: SpeechGenerateOptions): void {
    this.enqueue(this.checkedTarget(target), { text, options })
  }

  synthesizeForTool(config: SpeechConnection, voice: VoicePreset, text: string, signal: AbortSignal) {
    const key = this.key(config)
    return this.synthesize(config, key, [{ voice, text }], AbortSignal.any([signal, this.stopping.signal]))
  }

  async afterReply(sessionId: string, runId: string): Promise<void> {
    const selected = this.chat.session(sessionId)
    const reply = selected.messages.find(m => m.runId === runId && speechMessage(m))
    if (!reply) return
    const session = this.chat.forMessage(selected,reply.id), mode = session.settings.speech
    if (!mode || this.chat.replyCalledTool(session, runId, 'generate_speech')) return
    const global = this.chat.configs.global()
    const message = session.messages.find((item) => item.runId === runId && speechMessage(item))
    if (!message) return
    const entity = sceneMember(this.chat.entity(session.entityId), session.scene?.options)
    const owner = { session, entity, message }
    const instance = activeSpeech(entity, session)
    if (instance?.instanceId !== mode.instanceId) return
    try {
      const preset = this.preset(owner, global)
      if (!speechModeMatches(mode, instance.instanceId, preset)) return
      const displayed = await this.displayText(owner, global), modelReply = message.author === 'model'
      if (this.stopping.signal.aborted || !this.chat.session(session.id).messages.some(({ id, runId: selectedRun }) => id === message.id && selectedRun === runId)) return
      const text = extractDialogue(displayed, modelReply)
      if (!text) return
      const checked = speechTextSchema.safeParse(text)
      if (!checked.success) throw new Error('请填写待朗读的台词，每次最多 4000 字符。')
      if (this.jobFor(owner)) return
      this.enqueue(owner, { text: checked.data, options: { continuePerformance: false } }, { autoPlayPresetId: mode.mode === 'play' ? preset.id : undefined,
        direction: mode.direct && (preset.provider === 'local' || this.cast(owner).length > 1) ? this.directionInput(owner, global, displayed) : undefined }, global)
    } catch (error) {
      if (this.jobFor(owner)) return
      const job = this.newJob(owner, 'automatic')
      this.fail(job, error)
    }
  }

  cancel(sessionId: string, id: string): void {
    const direction = this.manualDirections.get(id)
    if (direction?.sessionId === sessionId) { direction.controller.abort(); return }
    const entry = this.jobs.get(id)
    if (entry?.sessionId !== sessionId) return
    entry.controller.abort()
    this.jobs.delete(id)
    this.changed({ sessionId })
  }

  discardMissing(sessionId: string): void {
    if (!this.jobs.size) return
    const remaining = new Set(this.chat.session(sessionId).messages.map(message => message.id))
    for (const { sessionId: ownerId, job } of this.jobs.values()) {
      if (ownerId === sessionId && !remaining.has(job.messageId)) this.cancel(sessionId, job.id)
    }
  }

  discard(sessionId: string, messageId?: string): void {
    if (messageId === undefined) {
      for (const direction of this.manualDirections.values()) if (direction.sessionId === sessionId) direction.controller.abort()
    }
    for (const { sessionId: ownerId, job } of this.jobs.values()) {
      if (ownerId === sessionId && (messageId === undefined || messageId === job.messageId)) this.cancel(sessionId, job.id)
    }
  }

  remove(sessionId: string, clipId: string): void {
    this.store.remove(sessionId, clipId)
    this.changed({ sessionId, resultsChanged: true })
  }

  async shutdown(): Promise<void> {
    this.stopping.abort()
    for (const entry of this.jobs.values()) entry.controller.abort()
    for (const controller of this.voiceRequests.values()) controller.abort()
    for (const { controller } of this.manualDirections.values()) controller.abort()
    await Promise.allSettled([...this.activeTasks])
  }

  private checkedTarget(target: SpeechTarget): Target {
    const session = this.chat.forMessage(this.chat.session(target.sessionId),target.messageId), entity = sceneMember(this.chat.entity(session.entityId), session.scene?.options)
    const message = session.messages.find(({ id }) => target.messageId === id)
    if (session.version !== target.version || entity.revision !== target.entityRevision || this.chat.configs.global().revision !== target.globalRevision) {
      throw new Error('消息或语音设置已变化，请重新打开语音面板。')
    }
    if (activeSpeech(entity, session)?.instanceId !== target.instanceId) throw new Error('当前会话未启用此角色语音模块。')
    if (!message || !speechMessage(message)) throw new Error('只有已完成的角色开场白和回复可以生成语音。')
    return { session, entity, message }
  }

  private async displayText({ session, entity, message }: Target, global: GlobalConfiguration): Promise<string> {
    let text = message.text
    if (message.author === 'model') {
      const available = { ...entity, instances: entity.instances.filter((instance) => !this.registry.configurationIssue(instance)) }
      const rules = resolveRegexRules(available, session, this.registry).filter((rule) => rule.enabled && rule.target !== 'context')
      if (rules.length) {
        const depth = session.messages.length - session.messages.indexOf(message) - 1
        const [result] = await processRegex({ scope: 'display', rules, items: [{ id: message.id, text, depth }] }, global.operationTimeouts?.regex)
        if (result.error) throw new Error(`无法从显示正文提取台词：${result.error}`)
        text = result.text
      }
    }
    return text
  }

  private directionInput({ session, entity, message }: Target, global: GlobalConfiguration, displayed: string): DirectionInput {
    const userPersona = global.personas.find(({ id }) => id === session.settings.userPersonaId) ?? null
    const registry = this.registry.forSession({ userPersona, workspaceDirectory: null, characterProfiles: global.characterProfiles, randomSources: global.randomSources })
    return { session: { id: session.id, settings: session.settings }, global, material: {
      reply: speechVisibleText(displayed, message.author === 'model'),
      characterDefinition: resolveCharacterDefinition(entity, session, registry),
      matchOnly: this.preset({ session, entity }, global)?.provider !== 'local',
    } }
  }

  private jobFor({ session, message }: Target) {
    return [...this.jobs.values()].find(({ sessionId, job }) => sessionId === session.id && job.messageId === message.id && job.versionKey === speechVersion(message))
  }

  private newJob({ session, message, entity }: Target, source: SpeechJob['source']): JobOwner {
    return { sessionId: session.id, owner: { entityId: entity.id, instanceId: activeSpeech(entity, session)!.instanceId }, sourceText: message.text,
      controller: new AbortController(),
      job: { id: randomUUID(), messageId: message.id, versionKey: speechVersion(message), source, phase: 'queued' } }
  }

  private module(owner: Pick<Target, 'entity' | 'session'>) {
    const instance = activeSpeech(owner.entity, owner.session)
    if (!instance || this.registry.configurationIssue(instance)) throw new Error('角色语音模块的配置无效。')
    return speechModuleConfig.parse(instance.config)
  }

  private preset(owner: Pick<Target, 'entity' | 'session'>, global: GlobalConfiguration) {
    return selectedSpeechPreset(global, this.module(owner).presetId)
  }

  private cast(owner: Target) {
    return speechCast(owner.entity.name, this.module(owner))
  }

  private voiceIssue(voice: VoicePreset) {
    if (!voice.remote && (!voice.reference || !voice.transcript || !this.store.hasReference(voice.reference.id))) return `音色「${voice.name}」缺少参考音频或逐字稿，请在音色库补齐。`
  }

  private turns(config: SpeechConnection, cast: ReturnType<typeof speechCast>, voices: VoicePreset[], text: string, speakerIds?: SpeechSpeakerIds): SpeechTurn[] {
    return planSpeakerTurns(text, cast, speakerIds).map(({ voice, text }) => {
      const selected = voices.find(({ id }) => id === voice.voiceId)
      if (!selected) throw new Error(`请为「${voice.name}」选择音色库中的音色。`)
      if (!voiceMatches(selected.remote, config)) throw new Error(`音色「${selected.name}」不属于当前语音服务，请更换音色或服务。`)
      const issue = this.voiceIssue(selected)
      if (issue) throw new Error(issue)
      return { voice: selected, text }
    })
  }

  private synthesize(config: SpeechConnection, key: string, turns: SpeechTurn[], signal: AbortSignal, continuePerformance = false, onAcquire?: () => void) {
    let notified = false
    const acquired = () => {
      if (notified) return
      notified = true
      onAcquire?.()
    }
    if (config.provider !== 'local') {
      return synthesizeCloudTurns(
        config,
        turns.map(({ voice, text }) => ({ voiceId: voice.remote!.voiceId, voice: voice.remote, text })),
        key,
        signal,
        this.chat.configs.global().webProxyUrl,
        (turnSignal, work) => this.runWithPool(config, turnSignal, work, acquired),
      )
    }
    return this.runWithPool(config, signal, (effectiveSignal) => synthesizeSpeechTurns(config, turns.map(({ voice, text }) => ({ referenceId: voice.reference!.id, transcript: voice.transcript, text })), (id) => {
      const reference = this.store.reference(id)
      if (!reference) throw new Error('参考音频不存在，请重新选择。')
      return reference
    }, effectiveSignal, continuePerformance), acquired)
  }

  private enqueue(owner: Target, draft: SpeechDraft, automatic?: { autoPlayPresetId?: string; direction?: DirectionInput }, global = this.chat.configs.global()): void {
    const { text, options: { speakerIds, continuePerformance, voiceIds } } = draft
    const { autoPlayPresetId, direction } = automatic ?? {}
    const voices = global.voiceLibrary ?? []
    const preset = this.preset(owner, global), config = speechConnection(preset)
    if (!preset || !config) throw new Error('请为角色选择已配置地址和模型的语音预设。')
    if (continuePerformance && (config.provider !== 'local' || !isDrama3Model(config.model))) throw new Error('只有 Drama 3 支持延续上一段表演。')
    const cast = this.cast(owner)
    for (const [id, voiceId] of Object.entries(voiceIds ?? {})) {
      const speaker = cast.find(s => s.id === id)
      if (!speaker) throw new Error('说话人已移除，请重新打开语音面板。')
      speaker.voiceId = voiceId
    }
    if (automatic && !direction && cast.length > 1) throw new Error('多人语音需要开启自动匹配说话人或自动拟写表演指导，也可以手动分配。')
    const turns = direction ? undefined : this.turns(config, cast, voices, text, speakerIds)
    const key = this.key(config)
    const item = this.newJob(owner, automatic ? 'automatic' : 'manual')
    item.retry = { draft, presetId: preset.id, provider: config.provider, baseUrl: config.baseUrl }
    const previous = this.jobFor(owner)
    if (previous?.job.phase === 'failed') this.jobs.delete(previous.job.id)
    else if (previous) throw new Error('此回复已有一个语音任务。')
    this.jobs.set(item.job.id, item)
    this.changed({ sessionId: item.sessionId, ...(autoPlayPresetId && { pendingPlayId: item.job.id }) })
    const task = this.runJob(item, { config, key, cast, voices, turns, text, autoPlayPresetId, direction, continuePerformance }).finally(() => {
      this.activeTasks.delete(task)
    })
    this.activeTasks.add(task)
  }

  private fail(item: JobOwner, error: unknown, directionFailure?: SpeechDirectionDiagnostic): void {
    const message = error instanceof SpeechOutcomeUnknown ? `合成结果未知。${error.message} 请求可能已计费，请核对服务记录再重试。`
      : error instanceof Error ? error.message : '无法生成语音。'
    item.job = { ...item.job, phase: 'failed', error: message, ...(error instanceof SpeechOutcomeUnknown && { uncertain: true }), ...(directionFailure ? { directionFailure } : {}) }
    this.jobs.set(item.job.id, item)
    this.changed({ sessionId: item.sessionId })
  }

  private async runJob(item: JobOwner, request: SynthesisRequest): Promise<void> {
    const { sessionId, sourceText, controller } = item
    const signal = AbortSignal.any([controller.signal, this.stopping.signal])
    let directionFailure: SpeechDirectionDiagnostic | undefined, directionFallback = false
    try {
      let text = request.text, speakerIds: SpeechSpeakerIds | undefined
      if (request.direction) {
        const { session, global, material } = request.direction
        item.job = { ...item.job, phase: 'directing' }
        this.changed({ sessionId })
        const cast = directorCast(request.cast)
        const result = await this.director(session, global, { ...material, cast }, text, signal)
        signal.throwIfAborted()
        if (result.ok) {
          text = request.config.provider === 'local' ? result.text : request.text; speakerIds = result.speakerIds; directionFailure = result.warning
          if (item.retry) item.retry.draft = { text, options: { speakerIds, continuePerformance: false, original: request.config.provider === 'local' ? request.text : undefined } }
        } else {
          directionFailure = result.failure
          if (cast) throw new Error('未能确认说话人，未提交语音合成。请手动检查说话人。')
          directionFallback = true
        }
      }
      if (item.job.phase !== 'queued') {
        item.job = { ...item.job, phase: 'queued' }
        this.changed({ sessionId })
      }
      const turns = request.turns ?? this.turns(request.config, request.cast, request.voices, text, speakerIds)
      const wav = await this.synthesize(request.config, request.key, turns, signal, request.continuePerformance, () => {
        if (this.jobs.has(item.job.id)) {
          item.job = { ...item.job, phase: 'generating' }
          this.changed({ sessionId })
        }
      })
      signal.throwIfAborted()
      const saved = this.store.save(sessionId, {
        id: item.job.id, owner: item.owner, messageId: item.job.messageId, versionKey: item.job.versionKey, sourceText, spokenText: text,
        ...(directionFallback ? { directionFallback: true } : {}), ...(directionFailure ? { directionFailure } : {}),
      }, wav)
      this.jobs.delete(item.job.id)
      const play = saved && request.autoPlayPresetId && this.shouldPlay(item, request.autoPlayPresetId, request.config)
      this.changed({ sessionId, ...(saved && { resultsChanged: true }), ...(play ? { playId: item.job.id } : {}) })
    } catch (error) {
      if (!signal.aborted && this.jobs.has(item.job.id)) this.fail(item, error, directionFailure)
    }
  }

  private shouldPlay({ sessionId, owner, job, sourceText }: JobOwner, presetId: string, config: SpeechConnection): boolean {
    const session = this.chat.forMessage(this.chat.session(sessionId), job.messageId), mode = session.settings.speech
    if (mode?.mode !== 'play' || mode.baseUrl !== config.baseUrl || (mode.provider ?? 'local') !== config.provider) return false
    const instance = activeSpeech(sceneMember(this.chat.entity(session.entityId), session.scene?.options), session)
    if (instance?.instanceId !== owner.instanceId) return false
    const module = speechModuleConfig.safeParse(instance.config).data
    const preset = module && selectedSpeechPreset(this.chat.configs.global(), module.presetId)
    if (preset?.id !== presetId || !speechModeMatches(mode, instance.instanceId, preset)) return false
    return session.messages.some((message) => message.id === job.messageId && message.text === sourceText && speechVersion(message) === job.versionKey)
  }

  response(request: Request): Response {
    const url = new URL(request.url), match = /^\/(reference|clip|asset)\/([^/]+)\.wav$/.exec(url.pathname)
    if (request.method !== 'GET' || url.host !== 'local' || url.username || url.password || url.search || url.hash || !match || !z.uuid().safeParse(match[2]).success) {
      return new Response(null, { status: 404 })
    }
    const wav = this.store.audio(match[1] as 'asset' | 'reference' | 'clip', match[2])
    if (!wav) return new Response(null, { status: 404 })
    const headers = new Headers({ 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    const range = request.headers.get('range')
    if (!range) { headers.set('content-length', String(wav.length)); return new Response(new Uint8Array(wav), { headers }) }
    const bytes = /^bytes=(\d+)-(\d*)$/.exec(range)
    const start = bytes ? Number(bytes[1]) : Infinity
    const end = bytes?.[2] ? Math.min(Number(bytes[2]), wav.length - 1) : wav.length - 1
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${wav.length}` } })
    headers.set('content-range', `bytes ${start}-${end}/${wav.length}`)
    headers.set('content-length', String(end - start + 1))
    return new Response(new Uint8Array(wav.subarray(start, end + 1)), { status: 206, headers })
  }
}
