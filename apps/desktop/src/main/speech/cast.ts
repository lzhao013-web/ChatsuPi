import { primarySpeechSpeakerId, type SpeechCastMember, type SpeechModuleConfig, type SpeechSpeakerIds } from '@chatsupi/core/speech'

export function speechCast(entityName: string, config: SpeechModuleConfig) {
  return [{ id: primarySpeechSpeakerId, name: entityName, aliases: config.primaryAliases, voiceId: config.voiceId }, ...config.speakers]
}

export function directorCast(voices: ReturnType<typeof speechCast>): SpeechCastMember[] | undefined {
  return voices.length > 1 ? voices.map(({ id, name, aliases }) => ({ id, name, aliases })) : undefined
}

export function planSpeakerTurns(text: string, voices: ReturnType<typeof speechCast>, speakerIds?: SpeechSpeakerIds) {
  if (voices.length === 1) return [{ voice: voices[0], text }]
  const lines = text.split('\n'), turns: { voice: typeof voices[number]; text: string }[] = []
  if (/<\|speaker:/iu.test(text)) throw new Error('请使用每行的说话人选择器，不要在台词里填写说话人标记。')
  if (!speakerIds || speakerIds.length !== lines.length) throw new Error('请在「生成语音」中确认每行台词的说话人。')
  for (const [index, line] of lines.entries()) {
    const last = turns.at(-1)
    if (!line.trim()) { if (last) last.text += `\n${line}`; continue }
    const voice = voices.find(({ id }) => id === speakerIds[index])
    if (!voice) throw new Error(`第 ${index + 1} 行的说话人未确认或已移除，请在「生成语音」中确认。`)
    if (last?.voice.id === voice.id) last.text += `\n${line}`
    else turns.push({ voice, text: line })
  }
  return turns.map((turn) => ({ ...turn, text: turn.text.trim() }))
}
