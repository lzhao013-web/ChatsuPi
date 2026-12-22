import { open, rename, rm, writeFile } from 'node:fs/promises'
import { appearanceImageIds } from '@chatsupi/core/appearance'
import type { Entity, ModuleInstance, Scene } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration } from '@chatsupi/core/configuration'
import { initialImageIds, remapInitialSessions, type EntityFile, type InitialSession, type NativeFile, type SceneFile, entityFileLimit, entityFileSchema, portableImagePreset, portableModules, sceneFileSchema, sceneImageIds, shareRandomSources, shareReferences, type ShareResources } from '@chatsupi/core/exchange'
import { inspectWorkflow } from '@chatsupi/core/illustration'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { templatesFromInstances } from '@chatsupi/core/presets'
import { speechVoices, type VoicePreset } from '@chatsupi/core/speech'
import type { SpeechStore } from '@chatsupi/core/speech-store'
import type { ImageAssets } from './image-assets'

function privateVoice({ reference, transcript, remote }: VoicePreset) {
  return !!reference || !!transcript || !!remote && !speechVoices[remote.provider].some(([id]) => id === remote.voiceId)
}

function containsCredential(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, field]) => {
    if (typeof field !== 'string') return containsCredential(field)
    return !!field.trim() && /^(?:(?:api|secret)[-_]?key|(?:api|access|auth|bearer|refresh)[-_]?token|token|password|authorization|client[-_]?secret)$/i.test(key)
  })
}

/** 先确定本次分享清单，用户选择后才读取录音。批量导出也只逐份读取媒体。 */
function resources(source: Parameters<typeof shareReferences>[0], modules: ModuleDescriptor[], global: GlobalConfiguration, images: Set<string>) {
  for (const id of initialImageIds(source)) images.add(id)
  const { ids } = shareReferences(source, modules)
  const worldBooks = global.worldBooks?.filter(item => ids.worldBooks.has(item.id)) ?? []
  const { names, dynamic } = shareRandomSources({ ...source, worldBooks }, modules)
  if (dynamic) throw new Error('随机源名称由宏动态生成，无法确定要分享的词库。请在 random.from 中直接填写随机源名称后导出。')
  const randomSources = global.randomSources?.filter(item => names.delete(item.name)) ?? []
  if (names.size) throw new Error(`找不到随机源「${[...names].join('」「')}」，请检查模板后导出。`)
  const statusPanels = global.statusPanels?.flatMap(group => {
    const styles = group.styles.filter(style => ids.statusPanels.has(style.id))
    return styles.length ? [{ ...group, styles }] : []
  }) ?? []
  const imagePresets = global.imagePresets?.filter(item => ids.imagePresets.has(item.id)).map(portableImagePreset) ?? []
  for (const preset of imagePresets) {
    if (preset.service !== 'comfy') continue
    const { wf } = inspectWorkflow(preset.workflow, preset.outputNode, preset.bindings)
    if (containsCredential(wf)) throw new Error(`绘图预设「${preset.name}」的工作流中含有凭据字段，请清空后再导出。`)
  }
  const speechPresets = global.speechPresets?.filter(item => ids.speechPresets.has(item.id)) ?? []
  const voices = global.voiceLibrary?.filter(item => ids.voiceLibrary.has(item.id)) ?? []
  if (worldBooks.length !== ids.worldBooks.size) throw new Error('所选世界书已不存在，请重新选书后导出。')
  if (statusPanels.flatMap(group => group.styles).length !== ids.statusPanels.size) throw new Error('所选状态面板已不存在，请重新选择后导出。')
  if (imagePresets.length !== ids.imagePresets.size) throw new Error('所选绘图预设已不存在，请重新选择后导出。')
  if (speechPresets.length !== ids.speechPresets.size) throw new Error('所选语音预设已不存在，请重新选择后导出。')
  if (voices.length !== ids.voiceLibrary.size) throw new Error('所选音色已不存在，请重新选择后导出。')
  return {
    privateVoices: voices.filter(privateVoice),
    async read(assets: ImageAssets, speech: SpeechStore, includePrivate: boolean) {
      const voiceLibrary = voices.filter(item => includePrivate || !privateVoice(item))
      const recordings: Record<string, string> = {}, pictures: Record<string, string> = {}
      let size = 0
      const encode = (bytes: Buffer) => {
        size += 4 * Math.ceil(bytes.length / 3)
        if (size > entityFileLimit) throw new Error('媒体素材超过 128 MiB，请减少素材后再导出。')
        return bytes.toString('base64')
      }
      for (const { reference, name } of voiceLibrary) {
        if (!reference || recordings[reference.id]) continue
        const bytes = speech.reference(reference.id)
        if (!bytes) throw new Error(`「${name}」的参考录音已不存在，请重新选择后导出。`)
        recordings[reference.id] = encode(bytes)
      }
      for (const id of images) {
        assets.assertExists(id)
        pictures[id] = encode(await assets.readAsync(id))
      }
      const attached: ShareResources = {
        ...(randomSources.length && { randomSources }),
        ...(worldBooks.length && { worldBooks }), ...(statusPanels.length && { statusPanels }),
        ...(imagePresets.length && { imagePresets }), ...(speechPresets.length && { speechPresets }), ...(voiceLibrary.length && { voiceLibrary }),
        ...(Object.keys(recordings).length && { recordings }),
      }
      return { ...attached, images: pictures }
    },
  }
}

