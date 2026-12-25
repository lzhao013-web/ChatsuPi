import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ModuleSessionScope } from '@chatsupi/core/configuration'
import { ToolError, type ModuleDefinition, type ModuleToolResult, type ToolContribution } from '@chatsupi/core/modules'
import { speechCapabilities, speechConfigVersion, selectedSpeechPreset, speechConnection, speechModuleConfig, speechModuleId, speechProviders, speechTextSchema, voiceMatches,
  type SpeechConnection, type SpeechModuleConfig, type VoicePreset } from '@chatsupi/core/speech'
import { parseToolArguments } from '../tool-arguments'

export type SynthesizeSpeech = (connection: SpeechConnection, voice: VoicePreset, text: string, signal: AbortSignal) => Promise<Uint8Array>
const textField = '待朗读台词'

function performanceTagHint(connection: SpeechConnection | undefined): string {
  if (connection) {
    const { tagExample } = speechCapabilities(connection)
    const example = tagExample && `${tagExample}${tagExample === '[whispers]' ? ' ' : ''}别惊动他。`
    if (example) return `当前语音模型支持英文半角方括号表演标签，如「${example}」。需要改变语气、情绪、音量或节奏时，在对应台词前放一条简短标签。同一语气不逐句重复标注，自然朗读即可时不加标签。标签只写在 text，不要写进聊天正文。`
  }
  return '未确认当前语音模型支持方括号表演标签，不要添加这类标签。'
}

function toolVoice(config: SpeechModuleConfig, scope: ModuleSessionScope) {
  const preset = selectedSpeechPreset(scope, config.presetId)
  if (!preset) return { issue: '请在「角色语音」模块中选择可用的语音预设。' } as const
  const connection = speechConnection(preset)
  if (!connection) return { issueAction: 'module-settings', issue: `请在「语音合成」中补齐预设「${preset.name}」的服务地址和模型。` } as const
  const voice = scope.voiceLibrary?.find(({ id }) => id === config.voiceId)
  if (!voice) return { issue: '请在「角色语音」模块中选择主音色。' } as const
  if (!voiceMatches(voice.remote, connection)) return { issue: '主音色不属于当前语音服务，请更换音色或服务。' } as const
  if (!voice.remote && (!voice.reference || !voice.transcript)) return { issueAction: 'module-settings', issue: '主音色缺少参考音频或逐字稿，请在音色库补齐。' } as const
  return { connection, voice } as const
}

function speechTool(config: SpeechModuleConfig, scope: ModuleSessionScope, synthesize: SynthesizeSpeech): ToolContribution {
  const target = toolVoice(config, scope)
  const args = z.strictObject({
    text: speechTextSchema.describe(`要朗读的台词，不包含 Markdown 或说话人标记。${performanceTagHint(target.connection)}`),
  })
  const execute = async (text: string, signal: AbortSignal): Promise<ModuleToolResult> => {
    if (target.issue) throw new ToolError(target.issue)
    const audioWav = await synthesize(target.connection, target.voice, text, signal)
    return {
      content: [{ type: 'text', text: '语音已生成并保存为本条回复的音频。如有 update_panel 工具，可用 placements 将返回的资源 ID 投递到指定音频位置。不要在正文中另写音频链接。' }],
      details: undefined,
      resources: [{ label: '播放生成的语音', content: { kind: 'audio', value: randomUUID() }, audioWav }],
    }
  }
  return {
    toolId: 'synthesize', issue: target.issue, issueAction: target.issueAction, executionMode: 'parallel',
    scopeIdentity: target.issue ? null : JSON.stringify([target.connection, config.voiceId, target.voice.remote, target.voice.reference?.id, target.voice.transcript]),
    scope: async input => {
      parseToolArguments(args, input)
      if (target.issue) throw new ToolError(target.issue)
      const { connection, voice } = target
      const data = connection.provider === 'local' ? '台词、参考音频和逐字稿' : connection.provider === 'sovits' ? '台词、服务端录音路径和参考文本' : connection.provider === 'minimax' ? '台词和音色 ID（首次使用复刻音色可能收取复刻费）' : '台词和音色 ID（可能产生费用）'
      return `${speechProviders[connection.provider]} · ${connection.baseUrl} · ${connection.model} · ${voice.name}。发送${data}。`
    },
    approvalText: {
      fields: input => ({ [textField]: parseToolArguments(args, input).text }),
      execute: (_id, _input, fields, signal) => execute(parseToolArguments(args, { text: fields[textField] }).text, signal),
    },
    tool: {
      approvalPolicy: raw => {
        const { text } = parseToolArguments(args, raw)
        const voice = `${target.voice?.name} · ${target.connection?.model} · ${target.connection?.baseUrl}`
        return { rules: [
          { range: 'resource', durations: ['session'], identity: [text], scope: `相同语音请求「${text.slice(0, 40)}」 · ${voice}`, label: '本会话记住相同语音请求' },
          { range: 'all', durations: ['run', 'session'], identity: [], action: '合成任意台词', scope: `合成任意台词 · ${voice}` },
        ] }
      },
      name: 'generate_speech', label: '合成角色语音', parameters: z.toJSONSchema(args),
      description: '用当前实体的主音色朗读指定台词，生成可播放的音频。不改写回复正文。如有 update_panel 工具，可将合成语音返回的资源 ID 交给 placements。',
      execute: (_id, input, signal) => execute(parseToolArguments(args, input).text, signal!),
    },
  }
}

export function characterSpeech(synthesize?: SynthesizeSpeech): ModuleDefinition<SpeechModuleConfig> {
  return {
    moduleId: speechModuleId, name: '角色语音', version: '1.2.0', configVersion: speechConfigVersion, repeatable: false,
    configSchema: speechModuleConfig, defaultConfig: { voiceId: null, primaryAliases: '', speakers: [] },
    shareBindings: { presetId: 'speech', voiceId: 'voice', speakers: 'cast' },
    globalSettings: { editor: 'speech-service', label: '语音合成', description: '管理语音预设和角色音色。', saveMode: 'global' },
    publishContent: config => [{ key: 'aliases', label: '主音色别名', kind: 'text', value: config.primaryAliases }],
    ...(synthesize && { contributeTools: (config, scope) => [speechTool(config, scope, synthesize)] }),
    editor: {
      category: 'content', description: '用所选音色朗读角色台词，也可按工具授权让模型主动合成语音。', variables: [],
      hints: ['请只使用有权克隆的声音。'],
      groups: [
        { label: '主音色别名', fields: ['primaryAliases'], hint: '可选。帮助指导模型识别角色的其他称呼。' },
        { label: '其他说话人', fields: ['speakers'] },
      ],
      fields: [
        { key: 'presetId', kind: 'speech-preset', label: '语音预设' },
        { key: 'voiceId', kind: 'speech-voice', presetField: 'presetId', label: '主音色' },
        { key: 'primaryAliases', kind: 'text', label: '主音色别名', maxLength: 240, template: false },
        { key: 'speakers', kind: 'speech-cast', presetField: 'presetId', label: '其他说话人' },
      ],
    },
  }
}
