import { constants } from 'node:fs'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createTwoFilesPatch, OMIT_HEADERS } from 'diff'
import { z } from 'zod'
import { LocalPreviewError, type PreparedToolChange, type ReviewableTool, type ToolContribution } from '@chatsupi/core/modules'
import { FileAccess, FileAccessError } from './access'

const pathArg = z.string().min(1).max(4096).describe('Relative file path under the session workspace. The parent directory must already exist.')
const createArgs = z.strictObject({ path: pathArg, content: z.string() })
const editArgs = z.strictObject({ path: pathArg, edits: z.array(z.strictObject({ oldText: z.string().min(1), newText: z.string() })).min(1) })
const maxBytes = 4 * 1024 * 1024
const conflict = () => new FileAccessError('文件自预览后已变更，请重新读取并提出修改')
const result = (path: string, action: string) => ({ content: [{ type: 'text' as const, text: `${action}：${path}` }], details: undefined })
function hasCode(error: unknown, code: string) { return error instanceof Error && 'code' in error && error.code === code }
function checkSize(bytes: number) { if (bytes > maxBytes) throw new FileAccessError('文件写入预览最多支持 4 MiB 的 UTF-8 文本') }
function checkText(text: string) {
  if (text.includes('\0') || /\p{Surrogate}/u.test(text)) throw new FileAccessError('写入内容必须是有效的 UTF-8 文本，不能包含空字符')
}

async function readSnapshot(path: string, mode: 'preview' | 'commit', signal?: AbortSignal) {
  signal?.throwIfAborted()
  const entry = await lstat(path, { bigint: true })
  if (!entry.isFile() || entry.nlink !== 1n) throw new FileAccessError('仅可修改普通文本文件，不支持符号链接或硬链接')
  // 预览只读。提交时用可写句柄验证实际权限，不以目录可改名代替文件可写。
  const flags = mode === 'preview' ? constants.O_RDONLY : constants.O_RDWR
  let handle
  try { handle = await open(path, flags | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)) }
  catch (error) {
    if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM')) throw new FileAccessError(mode === 'commit' ? '文件不可写，请检查文件权限' : '文件不可读，请检查文件权限')
    throw error
  }
  try {
    const info = await handle.stat({ bigint: true })
    if (info.dev !== entry.dev || info.ino !== entry.ino || info.ctimeNs !== entry.ctimeNs) throw conflict()
    checkSize(Number(info.size))
    const data = Buffer.alloc(Number(info.size))
    for (let offset = 0; offset < data.length;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw conflict()
      offset += bytesRead
    }
    const after = await handle.stat({ bigint: true })
    if (after.ctimeNs !== info.ctimeNs || after.size !== info.size) throw conflict()
    if (data.includes(0)) throw new FileAccessError('不支持二进制文件')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) }
    catch { throw new FileAccessError('只支持 UTF-8 文本') }
    return { info, text }
  } finally { await handle.close() }
}

/** 仅统一 CRLF 与 LF 来定位原文。替换仍拼接到原始文本上，未改部分不经规范化。 */
function replaceText(source: string, edits: z.infer<typeof editArgs>['edits']) {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '', original = source.slice(bom.length)
  const normalized = original.replaceAll('\r\n', '\n')
  const matches = edits.map(({ oldText, newText }, index) => {
    checkText(oldText); checkText(newText)
    const needle = oldText.replaceAll('\r\n', '\n'), start = normalized.indexOf(needle)
    if (start < 0) throw new FileAccessError(`第 ${index + 1} 处原文未匹配，请重新读取文件`)
    if (normalized.indexOf(needle, start + 1) >= 0) throw new FileAccessError(`第 ${index + 1} 处原文匹配不唯一，请补充上下文`)
    return { start, end: start + needle.length, text: newText.replaceAll('\r\n', '\n') }
  }).sort((a, b) => a.start - b.start)
  let crlf = original.indexOf('\r\n'), skipped = 0
  const rawOffset = (pos: number) => {
    while (crlf !== -1 && crlf - skipped < pos) { skipped++; crlf = original.indexOf('\r\n', crlf + 2) }
    return pos + skipped
  }
  const parts = [bom]; let position = 0
  for (const [i, match] of matches.entries()) {
    if (i > 0 && matches[i - 1].end > match.start) throw new FileAccessError('多处修改的原文重叠，请合并重叠的替换')
    const start = rawOffset(match.start)
    let lf = original.indexOf('\n', start); if (lf === -1) lf = original.lastIndexOf('\n', start)
    const insert = lf > 0 && original[lf - 1] === '\r' ? match.text.replaceAll('\n', '\r\n') : match.text
    parts.push(original.slice(position, start), insert)
    position = rawOffset(match.end)
  }
  parts.push(original.slice(position))
  const next = parts.join('')
  if (next === source) throw new FileAccessError('替换未产生任何修改')
  checkSize(Buffer.byteLength(next))
  return next
}

