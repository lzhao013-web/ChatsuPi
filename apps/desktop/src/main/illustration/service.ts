import { nativeImage } from 'electron'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { DrawingDetail, DrawingRecord, IllustrationStore } from '@chatsupi/core/illustration-store'
import { randomUUID } from 'node:crypto'
import type { ChatService } from '@chatsupi/core/chat'
import { drawingPhaseLabels, drawingSchema, resolveDrawingOptions, mediaCredentialScope, illustrationConfig, imageServices, promptText, selectedPreset,
  type Drawing, type DrawingJob, type DrawingPhase, type ImagePreset, type ImageTarget, type ManualDrawing, type SceneDraft } from '@chatsupi/core/illustration'
import { resourceVersion, type ReplyResource, type ResourcePublication } from '@chatsupi/core/entity-content'
import { ToolError } from '@chatsupi/core/modules'
import type { ImageAssets } from '../image-assets'
import type { Credentials } from '../credentials'
import { KeyedConcurrencyLimiter } from '../concurrency'
import { isPrivateUrl } from '../model-proxy'
import { mediaErrorDetail } from '../media-error'
import { collectComfy, ComfyExecutionError, comfyImage } from './comfy'
import { cloudImage, CloudTaskFailure, type DownloadImage } from './cloud'
import { DrawingHttpError } from './http'

const cloudDrawingConcurrency = 3
const comfyDrawingConcurrency = 2

type Pool = { key: string; limit: number }
function drawingPool(preset: ImagePreset): Pool {
  if (preset.service === 'comfy') return { key: `comfy:${preset.port}`, limit: comfyDrawingConcurrency }
  if (preset.service === 'webui') return { key: `webui:${preset.port}`, limit: 1 }
  if (preset.service === 'novelai') return { key: 'novelai', limit: 1 }
  if (preset.service === 'compatible' && isPrivateUrl(preset.baseUrl)) return { key: `local:${preset.baseUrl}`, limit: 1 }
  return { key: `cloud:${preset.service}:${preset.service === 'compatible' ? preset.baseUrl : ''}`, limit: cloudDrawingConcurrency }
}

function detail(p: ImagePreset, d: Drawing, source: DrawingDetail['source']): DrawingDetail {
  return { ...d, source, service: imageServices[p.service], model: p.service === 'comfy' ? p.name : p.model || '当前模型' }
}

type Owner = Pick<ReplyResource, 'messageId' | 'versionKey' | 'owner'>
type DraftTask = { model: string; run: (signal: AbortSignal) => Promise<string> }
type ManualContext = {
  preset: ImagePreset; owner: Owner; signal: AbortSignal
  prepareDraft: (scene: SceneDraft, modelProfileId?: string) => DraftTask
}
type Submission = { preset: ImagePreset; draft?: DraftTask & { prefix: string } }
type Active = { controller: AbortController; done: Promise<void>; job: DrawingRecord; draftModel?: string; progress?: string }
function interrupted(job: DrawingRecord) {
  if (job.phase === 'drafting') return '拟写已中断，未提交绘图。已发送的拟写请求仍可能计费。'
  if (job.comfy || job.phase === 'processing' || job.phase === 'downloading') return '已停止等待，服务端任务不会撤销。'
  if (job.phase === 'queued' || job.phase === 'uploading') return '绘图已中断，尚未提交生成请求。'
  return '等待已中断，任务可能已执行或计费。请先核实，不要直接重画。'
}
function failure(job: DrawingRecord, error: unknown) {
  if (error instanceof ToolError) return error.message
  if (error instanceof Error && 'path' in error) return '文件读写失败，请检查磁盘空间和权限。'
  const unknown = job.phase === 'submitting' && !(error instanceof DrawingHttpError && error.status < 500)
  const reason = mediaErrorDetail(error instanceof Error ? error.message : undefined) || '绘图失败。'
  return unknown ? `结果未知，可能已计费，请先核实。${reason}` : reason
}

export class DrawingService {
  private readonly preparing = new Map<string, AbortController>()
  private readonly active = new Map<string, Active>()
  // 下载地址可能含临时签名，不落库，也不传给渲染进程。
  private readonly downloads = new Map<string, { sessionId: string; download: DownloadImage; pool: Pool }>()
  private readonly limiter = new KeyedConcurrencyLimiter()
  private stopped = false
  constructor(private store: IllustrationStore, private assets: ImageAssets, private credentials: Credentials,
    private drawingTimeout: () => number | undefined, private webProxyUrl: () => string | undefined,
    private notify: (sessionId: string, published?: boolean) => void, private onFatal: () => void) {}

