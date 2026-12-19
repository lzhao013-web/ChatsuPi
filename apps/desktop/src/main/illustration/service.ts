import { nativeImage } from 'electron'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { ReplyResourceStore } from '@chatsupi/core/reply-resource-store'
import { randomUUID } from 'node:crypto'
import type { ChatService } from '@chatsupi/core/chat'
import { mediaCredentialScope, illustrationConfig, imageServices, selectedPreset, type Drawing, type ImagePreset, type ImageTarget, type Illustration } from '@chatsupi/core/illustration'
import type { ImageAssets } from '../image-assets'
import type { Credentials } from '../credentials'
import { KeyedConcurrencyLimiter } from '../concurrency'
import { isPrivateUrl } from '../model-proxy'
import { comfyImage } from './comfy'
import { cloudImage } from './cloud'

import { resourceVersion, type ReplyResource, type ResourcePublication } from '@chatsupi/core/entity-content'

const cloudDrawingConcurrency = 3
const comfyDrawingConcurrency = 2

function drawingPool(preset: ImagePreset): { key: string; limit: number } {
  if (preset.service === 'comfy') return { key: `comfy:${preset.port}`, limit: comfyDrawingConcurrency }
  if (preset.service === 'compatible' && isPrivateUrl(preset.baseUrl)) return { key: `local:${preset.baseUrl}`, limit: 1 }
  return { key: `cloud:${preset.service}:${preset.service === 'compatible' ? preset.baseUrl : ''}`, limit: cloudDrawingConcurrency }
}

type Owner = Pick<ReplyResource, 'messageId' | 'versionKey' | 'owner'>
export class DrawingService {
  private readonly jobs = new Map<string, { sessionId: string; controller: AbortController }>()
  private readonly limiter = new KeyedConcurrencyLimiter()
  constructor(private store: ReplyResourceStore, private assets: ImageAssets, private credentials: Credentials, private drawingTimeout: () => number | undefined, private webProxyUrl?: () => string | undefined) {}
  async manual<T>(target: ImageTarget, chat: ChatService, work: (preset: ImagePreset, owner: Owner, signal: AbortSignal) => Promise<T>) {
    const state = await chat.load(target.sessionId), session = state.session
    if (!session) throw new Error('当前会话的实体配置无法读取，请先修复配置文件。')
    const author = session.messages.find(m=>m.id===target.messageId)?.speaker?.id ?? session.entityId
    const entity = state.memberViews?.[author]?.entity ?? state.entities.find(e => e.id === author)
    if (!entity) throw new Error('此消息的作者已被删除。')
    const context = state.memberViews?.[author]?.context ?? session.context
    const instance = entity.instances.find(i => i.instanceId === target.instanceId && i.moduleId === 'illustration')
    if (!instance || !context.includedInstances.includes(instance.instanceId) || !(context.instanceStates[instance.instanceId] ?? instance.enabled)) throw new Error('此会话未启用该生图模块')
    const message = session.messages.find(m => m.id === target.messageId)
    if (!message || target.version !== session.version || target.globalRevision !== state.global.revision || target.entityRevision !== entity.revision) throw new Error('会话或设置已变化，请重新打开绘图面板。')
    const preset = selectedPreset(illustrationConfig.parse(instance.config), state.global.imagePresets ?? [])
    const jobId = randomUUID()
    const controller = new AbortController()
    this.jobs.set(jobId, { sessionId: session.id, controller })
    try { return await work(preset, { messageId: message.id, versionKey: resourceVersion(message), owner: { entityId: entity.id, instanceId: instance.instanceId } }, controller.signal) }
    finally { this.jobs.delete(jobId) }
  }
  cancel(id: string) {
    const direct = this.jobs.get(id)
    if (direct) { direct.controller.abort(); return }
    for (const job of this.jobs.values()) if (job.sessionId === id) job.controller.abort()
  }
  stop() { for (const { controller } of this.jobs.values()) controller.abort() }
  async draw(p: ImagePreset, d: Drawing, sessionId: string, origin: Owner, signal: AbortSignal) {
    const { label, content, detail } = await this.generate(p, d, 'user', signal)
    this.store.publish(sessionId, { id: randomUUID(), label, content, ...origin }, detail)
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
  readonly drawForTool = async (preset: ImagePreset, request: Drawing, signal: AbortSignal, includePreview: boolean) => {
    const resource = await this.generate(preset, request, 'tool', signal)
    return { resource, preview: includePreview ? this.modelPreview(resource.content.value) : undefined }
  }
  private async generate(p: ImagePreset, d: Drawing, source: Illustration['source'], signal: AbortSignal) {
    let size = 0
    const refs = d.references.map(id => { const data = this.assets.read(id); size += data.byteLength; if (size > 32 * 1024 * 1024) throw new Error('本次参考图总大小不能超过 32 MiB'); return data })
    const pool = drawingPool(p)
    const result = await this.limiter.run(pool.key, pool.limit, signal, async () => {
      // 拿到后端执行槽位后再开始超时计时，避免排队时间吞掉有效绘图时长。
      const milliseconds = this.drawingTimeout()
      const timeout = milliseconds === undefined ? undefined : AbortSignal.timeout(milliseconds)
      const effective = timeout ? AbortSignal.any([signal, timeout]) : signal
      return (p.service === 'comfy'
        ? comfyImage(p, d, refs, effective)
        : cloudImage(p, d, refs, this.credentials.mediaKey('drawing', mediaCredentialScope(p.service, p.service === 'compatible' ? p.baseUrl : undefined)), effective, this.webProxyUrl?.())
      ).catch((error: unknown) => {
        if (timeout?.aborted && !signal.aborted) throw new Error(`绘图达到 ${milliseconds! / 1000} 秒超时上限`)
        throw error
      })
    })
    signal.throwIfAborted()
    return { label: '本次对话生成的插画', content: { kind: 'image', value: await this.assets.importAsync(result) }, detail: { kind: 'illustration', data: {
      ...d, source, ratio: d.size ? undefined : d.ratio ?? p.ratio, service: imageServices[p.service], model: p.service === 'comfy' ? p.name : p.model,
    } } } satisfies ResourcePublication
  }
}