export function entityShare(entity: Entity, modules: ModuleDescriptor[], global: GlobalConfiguration, initial: InitialSession[] = []) {
  const { name, imageLibrary, replyDisplayMode } = entity
  const appearance = entity.appearance && { ...entity.appearance, cover: null }
  const images = new Set([...appearanceImageIds(appearance), ...(imageLibrary ?? []).map(item => item.id)])
  const templates = templatesFromInstances(entity.instances)
  const content = { name, modules: portableModules(templates, modules, global.characterProfiles ?? []),
    ...(initial.length && { initialSessions: remapInitialSessions(initial, new Map(entity.instances.map((i, index) => [i.instanceId, templates[index].templateId]))) }),
    ...(appearance && { appearance }), ...(imageLibrary && { imageLibrary }), ...(replyDisplayMode && { replyDisplayMode }) }
  const attached = resources(content, modules, global, images)
  return { privateVoices: attached.privateVoices, file: async (...args: Parameters<typeof attached.read>) =>
    entityFileSchema.parse({ format: 'chatsupi.entity', version: 1, content: { ...content, ...await attached.read(...args) } }) }
}

export function sceneShare(scene: Scene, entity: (id: string) => Entity, modules: ModuleDescriptor[], global: GlobalConfiguration, initial: InitialSession[] = []) {
  const portable = (instances: ModuleInstance[]) => portableModules(instances, modules, global.characterProfiles ?? [])
  const options = { ...scene.options }
  delete options.modelProfileId
  delete options.members
  if (options.instances) options.instances = portable(options.instances)
  const members = scene.memberIds.map(id => {
    const { name, instances, appearance, imageLibrary, replyDisplayMode } = entity(id)
    const override = scene.options?.members?.[id]
    const profile = override && { ...override }
    if (profile) {
      delete profile.modelProfileId
      if (profile.instances) profile.instances = portable(profile.instances)
    }
    return { id, name, instances: portable(instances), appearance, imageLibrary, replyDisplayMode, profile }
  })
  const content = { name: scene.name, background: scene.background, members, options, ...(initial.length && { initialSessions: initial }) }
  const attached = resources(content, modules, global, sceneImageIds(content))
  return { privateVoices: attached.privateVoices, file: async (...args: Parameters<typeof attached.read>) =>
    sceneFileSchema.parse({ format: 'chatsupi.scene', version: 1, content: { ...content, ...await attached.read(...args) } }) }
}

export function sanitizeExportName(raw: string): string {
  return Array.from(raw).filter(c => c.charCodeAt(0) >= 32 && !'<>:"/\\|?*'.includes(c)).slice(0, 64).join('').trim() || '未命名'
}

/**
 * 写出原生分享 JSON。对含大 Base64 媒体字段的实体/场景包逐键流式写出并实时校验上限，
 * 避免对高达 128 MiB 的分享包一次性同步 JSON.stringify 造成主进程冻结与峰值内存翻倍。
 */
export async function writeNativeJsonFile(
  destination: string,
  file: NativeFile | EntityFile | SceneFile,
  options: { limitBytes?: number; exclusive?: boolean } = {},
): Promise<void> {
  const limitBytes = options.limitBytes ?? entityFileLimit
  if (!('images' in file.content)) {
    const json = JSON.stringify(file, null, 2) + '\n'
    await writeFile(destination, json, { encoding: 'utf8', ...(options.exclusive ? { flag: 'wx' } : {}) })
    return
  }
  const { images, recordings, ...metaContent } = file.content
  const temporary = options.exclusive ? destination : `${destination}.pending-${process.pid}-${Date.now()}`
  const handle = await open(temporary, options.exclusive ? 'wx' : 'w', 0o600)
  const stream = handle.createWriteStream({ encoding: 'utf8' })
  let written = 0
  const writeChunk = async (chunk: string) => {
    written += Buffer.byteLength(chunk, 'utf8')
    if (written > limitBytes) throw new Error('分享文件超过 128 MiB，请减少内容后再导出。')
    if (!stream.write(chunk)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => { stream.off('error', onError); resolve() }
        const onError = (error: Error) => { stream.off('drain', onDrain); reject(error) }
        stream.once('drain', onDrain)
        stream.once('error', onError)
      })
    }
  }
  const writeRecordField = async (name: string, record: Record<string, string>) => {
    const entries = Object.entries(record)
    await writeChunk(`,\n    ${JSON.stringify(name)}: {`)
    for (let i = 0; i < entries.length; i++) {
      const [key, value] = entries[i]
      await writeChunk(`${i === 0 ? '\n' : ',\n'}      ${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    }
    await writeChunk(entries.length ? '\n    }' : '}')
  }
  try {
    await writeChunk(`{\n  "format": ${JSON.stringify(file.format)},\n  "version": ${JSON.stringify(file.version)},\n  "content": {\n`)
    const metaEntries = Object.entries(metaContent).filter(([, value]) => value !== undefined)
    for (let i = 0; i < metaEntries.length; i++) {
      const [key, value] = metaEntries[i]
      const formatted = JSON.stringify(value, null, 2).replace(/\n/g, '\n    ')
      await writeChunk(`${i === 0 ? '' : ',\n'}    ${JSON.stringify(key)}: ${formatted}`)
    }
    if (recordings && Object.keys(recordings).length) await writeRecordField('recordings', recordings)
    await writeRecordField('images', images)
    await writeChunk('\n  }\n}\n')
    await new Promise<void>((resolve, reject) => {
      stream.once('error', reject)
      stream.once('close', () => resolve())
      stream.end()
    })
    if (!options.exclusive) await rename(temporary, destination)
  } catch (error) {
    if (!stream.closed) {
      stream.destroy()
      await new Promise<void>((resolve) => stream.once('close', () => resolve()))
    }
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}
