const openToClose: Readonly<Record<string, string | undefined>> = { '"': '"', '“': '”', '「': '」', '『': '』' }
const literalTagWithAttributes = /<[a-z][\w-]*(?=\s)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
export type DialogueSpan = { start: number; end: number }

/** 计算单行对白区间，流式末尾允许引号尚未闭合。 */
export function findDialogueSpans(text: string, allowUnclosed = false): DialogueSpan[] {
  // Markdown 中按原文显示的标签也会出现在文本里。屏蔽属性引号，不改变偏移。
  text = text.replace(literalTagWithAttributes, (tag) => tag.replaceAll('"', ' '))
  const spans: DialogueSpan[] = []
  let i = 0
  while (i < text.length) {
    const closeChar = openToClose[text[i]]
    if (!closeChar) { i++; continue }
    const start = i
    const stack = [closeChar]
    let j = i + 1
    let closedAt = -1
    while (j < text.length) {
      const ch = text[j]
      if (ch === '\n') break
      if (ch === stack[stack.length - 1]) {
        stack.pop()
        if (stack.length === 0) { closedAt = j; break }
      } else {
        // 对白内的半角双引号也可能是英寸符号，不另开一层。
        const close = ch !== '"' && openToClose[ch]
        if (close && close !== stack[stack.length - 1]) stack.push(close)
      }
      j++
    }
    if (closedAt !== -1) {
      if (closedAt > start + 1) spans.push({ start, end: closedAt + 1 })
      i = closedAt + 1
    } else if (allowUnclosed && j === text.length && text.length > start + 1) {
      spans.push({ start, end: text.length })
      break
    } else {
      i++
    }
  }
  return spans
}
