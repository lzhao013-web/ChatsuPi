import { stat } from 'node:fs/promises'
import { basename, matchesGlob, relative, resolve } from 'node:path'
import { z } from 'zod'
import { FileAccess, FileAccessError } from './access'
import { endBoundary, OUTPUT_BYTES, startBoundary } from '../text-window'

export const searchArgs = z.object({
  query: z.string().min(1).describe('Case-sensitive literal text within a line.'),
  path: z.string().max(4096).default('.').describe('File or directory path, relative to the session workspace or absolute within it. Default: workspace root.'),
  glob: z.string().min(1).optional().describe('File glob relative to path; patterns without / match basenames.'),
  offset: z.number().int().nonnegative().optional().describe('0-based matching-line offset in the current files. Copy nextOffset to continue.'),
  limit: z.number().int().positive().default(30).describe('Requested result count. Output also has a 50 KiB page budget.'),
}).strict()
interface Match { path: string; line: number; column: number; text: string; textStartColumn: number; textTruncated: boolean }

/** 滑动窗口只保留可能跨块的查询和命中附近文本，不把超长行完整装入内存。 */
async function* matchingLines(access: FileAccess, path: string, query: string, signal?: AbortSignal): AsyncGenerator<Omit<Match, 'path'>> {
  let pending = '', line = 1, base = 0, matched = false
  const excerpt = (text: string, at: number, complete: boolean) => {
    const start = startBoundary(text, Math.max(0, at - 160)), end = endBoundary(text, Math.min(text.length, start + 500))
    return { line, column: base + at + 1, text: text.slice(start, end), textStartColumn: base + start + 1, textTruncated: base > 0 || start > 0 || end < text.length || !complete }
  }
  for await (const chunk of access.text(path, signal)) {
    pending += chunk
    while (true) {
      const newline = pending.indexOf('\n')
      if (newline >= 0) {
        const text = pending.slice(0, newline), at = matched ? -1 : text.indexOf(query)
        if (at >= 0) yield excerpt(text, at, true)
        pending = pending.slice(newline + 1); line++; base = 0; matched = false
        continue
      }
      if (matched) { base += pending.length; pending = ''; break }
      const at = pending.indexOf(query)
      const start = Math.max(0, at - 160)
      if (at >= 0 && pending.length > Math.max(at + query.length, start + 500)) {
        yield excerpt(pending, at, false)
        matched = true; base += pending.length; pending = ''
      } else {
        const cut = startBoundary(pending, at >= 0 ? start : Math.max(0, pending.length - query.length - 160))
        base += cut; pending = pending.slice(cut)
      }
      break
    }
  }
  if (!matched) {
    const at = pending.indexOf(query)
    if (at >= 0) yield excerpt(pending, at, true)
  }
}

export async function searchFiles(access: FileAccess, args: z.infer<typeof searchArgs>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const root = await access.path(args.path), workspace = await access.root(), rootInfo = await stat(root), pending = [root]
  const matches: Match[] = []
  const offset = args.offset ?? 0
  let examined = 0, skipped = 0, seen = 0, bytes = 0, hasMore = false
  scan: while (pending.length) {
    signal?.throwIfAborted()
    const path = pending.pop()!, info = await stat(await access.path(path))
    examined++
    if (info.isDirectory()) {
      const names = await access.list(path)
      for (let index = names.length - 1; index >= 0; index--) pending.push(resolve(path, names[index]))
      continue
    }
    if (!info.isFile()) { skipped++; continue }
    const name = (rootInfo.isFile() ? basename(path) : relative(root, path)).replaceAll('\\', '/')
    if (args.glob && !matchesGlob(args.glob.includes('/') ? name : basename(path), args.glob)) continue
    try {
      for await (const hit of matchingLines(access, path, args.query, signal)) {
        if (seen++ < offset) continue
        const match = { path: relative(workspace, path).replaceAll('\\', '/'), ...hit }, size = Buffer.byteLength(JSON.stringify(match), 'utf8')
        if (matches.length >= args.limit || bytes + size > OUTPUT_BYTES) { hasMore = true; break scan }
        matches.push(match); bytes += size
      }
    } catch (error) {
      if (signal?.aborted || !(error instanceof FileAccessError)) throw error
      skipped++
    }
  }
  const nextOffset = hasMore ? offset + matches.length : null
  return { matches, examined, skipped, offset, nextOffset, truncated: hasMore || matches.some((match) => match.textTruncated),
    notice: '字面量行搜索排除链接和受保护名称，排除项不计入 skipped。没有匹配仅代表实际搜索的范围。不限制目录深度或扫描总数。复制 nextOffset 续页，把命中的 line/column 用作 read_file 的 offset/column 可读取原文。' }
}