async function prepareCreate(access: FileAccess, { path, content }: z.infer<typeof createArgs>): Promise<PreparedToolChange> {
  checkText(content); checkSize(Buffer.byteLength(content))
  const target = await access.writeTarget(path)
  try { await lstat(target); throw new FileAccessError('目标已存在，新建文件不会覆盖它') }
  catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
  return { preview: { kind: 'create', path, text: content }, apply: async signal => {
    const dest = await access.writeTarget(path)
    if (dest !== target) throw conflict()
    signal?.throwIfAborted()
    let handle
    try { handle = await open(dest, 'wx') }
    catch (error) { if (hasCode(error, 'EEXIST')) throw new FileAccessError('目标已存在，未覆盖文件'); throw error }
    try { await handle.writeFile(content) }
    catch { throw new FileAccessError('新文件已创建，但正文未能写完。请先检查磁盘上的文件') }
    finally { await handle.close() }
    return result(path, '已新建文件')
  } }
}

async function prepareEdit(access: FileAccess, { path, edits }: z.infer<typeof editArgs>, signal?: AbortSignal): Promise<PreparedToolChange> {
  const candidate = await access.writeTarget(path)
  let before, target: string
  try {
    target = await access.path(candidate)
    before = await readSnapshot(target, 'preview', signal)
  } catch (error) { if (hasCode(error, 'ENOENT')) throw new FileAccessError('目标文件不存在，请检查路径或使用 create_file 新建'); throw error }
  const next = replaceText(before.text, edits)
  const diff = createTwoFilesPatch(path, path, before.text, next, undefined, undefined, { context: 2, headerOptions: OMIT_HEADERS, maxEditLength: 2048 })
  if (diff === undefined || Buffer.byteLength(diff) > maxBytes) throw new FileAccessError('本次差异过大，请拆成较小的修改再提交')
  return { preview: { kind: 'edit', path, text: diff }, apply: async signal => {
    // 每次提交都重新解析路径。等待用户批准期间不占用锁或打开的文件句柄。
    let dest: string
    try { dest = await access.path(await access.writeTarget(path)) }
    catch (error) { if (hasCode(error, 'ENOENT')) throw conflict(); throw error }
    if (dest !== target) throw conflict()
    const lock = `${before.info.dev}:${before.info.ino}`
    if (committing.has(lock)) throw new FileAccessError('另一次修改正在写入这个文件，请重新读取后再试')
    committing.add(lock)
    try {
      signal?.throwIfAborted()
      const temp = join(dirname(dest), `.chatsupi-${randomUUID()}.tmp`)
      const handle = await open(temp, 'wx', 0o600)
      let published = false
      try {
        try { await handle.writeFile(next, { signal }); await handle.chmod(Number(before.info.mode & 0o777n)) } finally { await handle.close() }
        const current = await readSnapshot(await access.path(target), 'commit', signal)
        if (current.info.dev !== before.info.dev || current.info.ino !== before.info.ino || current.info.ctimeNs !== before.info.ctimeNs || current.text !== before.text) throw conflict()
        signal?.throwIfAborted()
        await rename(temp, dest); published = true
      } finally { if (!published) await unlink(temp) }
    } finally { committing.delete(lock) }
    return result(path, '已修改文件')
  } }
}
const committing = new Set<string>()

// 预览可以在本机读取原文，但不能借由错误结果向模型披露文件状态或匹配情况。
function localPreviewError(error: unknown): never {
  throw new LocalPreviewError(error instanceof FileAccessError ? error.message : '无法准备文件预览，请检查文件和目录权限。')
}

export function writeTools(access: FileAccess, config: { create?: boolean; edit?: boolean }): ToolContribution<ReviewableTool>[] {
  const scope = () => access.root(), tools: ToolContribution<ReviewableTool>[] = []
  if (config.create) tools.push({ toolId: 'create', scope, tool: {
    name: 'create_file', label: '新建文本文件', description: 'Create a new UTF-8 text file in an existing workspace directory. Never overwrites. The user reviews its content before creation.',
    parameters: z.toJSONSchema(createArgs), prepareChange: raw => prepareCreate(access, createArgs.parse(raw)).catch(localPreviewError),
  } })
  if (config.edit) tools.push({ toolId: 'edit', scope, tool: {
    name: 'edit_file', label: '修改文本文件', description: 'Propose one or more exact, unique, non-overlapping replacements in one existing UTF-8 file. All oldText values match the same original. LF and CRLF are equivalent for matching. The user reviews the diff before writing.',
    parameters: z.toJSONSchema(editArgs), prepareChange: (raw, signal) => prepareEdit(access, editArgs.parse(raw), signal).catch(localPreviewError),
  } })
  return tools
}
