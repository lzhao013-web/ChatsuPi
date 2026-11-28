// Drama 3 每帧 2048 个采样点。以下是切分预算的估算，不是服务端真实上下文用量。
const framesPerSecond = 44_100 / 2048
const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const protectedText = /\[[^\]\r\n]*\]|<\|[^<>\r\n]+\|>|\p{Nd}+(?:[.,:/-]\p{Nd}+)+(?:[%％])?|[\p{Script=Latin}\p{Nd}]+(?:['’-][\p{Script=Latin}\p{Nd}]+)*/gu
const opening = new Set([...`“「『‘（([{《〈`])
const closing = new Set([...`”」』’）)]}》〉"`])
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

interface Atom { text: string; end: number; frames: number; tag?: boolean }
export interface DramaPart { text: string; maxTokens: number }

function atoms(text: string): Atom[] {
  const result: Atom[] = []
  const plain = (part: string, offset: number) => {
    for (const { segment, index, isWordLike } of wordSegmenter.segment(part)) {
      if (isWordLike || /^\s+$/u.test(segment)) {
        const frames = isWordLike ? Array.from(segment).reduce((sum, char) => sum + (cjk.test(char) ? 7 : 3), 0)
          : segment.includes('\n') ? 8 : 0
        result.push({ text: segment, end: offset + index + segment.length, frames })
      } else {
        let end = offset + index
        for (const char of segment) {
          end += char.length
          result.push({ text: char, end, frames: /[。！？!?；;…]/u.test(char) ? 9 : /[，、,:：.]/u.test(char) ? 5 : 0 })
        }
      }
    }
  }
  let cursor = 0
  for (const match of text.matchAll(protectedText)) {
    const value = match[0], index = match.index
    if (index > cursor) plain(text.slice(cursor, index), cursor)
    cursor = index + value.length
    const tag = value.startsWith('[') || value.startsWith('<|')
    result.push({ text: value, end: cursor, frames: tag ? value.startsWith('<|') ? 0 : 32 : Array.from(value).length * 3, tag })
  }
  if (cursor < text.length) plain(text.slice(cursor), cursor)
  return result
}

function strength(items: Atom[], index: number): number {
  const current = items[index - 1], next = items[index]
  // 不把分隔符、闭引号或连续的省略号甩给下一段，也不把开引号或前置表演标签留在上一段。
  if (!next || closing.has(next.text) || /^[\s。！？!?；;，、,:：.…]/u.test(next.text)) return 0
  let previous = index - 1
  while (previous >= 0 && /^\s+$/u.test(items[previous].text)) previous--
  if (previous < 0 || items[previous].tag || opening.has(items[previous].text)) return 0
  if (/\n\s*\n/u.test(current.text)) return 6
  if (current.text.includes('\n')) return 5
  if (closing.has(items[previous].text)) return 4
  if (/[。！？!?.…]$/u.test(items[previous].text)) return 3
  if (/[；;，、,:：]$/u.test(items[previous].text)) return 2
  if (/\s/u.test(current.text) || cjk.test(current.text) && cjk.test(next.text)) return 1
  return 0
}

const budget = (frames: number) => Math.max(112, Math.ceil(frames * 1.18 + 32))

export function planDramaSpeech(text: string, referenceSeconds: number, transcriptLength: number): DramaPart[] {
  const items = atoms(text)
  // 参考越长越保守。给模型模板、参考转写及分段上下文留余量，避免把硬限制当作可用容量。
  const target = Math.max(300, Math.min(640, Math.floor(740 - referenceSeconds * framesPerSecond / 2 - Math.min(110, transcriptLength / 3))))
  const totals = [0]
  for (const item of items) totals.push(totals.at(-1)! + item.frames)
  const parts: DramaPart[] = []
  for (let start = 0; start < items.length;) {
    const base = totals[start], remaining = totals.at(-1)! - base
    let end = items.length
    if (budget(remaining) > target) {
      let natural = 0, latest = 0, highest = 0
      for (let index = start + 1; index < items.length; index++) {
        const frames = totals[index] - base, boundary = strength(items, index)
        if (budget(frames) > target && latest) break
        if (!boundary || !frames) continue
        latest = index
        if (budget(frames) >= target * 0.6 && boundary >= highest) { natural = index; highest = boundary }
        if (budget(frames) > target) break
      }
      end = natural || latest || end
      // 不为最后几个字单独开一次请求，允许略超规划预算。
      if (totals.at(-1)! - totals[end] <= 48 && budget(remaining) <= target + 64) end = items.length
    }
    const part = text.slice(start ? items[start - 1].end : 0, items[end - 1].end)
    parts.push({ text: part, maxTokens: budget(totals[end] - base) })
    start = end
  }
  return parts
}

export function splitDramaPart(part: DramaPart): [DramaPart, DramaPart] | undefined {
  const items = atoms(part.text), total = items.reduce((sum, item) => sum + item.frames, 0)
  let frames = 0, winner: { end: number; frames: number; score: number } | undefined
  for (let index = 1; index < items.length; index++) {
    frames += items[index - 1].frames
    const boundary = strength(items, index), distance = Math.abs(frames / total - 0.5)
    if (!boundary || distance > 0.28 || Math.min(frames, total - frames) < 20) continue
    const score = boundary - distance * 4
    if (!winner || score > winner.score) winner = { end: items[index - 1].end, frames, score }
  }
  if (!winner) return undefined
  return [
    { text: part.text.slice(0, winner.end), maxTokens: budget(winner.frames) },
    { text: part.text.slice(winner.end), maxTokens: budget(total - winner.frames) },
  ]
}
