import { expect, it } from 'vitest'
import { Tiktoken } from 'js-tiktoken/lite'
import { kimiPattern, loadFamilyCounter } from './tokenizer-assets'

it('Kimi 的字节合并、同优先级最左匹配、预分词边界和字面特殊标记与原实现一致', async () => {
  const bytes = Array.from({ length: 256 }, (_, value) => Buffer.from([value]))
  const words = ['aa', 'aab', 'ab', 'bb', 'aaa', '123', '1234', '中', '中文', '文', '✨', '中a', ' <', '<|endoftext|>']
  for (const word of words) {
    const b = Buffer.from(word)
    for (let length = 2; length <= b.length; length++) bytes.push(b.subarray(0, length))
  }
  const vocab = [...new Set(bytes.map(b => b.toString('base64')))]
  const data = Buffer.from(vocab.map((token, i) => `${token} ${i}\n`).join(''))
  const reference = new Tiktoken({ pat_str: kimiPattern, special_tokens: {}, bpe_ranks: `! 0 ${vocab.join(' ')}` })
  const count = await loadFamilyCounter('kimi', data)
  const cases = ['', 'aaaaab', '中文中a1234', '12345ABC abc中文✨', ' <|endoftext|>\r\n', '😀\ud800\uFEFF\0', 'a'.repeat(257) + 'b']
  for (let i = 1; i <= 100; i++) cases.push(i.toString(2).replaceAll('0', 'a').replaceAll('1', 'b') + 'aaaab')
  for (const text of cases) expect(count(text)).toBe(reference.encode(text, [], []).length)
  expect(count('中a')).toBe(2)
  expect(count('1234')).toBe(2)
})
