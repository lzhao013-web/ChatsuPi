import { expect, it } from 'vitest'
import { keepSpeakers } from './speech-lines'

it('编辑、插入和删除台词只保留位置能确定的说话人，空白行不占用音色', () => {
  const text = '甲\n乙\n丙', ids = ['a', 'b', 'c']
  expect(keepSpeakers(text, '甲\n丁\n丙', ids)).toEqual(['a', null, 'c'])
  expect(keepSpeakers(text, '甲\n丁\n\n乙\n丙', ids)).toEqual(['a', null, null, 'b', 'c'])
  expect(keepSpeakers(text, '\n乙\n丙\n', ids)).toEqual(['b', 'c'])
  expect(keepSpeakers('甲\n乙\n乙\n丙', text, ['a', 'b', 'd', 'c'])).toEqual(['a', null, 'c'])
})
