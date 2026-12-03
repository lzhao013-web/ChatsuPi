import { nativeImage } from 'electron'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { IllustrationStore } from '@chatsupi/core/illustration-store'
import type { ChatService } from '@chatsupi/core/chat'
import { mediaCredentialScope, illustrationConfig, imageServices, selectedPreset, type Drawing, type ImagePreset, type ImageTarget, type Illustration } from '@chatsupi/core/illustration'
import type { ImageAssets } from '../image-assets'
import type { Credentials } from '../credentials'
import { comfyImage } from './comfy'
import { cloudImage } from './cloud'

type Owner = Pick<Illustration, 'messageId' | 'runId' | 'greetingIndex' | 'source'>
export class DrawingService {
  private jobs = new Map<string, AbortController>()
  constructor(private store: IllustrationStore, private assets: ImageAssets, private credentials: Credentials, private drawingTimeout: () => number | undefined) {}
  async manual<T>(target: ImageTarget, chat: ChatService, work: (preset: ImagePreset, owner: Owner, signal: AbortSignal) => Promise<T>) {
    const state = await chat.load(target.sessionId), session = state.session
    if (!session) throw new Error('当前会话的实体配置无法读取，请先修复配置文件。')
    const author = session.messages.find(m=>m.id===target.messageId)?.speaker?.id ?? session.entityId
    const entity = state.entities.find(e => e.id === author)
    if (!entity) throw new Error('此消息的作者已被删除。')
    const context = state.memberViews?.[author]?.context ?? session.context
    const instance = entity.instances.find(i => i.instanceId === target.instanceId && i.moduleId === 'illustration')
    if (!instance || !context.includedInstances.includes(instance.instanceId) || !(context.instanceStates[instance.instanceId] ?? instance.enabled)) throw new Error('此会话未启用该生图模块')
    const message = session.messages.find(m => m.id === target.messageId)
    if (!message || target.version !== session.version || target.globalRevision !== state.global.revision || target.entityRevision !== entity.revision) throw new Error('会话或设置已变化，请重新打开绘图面板。')
    if (this.jobs.has(session.id)) throw new Error('本会话已有手动绘图任务')
    const preset = selectedPreset(illustrationConfig.parse(instance.config), state.global.imagePresets ?? [])
    const controller = new AbortController(); this.jobs.set(session.id, controller)
    try { return await work(preset, { messageId: message.id, runId: message.runId, greetingIndex: message.author === 'initial' ? message.greetingIndex ?? 0 : 0, source: 'user' }, controller.signal) }
    finally { this.jobs.delete(session.id) }
  }
  cancel(sessionId: string) { this.jobs.get(sessionId)?.abort() }
  stop() { for (const c of this.jobs.values()) c.abort() }
  async tool(p: ImagePreset, d: Drawing, sessionId: string, callId: string, signal: AbortSignal) {
    const owner = this.store.runningCall(sessionId, callId)
    await this.draw(p, d, sessionId, { ...owner, source: 'tool', greetingIndex: 0 }, signal)
  }
  draftReferenceImage(id: string): ImageContent {
    this.assets.assertExists(id)
    const image = nativeImage.createFromBuffer(this.assets.read(id))
    if (image.isEmpty()) throw new Error('拟写参考图无法解码，请重新导入图片。')
    const { width, height } = image.getSize()
    const scale = 768 / Math.max(width, height)
    const preview = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : image
    return { type: 'image', mimeType: 'image/png', data: preview.toPNG().toString('base64') }
  }
  async draw(p: ImagePreset, d: Drawing, sessionId: string, owner: Owner, signal: AbortSignal) {
    const milliseconds = this.drawingTimeout()
    const timeout = milliseconds === undefined ? undefined : AbortSignal.timeout(milliseconds)
    if (timeout) signal = AbortSignal.any([signal, timeout])
    let size = 0
    const refs = d.references.map(id => { const data = this.assets.read(id); size += data.byteLength; if (size > 32 * 1024 * 1024) throw new Error('本次参考图总大小不能超过 32 MiB'); return data })
    const result = await (p.service === 'comfy' ? comfyImage(p, d, refs, signal) : cloudImage(p, d, refs, this.credentials.mediaKey('drawing', mediaCredentialScope(p.service, p.service === 'compatible' ? p.baseUrl : undefined)), signal)).catch((error: unknown) => {
      if (timeout?.aborted) throw new Error(`绘图达到 ${milliseconds! / 1000} 秒超时上限`)
      throw error
    })
    signal.throwIfAborted()
    const record: Illustration = { ...owner, ...d, ratio: d.ratio ?? p.ratio, id: this.assets.import(result), service: imageServices[p.service], model: p.service === 'comfy' ? p.name : p.model }
    this.store.save(sessionId, record)
  }
}
