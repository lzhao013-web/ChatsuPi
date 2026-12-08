import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { FileAccess, FileAccessError } from './access'
import { OUTPUT_BYTES } from '../text-window'

export const readArgs = z.object({
  path: z.string().min(1).max(4096).describe('Text file path, relative to the session workspace or absolute within it.'),
  offset: z.number().int().positive().optional().describe('1-based starting line.'),
  column: z.number().int().positive().optional().describe('1-based UTF-16 column on the starting line. Copy next to continue long lines.'),
  limit: z.number().int().positive().optional().describe('Requested line count; default 2000. Output also has a 50 KiB page budget.'),
}).strict()
export const listArgs = z.object({
  path: z.string().max(4096).default('.').describe('Directory path, relative to the session workspace or absolute within it. Default: workspace root.'),
  offset: z.number().int().nonnegative().optional().describe('0-based entry offset. Copy nextOffset to continue.'),
  limit: z.number().int().positive().optional().describe('Requested entry count; default 500. Output also has a 50 KiB page budget.'),
}).strict()

export async function readFileRange(access: FileAccess, args: z.infer<typeof readArgs>, signal?: AbortSignal) {
  const offset = args.offset ?? 1, requestedColumn = args.column ?? 1, limit = args.limit ?? 2000
  let line = 1, column = 1, text = '', bytes = 0, start = { offset, column: requestedColumn }
  let started = false
  for await (const chunk of access.text(args.path, signal)) for (const character of chunk) {
    if (line === offset && column < requestedColumn && character === '\n') throw new FileAccessError('起始列超出该行范围')
    if (line > offset || (line === offset && column >= requestedColumn)) {
      if (!started) { start = { offset: line, column }; started = true }
      const size = Buffer.byteLength(character, 'utf8')
      if (line - offset >= limit || bytes + size > OUTPUT_BYTES) return { path: args.path, text, start, next: { offset: line, column }, truncated: true }
      text += character; bytes += size
    }
    if (character === '\n') { line++; column = 1 } else column += character.length
  }
  if (!started && (offset > line || (offset === line && requestedColumn > column))) throw new FileAccessError('起始位置超出文件范围')
  return { path: args.path, text, start, next: null, truncated: false }
}

export async function listDirectory(access: FileAccess, args: z.infer<typeof listArgs>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const names = await access.list(args.path), offset = args.offset ?? 0, limit = args.limit ?? 500
  const entries: { name: string; kind: 'directory' | 'file' | 'other' }[] = []
  let index = offset, bytes = 0
  for (; index < names.length && entries.length < limit; index++) {
    signal?.throwIfAborted()
    const name = names[index], info = await stat(await access.path(`${args.path}/${name}`))
    const entry = { name, kind: info.isDirectory() ? 'directory' as const : info.isFile() ? 'file' as const : 'other' as const }
    const size = Buffer.byteLength(JSON.stringify(entry), 'utf8')
    if (bytes + size > OUTPUT_BYTES) break
    entries.push(entry); bytes += size
  }
  const nextOffset = index < names.length ? index : null
  return { path: args.path, entries, total: names.length, offset, nextOffset, truncated: nextOffset !== null }
}
