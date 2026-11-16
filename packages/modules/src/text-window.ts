export const OUTPUT_BYTES = 50 * 1024

export function textEnd(text: string, start: number, characters: number, maxBytes = OUTPUT_BYTES): number {
  let end = start, bytes = 0
  for (const character of text.slice(start)) {
    const size = Buffer.byteLength(character, 'utf8')
    if ((end > start && end - start + character.length > characters) || bytes + size > maxBytes) break
    end += character.length; bytes += size
  }
  return end
}

export function startBoundary(text: string, index: number): number {
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff ? index + 1 : index
}
export function endBoundary(text: string, index: number): number {
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index
}
