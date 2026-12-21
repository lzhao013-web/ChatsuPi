import { waveDuration } from './speech/audio'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import type { ChatStore } from '@chatsupi/core/chat-store'
import type { SpeechStore } from '@chatsupi/core/speech-store'
import { appearanceImageIds } from '@chatsupi/core/appearance'
import { speechVoiceBindings } from '@chatsupi/core/speech'
import type { ImageAssets } from './image-assets'

export function validateMediaReferences(command: ChatCommand, chat: ChatStore, images: ImageAssets, speechStore: SpeechStore): void {
  if (command.type === 'scene.create' || command.type === 'scene.save') {
    const options = command.options
    for (const id of appearanceImageIds(options?.appearance)) images.assertExists(id)
    for (const asset of options?.imageLibrary ?? []) images.assertExists(asset.id)
    const voices = chat.configs.global().voiceLibrary ?? []
    for (const profile of Object.values(options?.members ?? {})) {
      if (profile.avatar) images.assertExists(profile.avatar)
      if (profile.portrait) images.assertExists(profile.portrait)
      if (profile.background) images.assertExists(profile.background)
      for (const asset of profile.imageLibrary ?? []) images.assertExists(asset.id)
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
  const voiceModules = command.type === 'entity.save' ? command.instances : command.type === 'preset.save' ? command.content.modules : undefined
  if (voiceModules) {
    const voices = new Set(chat.configs.global().voiceLibrary?.map(({ id }) => id))
    if (speechVoiceBindings(voiceModules, '').some(({ voiceId }) => !voices.has(voiceId))) throw new Error('所选音色已不存在，请重新选择。')
  }
  if (command.type === 'global.save') {
    const previous = chat.configs.global().voiceLibrary ?? [], next = command.config.voiceLibrary ?? []
    const removedVoices = new Set(previous.filter(({ id }) => !next.some((voice) => voice.id === id)).map(({ id }) => id))
    if (removedVoices.size) {
      const uses = [
        ...chat.scenes.groups().flatMap(s => Object.values(s.options?.members ?? {}).flatMap(m => speechVoiceBindings(m.instances ?? [], `场景「${s.name}」`))),
        ...chat.entities().flatMap(({ name, instances }) => speechVoiceBindings(instances, `实体「${name}」`)),
        ...chat.configs.presets().presets.flatMap(({ name, modules }) => speechVoiceBindings(modules, `预设「${name}」`)),
      ].filter(({ voiceId }) => removedVoices.has(voiceId))
      if (uses.length) throw new Error(`音色仍被使用，请先更换或取消引用：${uses.map(({ label }) => label).join('、')}`)
    }
    for (const { id, name, reference } of next) if (reference && previous.find((voice) => voice.id === id)?.reference?.id !== reference.id && !speechStore.hasReference(reference.id)) {
      throw new Error(`音色「${name}」的参考音频不存在，请重新导入。`)
    }
  }
}
