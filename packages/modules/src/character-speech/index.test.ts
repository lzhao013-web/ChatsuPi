import { expect, it, vi } from 'vitest'
import { speechConnection, type RemoteVoice, type SpeechPreset } from '@chatsupi/core/speech'
import { characterSpeech } from './index'

const baseUrl = 'http://localhost:8080/v1'

it('固定预设按实际模型授权和合成，预设丢失不能改用默认服务', async () => {
  const synthesize = vi.fn(async () => new Uint8Array([1])), module = characterSpeech(synthesize)
  const main = { id: crypto.randomUUID(), name: '默认', provider: 'compatible' as const, baseUrl, model: 'first' }
  const pinned = { ...main, id: crypto.randomUUID(), name: '广播', model: 'second' }
  const voice = { id: crypto.randomUUID(), name: '广播员', note: '', reference: null, transcript: '', remote: { provider: 'compatible' as const, baseUrl, voiceId: 'host' } }
  const scope = { userPersona: null, workspaceDirectory: null, speechPresets: [main, pinned], defaultSpeechPresetId: main.id, voiceLibrary: [voice] }
  const config = { ...module.defaultConfig, voiceId: voice.id, presetId: pinned.id }
  const [tool] = module.contributeTools!(config, scope)
  const args = { text: '开车了。' }, signal = new AbortController().signal
  expect(tool.issue).toBeUndefined()
  expect(await tool.scope(args)).toContain('second')
  await tool.approvalText!.execute('call', args, { 待朗读台词: args.text }, signal)
  expect(synthesize).toHaveBeenCalledWith({ provider: 'compatible', baseUrl, model: 'second' }, voice, args.text, signal)
  const [following] = module.contributeTools!({ ...module.defaultConfig, voiceId: voice.id }, scope)
  expect(await following.scope(args)).toContain('first')
  expect(following.scopeIdentity).not.toBe(tool.scopeIdentity)
  const [skipped] = module.contributeTools!({ ...config, presetId: null }, scope)
  expect(skipped.issue).toContain('预设')
  const [missing] = module.contributeTools!(config, { ...scope, speechPresets: [main] })
  expect(missing.issue).toContain('预设')
  await expect(missing.scope(args)).rejects.toThrow('预设')
  expect(synthesize).toHaveBeenCalledTimes(1)
})

const common = { id: crypto.randomUUID(), name: '语音' }
const local = { ...common, provider: 'local', baseUrl, model: 'fish_drama3' } as const
const compatible = (model: string) => ({ ...common, provider: 'compatible', baseUrl, model }) as const
const elevenLabs = (model: string) => ({ ...common, provider: 'elevenlabs', model }) as const

it.each([
  { label: '本地 Drama 3', service: local, example: '[压低声音]别惊动他。' },
  { label: '兼容接口的 Drama 3', service: compatible('drama-3'), example: '[压低声音]别惊动他。' },
  { label: 'Eleven v3', service: elevenLabs('eleven_v3'), example: '[whispers] 别惊动他。' },
  { label: 'Eleven v4', service: elevenLabs('eleven_v4'), example: '[whispers] 别惊动他。' },
  { label: 'Eleven v4 Turbo', service: elevenLabs('eleven_v4_turbo'), example: '[whispers] 别惊动他。' },
  { label: 'Eleven Multilingual v2', service: elevenLabs('eleven_multilingual_v2') },
  { label: '自定义模型', service: compatible('custom-model') },
] satisfies { label: string; service: SpeechPreset; example?: string }[])('$label 按实际语音模型说明能否使用方括号标签', async ({ service, example }) => {
  const synthesize = vi.fn(async () => new Uint8Array([1])), module = characterSpeech(synthesize)
  const connection = speechConnection(service)!
  const remote: RemoteVoice | undefined = connection.provider === 'compatible' ? { provider: 'compatible', baseUrl, voiceId: 'voice' }
    : connection.provider === 'elevenlabs' ? { provider: 'elevenlabs', voiceId: 'voice' } : undefined
  const voice = { id: crypto.randomUUID(), name: '主音色', note: '', remote,
    reference: remote ? null : { id: crypto.randomUUID(), name: 'reference.wav' }, transcript: remote ? '' : '参考台词' }
  const [tool] = module.contributeTools!({ ...module.defaultConfig, voiceId: voice.id },
    { userPersona: null, workspaceDirectory: null, speechPresets: [service], defaultSpeechPresetId: service.id, voiceLibrary: [voice] })
  expect(tool.issue).toBeUndefined()
  expect(tool.tool.parameters).toMatchObject({ properties: { text: {
    description: expect.stringContaining(example ?? '不要添加这类标签'),
  } } })
  if (example) {
    const signal = new AbortController().signal
    await tool.approvalText!.execute('call', { text: example }, { 待朗读台词: example }, signal)
    expect(synthesize).toHaveBeenCalledWith(connection, voice, example, signal)
  }
})
