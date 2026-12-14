import { expect, it } from 'vitest'
import { parseRandomSourceFile } from './settings/random-source-import'

const bytes = (text: string) => new TextEncoder().encode(text).buffer

it('JSON 和逐行文本均可导入带权选项，缺省权重为 1，保留字面宏', () => {
  const entries = [{ text: '海边', weight: 1 }, { text: '{{user}}', weight: 3 }, { text: '林间', weight: 0 }]
  const json = JSON.stringify([' 海边 ', ...entries.slice(1)])
  expect(parseRandomSourceFile('旅行.JSON', bytes(json))).toMatchObject({ name: '旅行', entries })
  expect(parseRandomSourceFile('旅行.txt', bytes('\uFEFF海边\r\n\r\n{{user}}\t3\n林间\t0'))).toMatchObject({ name: '旅行', entries })
})

it('导入拒绝无效编码、重复选项和非法权重，不跳过有问题的行', () => {
  expect(() => parseRandomSourceFile('旅行.txt', new Uint8Array([0xff]).buffer)).toThrow('UTF-8')
  expect(() => parseRandomSourceFile('旅行.txt', bytes('海边\n 海边 '))).toThrow('第 2 项与前面的选项重复')
  expect(() => parseRandomSourceFile('旅行.tsv', bytes('海边\n\n山顶\t三'))).toThrow('第 3 行')
  expect(() => parseRandomSourceFile('旅行.json', bytes('[{"text":"山顶","weight":-1}]'))).toThrow('第 1 项：权重')
})