  private async manual<T>(target: ImageTarget, chat: ChatService, work: (context: ManualContext) => Promise<T> | T) {
    const { sessionId } = target
    if (this.stopped || this.preparing.has(sessionId)) throw new Error('请等待当前绘图请求准备完成。')
    const controller = new AbortController()
    this.preparing.set(sessionId, controller)
    try {
      const state = await chat.load(sessionId), session = state.session
      if (controller.signal.aborted) throw new Error('已停止，未提交绘图任务。')
      if (!session) throw new Error('当前会话的实体配置无法读取，请先修复配置文件。')
      const message = session.messages.find(m => m.id === target.messageId)
      const author = message?.speaker?.id ?? session.entityId
      const entity = state.memberViews?.[author]?.entity ?? state.entities.find(e => e.id === author)
      if (!entity) throw new Error('此消息的作者已被删除。')
      const context = state.memberViews?.[author]?.context ?? session.context
      const instance = entity.instances.find(i => i.instanceId === target.instanceId && i.moduleId === 'illustration')
      if (!instance || !context.includedInstances.includes(instance.instanceId) || !(context.instanceStates[instance.instanceId] ?? instance.enabled)) throw new Error('此会话未启用该生图模块')
      if (!message || target.version !== session.version || target.globalRevision !== state.global.revision || target.entityRevision !== entity.revision) throw new Error('会话或设置已变化，请重新打开绘图面板。')
      const preset = selectedPreset(illustrationConfig.parse(instance.config), state.global.imagePresets ?? [])
      const owner = { messageId: message.id, versionKey: resourceVersion(message), owner: { entityId: entity.id, instanceId: instance.instanceId } }
      const prepareDraft = (scene: SceneDraft, override?: string): DraftTask => {
        if ([...this.active.values()].some(({ job }) => job.sessionId === sessionId && job.phase === 'drafting')) {
          throw new Error('此会话正在拟写画面描述。请等待完成或手动填写描述。')
        }
        const modelProfileId = override ?? preset.draftModelProfileId ?? session.settings.modelProfileId
        const profile = state.global.models.find(item => item.id === modelProfileId)
        if (!profile) throw new Error('所选画面描述模型已不存在，请重新选择。')
        return { model: profile.name, run: signal => chat.describeScene(target, scene, signal, {
          modelProfileId, draftPrompt: preset.draftPrompt, readReferenceImage: id => this.modelPreview(id),
        }) }
      }
      return await work({ preset, owner, signal: controller.signal, prepareDraft })
    } finally { this.preparing.delete(sessionId) }
  }
  previewDraft(target: ImageTarget, chat: ChatService, scene: SceneDraft, modelProfileId?: string) {
    return this.manual(target, chat, ({ prepareDraft, signal }) => prepareDraft(scene, modelProfileId).run(signal))
  }
  cancelDraft(sessionId: string) { this.preparing.get(sessionId)?.abort() }
  discard(sessionId: string, missingOnly = false) {
    const keep = new Set(missingOnly ? this.store.jobs(sessionId).map(job => job.id) : [])
    if (!missingOnly) this.cancelDraft(sessionId)
    for (const [id, { job, controller }] of this.active) if (job.sessionId === sessionId && !keep.has(id)) controller.abort()
    for (const [id, job] of this.downloads) if (job.sessionId === sessionId && !keep.has(id)) this.downloads.delete(id)
  }
  async shutdown() {
    this.stopped = true
    for (const controller of this.preparing.values()) controller.abort()
    for (const { controller } of this.active.values()) controller.abort()
    await Promise.all([...this.active.values()].map(job => job.done))
  }
  jobs(sessionId: string): DrawingJob[] {
    return this.store.jobs(sessionId).map(job => {
      const { id, messageId, versionKey, startedAt, phase, detail, comfy, assetId, error } = job
      const view: DrawingJob = { id, messageId, versionKey, startedAt, phase, service: detail.service, model: detail.model }
      const active = this.active.get(id)
      if (active) view.progress = phase === 'drafting' ? active.draftModel : phase === 'waiting' ? active.progress : undefined
      else {
        view.error = error ?? interrupted(job)
        view.recovery = assetId ? 'publish' : comfy ? 'comfy' : this.downloads.has(id) ? phase === 'processing' ? 'collect' : 'download' : undefined
      }
      return view
    })
  }
  draw(target: ImageTarget, chat: ChatService, request: ManualDrawing) {
    return this.manual(target, chat, ({ preset, owner, prepareDraft }) => {
      const references = 'draft' in request ? request.draft.references.map(ref => ref.id) : request.references
      const { frame, params } = resolveDrawingOptions(preset, request, references.length, 'manual')
      const drawing: Drawing = { ...frame, ...(Object.keys(params).length && { params }), references, negative: request.negative, prompt: 'draft' in request ? '' : request.prompt }
      const draft = 'draft' in request ? {
        ...prepareDraft(request.draft, request.modelProfileId), prefix: request.prefix,
      } : undefined
      const job: DrawingRecord = { ...owner, id: randomUUID(), sessionId: target.sessionId, startedAt: Date.now(),
        phase: draft ? 'drafting' : 'queued', detail: detail(preset, drawing, 'user') }
      this.store.add(job)
      this.start(job, drawingPool(preset), { preset, draft })
    })
  }
  action(sessionId: string, id: string, action: 'stop' | 'dismiss' | 'resume') {
    const job = this.store.jobs(sessionId).find(item => item.id === id)
    if (!job || this.stopped) throw new Error('绘图任务已结束。')
    const active = this.active.get(id)
    if (action === 'stop') { active?.controller.abort(); return }
    if (active) throw new Error('绘图任务正在执行。')
    if (action === 'dismiss') {
      this.store.dismiss(job)
      this.downloads.delete(id)
      this.notify(sessionId)
      return
    }
    if (job.assetId) {
      this.assets.assertExists(job.assetId)
      this.store.complete(job, job.assetId)
      this.downloads.delete(id)
      this.notify(sessionId, true)
      return
    }
    const pool = job.comfy ? { key: `comfy:${job.comfy.port}`, limit: comfyDrawingConcurrency } : this.downloads.get(id)?.pool
    if (!pool) throw new Error('服务没有可取回的结果，未重新提交绘图。')
    delete job.error
    this.start(job, pool)
  }
  private start(job: DrawingRecord, pool: Pool, submission?: Submission) {
    const { id, sessionId } = job
    const controller = new AbortController()
    const done = Promise.resolve().then(() => this.execute(job, pool, controller.signal, submission)).catch(this.onFatal)
    this.active.set(id, { controller, job, done, draftModel: submission?.draft?.model })
    this.notify(sessionId)
  }
  private async execute(job: DrawingRecord, pool: Pool, signal: AbortSignal, submission?: Submission) {
    const { id, sessionId } = job
    const preset = submission?.preset
    let published = false
    const phase = (next: DrawingPhase) => {
      job.phase = next
      if (!this.store.update(job)) throw new Error('绘图目标已移除。')
      this.notify(sessionId)
    }
    const observer = {
      clientId: id,
      submitting: () => phase('submitting'),
      accepted: (promptId: string) => {
        if (preset?.service !== 'comfy') throw new Error('绘图服务不匹配。')
        job.comfy = { port: preset.port, outputNode: preset.outputNode, promptId }
        phase('waiting')
      },
      progress: (text: string) => {
        const active = this.active.get(id)
        if (active && job.phase === 'waiting' && active.progress !== text) { active.progress = text; this.notify(sessionId) }
      },
      downloading: () => phase('downloading'),
    }
    try {
      if (submission?.draft) {
        signal.throwIfAborted()
        const { run, prefix } = submission.draft
        const text = await run(signal)
        signal.throwIfAborted()
        const prompt = drawingSchema.shape.prompt.safeParse(promptText(prefix, [], text))
        if (!prompt.success) throw new Error('拟写后的提示词为空或超过 100,000 字，未提交绘图。')
        job.detail.prompt = prompt.data
        phase('queued')
      }
      const result = await this.run(pool, signal, async effective => {
        if (preset) {
          const refs = this.references(job.detail)
          if (preset.service === 'comfy') {
            if (refs.length) phase('uploading')
            return comfyImage(preset, job.detail, refs, effective, observer)
          }
          const key = this.key(preset)
          phase('submitting')
          return cloudImage(preset, job.detail, refs, key, effective, this.webProxyUrl(), (download, polling) => {
            const active = this.active.get(id)
            if (!active || active.controller.signal.aborted) throw new Error('绘图任务已中断。')
            active.job.phase = polling ? 'processing' : 'downloading'
            if (!this.store.update(active.job)) throw new Error('绘图目标已移除。')
            this.downloads.set(id, { sessionId, download, pool })
            this.notify(sessionId)
          })
        }
        if (job.comfy) {
          phase('waiting')
          return collectComfy(job.comfy, job.comfy.promptId, effective, observer)
        }
        phase(job.phase === 'processing' ? 'processing' : 'downloading')
        return this.downloads.get(id)!.download(effective)
      })
      signal.throwIfAborted()
      phase('saving')
      const { id: assetId, originalSize } = await this.assets.importDrawing(result)
      job.assetId = assetId
      job.detail.originalSize = originalSize
      if (this.store.update(job)) published = this.store.complete(job, job.assetId)
      if (!published) this.assets.remove(job.assetId)
      this.downloads.delete(id)
    } catch (error) {
      if (error instanceof ComfyExecutionError) delete job.comfy
      if (error instanceof CloudTaskFailure) this.downloads.delete(id)
      job.error = signal.aborted ? interrupted(job) : failure(job, error)
      if (!this.store.update(job)) this.downloads.delete(id)
    } finally {
      this.active.delete(id)
      this.notify(sessionId, published)
    }
  }
  modelPreview(id: string): ImageContent {
    this.assets.assertExists(id)
    const image = nativeImage.createFromBuffer(this.assets.read(id))
    if (image.isEmpty()) throw new Error('无法解码图片，不能生成模型预览。')
    const { width, height } = image.getSize()
    const scale = 768 / Math.max(width, height)
    const preview = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : image
    return { type: 'image', mimeType: 'image/png', data: preview.toPNG().toString('base64') }
  }
  readonly drawForTool = async (preset: ImagePreset, request: Drawing, signal: AbortSignal, includePreview: boolean, report?: (text: string) => void) => {
    const phase = (value: DrawingPhase) => report?.(drawingPhaseLabels[value])
    phase('queued')
    const result = await this.run(drawingPool(preset), signal, effective => {
      const refs = this.references(request)
      if (preset.service === 'comfy') {
        if (refs.length) phase('uploading')
        return comfyImage(preset, request, refs, effective, {
          submitting: () => phase('submitting'), accepted: () => phase('waiting'), downloading: () => phase('downloading'),
        })
      }
      phase('submitting')
      return cloudImage(preset, request, refs, this.key(preset), effective, this.webProxyUrl(),
        (_, polling) => phase(polling ? 'processing' : 'downloading'))
    })
    signal.throwIfAborted()
    phase('saving')
    const { id: value, originalSize } = await this.assets.importDrawing(result)
    const resource = { label: '本次对话生成的插画', content: { kind: 'image', value }, detail: { kind: 'illustration', data: { ...detail(preset, request, 'tool'), originalSize } } } satisfies ResourcePublication
    return { resource, preview: includePreview ? this.modelPreview(value) : undefined }
  }
  private key(preset: Exclude<ImagePreset, { service: 'comfy' }>) {
    if (preset.service === 'webui') return ''
    return this.credentials.mediaKey('drawing', mediaCredentialScope(preset.service, preset.service === 'compatible' ? preset.baseUrl : undefined))
  }
  private references(d: Drawing) {
    let size = 0
    return d.references.map(id => {
      const data = this.assets.read(id)
      size += data.byteLength
      if (size > 32 * 1024 * 1024) throw new Error('本次参考图总大小不能超过 32 MiB')
      return data
    })
  }
  private run(pool: Pool, signal: AbortSignal, work: DownloadImage) {
    return this.limiter.run(pool.key, pool.limit, signal, async () => {
      const milliseconds = this.drawingTimeout()
      if (milliseconds === undefined) return work(signal)
      const timeout = AbortSignal.timeout(milliseconds)
      try { return await work(AbortSignal.any([signal, timeout])) }
      catch (error) {
        if (timeout.aborted && !signal.aborted) throw new ToolError(`绘图达到 ${milliseconds / 1000} 秒超时上限，结果未知，请先核实。`, { code: 'unknown' })
        throw error
      }
    })
  }
}
