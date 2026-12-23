import type { SpeechSpeakerIds } from '@chatsupi/core/speech'

// 从编辑区两端对齐未修改的行。相同台词增删后两端重叠时，不猜是哪一行。
export function keepSpeakers(previous: string, next: string, speakers: SpeechSpeakerIds): SpeechSpeakerIds {
  if (!speakers.length) return []
  const before = previous.trim().split('\n'), after = next.trim().split('\n')
  const length = Math.min(before.length, after.length), offset = before.length - after.length
  let head = 0, tail = 0
  while (head < length && before[head] === after[head]) head++
  while (tail < length && before.at(-tail - 1) === after.at(-tail - 1)) tail++
  return after.map((line, i) => {
    if (!line.trim()) return null
    const left = i < head, right = i >= after.length - tail
    if (offset && (left && i >= length - tail || right && i + offset < head)) return null
    return left ? speakers[i] ?? null : right ? speakers[i + offset] ?? null : null
  })
}
