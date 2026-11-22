const hidden = '<已隐藏>'
const detailLimit = 4000

/** 只处理 SDK 的错误文字，不序列化 SDK 对象、请求或响应头。 */
export function sanitizeFailureDetail(detail: string | undefined, apiKey: string | undefined): string | undefined {
  if (!detail) return undefined
  let text = detail
  if (apiKey) {
    const encoded = new URLSearchParams({ key: apiKey }).toString().slice('key='.length)
    for (const spelling of new Set([apiKey, JSON.stringify(apiKey).slice(1, -1), encoded, encoded.replace(/\+/g, '%20')])) {
      text = text.replaceAll(spelling, hidden)
    }
  }
  text = text
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/~=:%-]+/gi, (value) => `${value.split(/\s/, 1)[0]} ${hidden}`)
    .replace(/\b(?:ya29\.[\w.-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, hidden)
    .replace(/(["']?\b(?:x-goog-api-key|x-api-key|api[-_]?key|key|authorization|(?:access|refresh|id)[-_]?token|client[-_]?secret)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,&;\]}]+)/gi, `$1${hidden}`)
    .replace(/(https?:\/\/)[^/\s@"'?#]+@/gi, `$1${hidden}@`)
    .trim()
  return text.length > detailLimit ? `${text.slice(0, detailLimit)}…（已截断）` : text || undefined
}
