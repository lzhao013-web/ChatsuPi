import { drawingPresetIds, drawingPresetUsers } from '../shared/drawing-references'
import { waveDuration } from './speech/audio'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import type { ChatStore } from '@chatsupi/core/chat-store'
import type { SpeechStore } from '@chatsupi/core/speech-store'
import { appearanceImageIds } from '@chatsupi/core/appearance'
import { speechPresetBindings, speechVoiceBindings } from '@chatsupi/core/speech'
import type { ImageAssets } from './image-assets'

export function validateMediaReferences(command: ChatCommand, chat: ChatStore, images: ImageAssets, speechStore: SpeechStore): void {
  if (command.type === 'scene.create' || command.type === 'scene.save') {
    const options = command.options
    for (const id of appearanceImageIds(options?.appearance)) images.assertExists(id)
    for (const asset of options?.imageLibrary ?? []) images.assertExists(asset.id)
    const global = chat.configs.global(), voices = global.voiceLibrary ?? []
    const drawingModules = [...options?.instances ?? [], ...Object.values(options?.members ?? {}).flatMap(m => m.instances ?? [])]
    if (drawingPresetIds(drawingModules).some(id => !global.imagePresets?.some(p => p.id === id))) throw new Error('场景或成员使用的绘图预设已不存在，请重新选择。')
    for (const profile of Object.values(options?.members ?? {})) {
      if (profile.avatar) images.assertExists(profile.avatar)
      if (profile.portrait) images.assertExists(profile.portrait)
      if (profile.background) images.assertExists(profile.background)
      for (const asset of profile.imageLibrary ?? []) images.assertExists(asset.id)
      if (speechPresetBindings(profile.instances ?? []).some(id => !global.speechPresets?.some(p => p.id === id))) throw new Error('成员使用的语音预设已不存在，请重新选择。')
      if (speechVoiceBindings(profile.instances ?? [], '').some(b => !voices.some(v => v.id === b.voiceId))) throw new Error('成员使用的音色已不存在，请重新选择。')
    }
  }
  if (command.type === 'session.settings' && command.settings.sceneBackgroundId) images.assertExists(command.settings.sceneBackgroundId)
  if (command.type === 'send') for (const id of command.imageIds ?? []) images.assertExists(id)
  if (command.type === 'tool.approve' && command.imageChoice) images.assertExists(command.imageChoice)
  const appearance = command.type === 'global.save' ? command.config.appearance : command.type === 'entity.save' ? command.appearance : undefined
  if (command.type === 'entity.save') for (const asset of command.imageLibrary ?? []) images.assertExists(asset.id)
  for (const id of appearanceImageIds(appearance)) images.assertExists(id)
  const input = command.type === 'entity.scene' ? command.source : command
  if ('file' in input) {
    for (const encoded of Object.values(input.file.content.recordings ?? {})) {
      const wav = Buffer.from(encoded, 'base64')
      if (wav.toString('base64') !== encoded) throw new Error('参考录音编码无效。')
      waveDuration(wav, true)
    }
  }
  const modules = command.type === 'entity.save' ? command.instances : command.type === 'preset.save' ? command.content.modules : undefined
  if (modules) {
    const global = chat.configs.global(), voices = new Set(global.voiceLibrary?.map(({ id }) => id))
    if (drawingPresetIds(modules).some(id => !global.imagePresets?.some(p => p.id === id))) throw new Error('所选绘图预设已不存在，请重新选择。')
    if (speechPresetBindings(modules).some(id => !global.speechPresets?.some(p => p.id === id))) throw new Error('所选语音预设已不存在，请重新选择。')
    if (speechVoiceBindings(modules, '').some(({ voiceId }) => !voices.has(voiceId))) throw new Error('所选音色已不存在，请重新选择。')
  }
  if (command.type === 'global.save') {
    const global = chat.configs.global(), previous = global.voiceLibrary ?? [], next = command.config.voiceLibrary ?? []
    const removedDrawings = global.imagePresets?.filter(p => !command.config.imagePresets?.some(n => n.id === p.id)) ?? []
    if (removedDrawings.length) {
      const catalog = { entities: chat.entities(), scenes: chat.scenes.groups(), presets: chat.configs.presets().presets }
      for (const preset of removedDrawings) {
        const owners = drawingPresetUsers(catalog, preset.id)
        if (owners.length) throw new Error(`绘图预设「${preset.name}」仍被使用，请先更换或取消引用：${owners.join('、')}`)
      }
    }
    const removed = global.speechPresets?.filter(p => !command.config.speechPresets?.some(n => n.id === p.id)) ?? []
    const removedVoices = new Set(previous.filter(({ id }) => !next.some((voice) => voice.id === id)).map(({ id }) => id))
    if (removed.length || removedVoices.size) {
      const owners = [
        ...chat.scenes.groups().flatMap(s => Object.values(s.options?.members ?? {}).map(m => ({ name: `场景「${s.name}」`, items: m.instances ?? [] }))),
        ...chat.entities().map(e => ({ name: `实体「${e.name}」`, items: e.instances })),
        ...chat.configs.presets().presets.map(p => ({ name: `预设「${p.name}」`, items: p.modules })),
      ]
      if (removed.length) for (const owner of owners) {
        const ids = speechPresetBindings(owner.items), used = removed.find(p => ids.includes(p.id))
        if (used) throw new Error(`${owner.name}仍在使用语音预设「${used.name}」，请先更换。`)
      }
      if (removedVoices.size) {
        const uses = owners.flatMap(({ items, name }) => speechVoiceBindings(items, name)).filter(({ voiceId }) => removedVoices.has(voiceId))
        if (uses.length) throw new Error(`音色仍被使用，请先更换或取消引用：${uses.map(({ label }) => label).join('、')}`)
      }
    }
    for (const { id, name, reference } of next) if (reference && previous.find((voice) => voice.id === id)?.reference?.id !== reference.id && !speechStore.hasReference(reference.id)) {
      throw new Error(`音色「${name}」的参考音频不存在，请重新导入。`)
    }
  }
}
