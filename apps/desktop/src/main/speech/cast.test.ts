import { describe, expect, it } from 'vitest'
import { speechModuleConfig } from '@chatsupi/core/speech'
import { directorCast, planSpeakerTurns, speechCast } from './cast'

const id = '7d58ff82-c0c0-4adc-8d5c-28825811d410'
const config = speechModuleConfig.parse({ voiceId: null, primaryAliases: '', speakers: [
  { id, name: '配角', aliases: '别名', voiceId: null },
] })
const cast = speechCast('主角', config)

describe('多说话人语音', () => {
  it('只给指导模型说话人名称与别名，连续同一音色合成一轮', () => {
    expect(directorCast(cast)).toEqual([{ id: 'primary', name: '主角', aliases: '' }, { id, name: '配角', aliases: '别名' }])
    const turns = planSpeakerTurns('你来了。\n好久不见。\n\n等了很久吗？\n没有。', cast, ['primary', 'primary', null, id, 'primary'])
    expect(turns.map(({ voice, text }) => [voice.id, text])).toEqual([
      ['primary', '你来了。\n好久不见。'], [id, '等了很久吗？'], ['primary', '没有。'],
    ])
  })

  it('说话人未确认或已移除时不猜音色', () => {
    const text = '你来了。\n好久不见。'
    expect(() => planSpeakerTurns(text, cast, ['primary', null])).toThrow('第 2 行的说话人未确认')
    expect(() => planSpeakerTurns(text, cast, ['primary', 'missing'])).toThrow('第 2 行的说话人未确认')
  })

  it('只有主说话人时不需要分配说话人', () => {
    const voices = speechCast('主角', speechModuleConfig.parse({ voiceId: null, primaryAliases: '', speakers: [] }))
    expect(directorCast(voices)).toBeUndefined()
    expect(planSpeakerTurns('台词。', voices)).toEqual([{ voice: voices[0], text: '台词。' }])
  })
})
