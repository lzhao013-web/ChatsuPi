import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { createReadTool, createLsTool } from '@earendil-works/pi-coding-agent'
import { ToolError, type ModuleDefinition, type ToolContribution } from '@chatsupi/core/modules'

const MAX_FILE = 2 * 1024 * 1024
const blocked = (part: string) => /^(?:\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|node_modules|credentials)$/i.test(part) || /^\.env(?:\.|$)/i.test(part) || /\.(?:pem|key|pfx|p12)$/i.test(part)
export class FileAccessError extends ToolError {}
export class FileAccess {
  private canonicalRoot: Promise<string> | null = null
  constructor(private readonly directory: string) {}
  root(): Promise<string> { return this.canonicalRoot ??= this.resolveRoot() }
  private async resolveRoot(): Promise<string> {
    if (!isAbsolute(this.directory) || this.directory.startsWith('\\\\') || this.directory.startsWith('//') || resolve(this.directory) === parse(resolve(this.directory)).root) throw new FileAccessError('请选择明确的绝对目录，不能授权整个磁盘')
    const root = await realpath(this.directory)
    if (root.split(/[\\/]/).some(blocked)) throw new FileAccessError('工作目录属于受保护路径')
    if (!(await stat(root)).isDirectory()) throw new FileAccessError('工作目录不存在或不是目录')
    return root
  }
  async path(value: string): Promise<string> {
    const root = await this.root()
    const target = resolve(root, value)
    const rel = relative(root, target)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || rel.split(sep).some((part) => part.includes(':') || blocked(part))) throw new FileAccessError('路径不在授权范围内或属于受保护内容')
    let current = root
    for (const part of rel.split(sep).filter(Boolean)) {
      current = resolve(current, part)
      if ((await lstat(current)).isSymbolicLink()) throw new FileAccessError('首版不读取符号链接或目录联接')
    }
    const actual = await realpath(target)
    const actualRel = relative(root, actual)
    if (isAbsolute(actualRel) || actualRel === '..' || actualRel.startsWith(`..${sep}`)) throw new FileAccessError('真实路径越过授权目录')
    return actual
  }
  async read(value: string, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted()
    const path = await this.path(value)
    const handle = await open(path, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > MAX_FILE) throw new FileAccessError('只读取不超过 2 MiB 的普通文本文件')
      const buffer = Buffer.alloc(MAX_FILE + 1)
      let bytesRead = 0
      while (bytesRead < buffer.length) {
        signal?.throwIfAborted()
        const part = await handle.read(buffer, bytesRead, buffer.length - bytesRead, null)
        if (!part.bytesRead) break
        bytesRead += part.bytesRead
      }
      signal?.throwIfAborted()
      if (bytesRead > MAX_FILE) throw new FileAccessError('文件超过 2 MiB')
      const bytes = buffer.subarray(0, bytesRead)
      if (bytes.includes(0)) throw new FileAccessError('不支持二进制文件')
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new FileAccessError('首版只支持 UTF-8 文本') }
      return bytes
    } finally { await handle.close() }
  }
  async list(value: string): Promise<string[]> {
    const path = await this.path(value)
    const entries = await readdir(path, { withFileTypes: true })
    if (entries.length > 10_000) throw new FileAccessError('目录条目超过 10000，请缩小范围')
    return entries.filter((entry) => !entry.isSymbolicLink() && !blocked(entry.name)).map((entry) => entry.name).sort()
  }
}
const configSchema = z.object({ read: z.boolean(), list: z.boolean(), search: z.boolean() }).strict()
const readArgs = z.object({ path: z.string().min(1).max(4096), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(2000).optional() }).strict()
const listArgs = z.object({ path: z.string().max(4096).default('.'), limit: z.number().int().min(1).max(500).optional() }).strict()
const searchArgs = z.object({ query: z.string().min(1).max(200), path: z.string().max(4096).default('.'), limit: z.number().int().min(1).max(100).default(30) }).strict()

export async function searchFiles(access: FileAccess, args: z.infer<typeof searchArgs>, signal: AbortSignal) {
  const root = await access.path(args.path)
  const queue = [{ path: root, depth: 0 }]
  const matches: { path: string; line: number; text: string }[] = []
  let examined = 0, skipped = 0, truncated = false, bytes = 0
  while (queue.length && !truncated) {
    signal.throwIfAborted()
    const current = queue.shift()!
    for (const name of await access.list(current.path)) {
      signal.throwIfAborted()
      if (++examined > 1000) { truncated = true; break }
      const path = await access.path(resolve(current.path, name))
      const info = await lstat(path)
      if (info.isDirectory()) {
        if (current.depth < 8) queue.push({ path, depth: current.depth + 1 }); else skipped++
        continue
      }
      if (!info.isFile() || info.size > MAX_FILE) { skipped++; continue }
      let text: string
      try { text = (await access.read(path, signal)).toString('utf8') } catch (error) {
        if (signal.aborted) throw error
        if (!(error instanceof FileAccessError)) throw error
        skipped++; continue
      }
      for (const [index, line] of text.split('\n').entries()) {
        if (!line.includes(args.query)) continue
        if (matches.length >= args.limit || bytes >= 24_000) { truncated = true; break }
        const excerpt = line.slice(0, 500)
        bytes += excerpt.length
        matches.push({ path: relative(root, path), line: index + 1, text: excerpt })
      }
      if (truncated) break
    }
  }
  return { matches, examined, skipped, truncated, notice: '字面量搜索。忽略受保护名称、链接和不支持的文件，最多检查 1000 个条目、8 层目录。行超过 500 字符时截取前段。' }
}
export const fileTools: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'file-tools', name: '文件工具', version: '2.0.0', configVersion: 2, repeatable: false,
  configSchema, defaultConfig: { read: true, list: true, search: true },
  editor: { description: '读取、列出和搜索会话工作目录内的文本。', category: 'tools', variables: [],
    hints: ['工作目录在会话设置中选择。这里仅配置实体提供的文件工具能力。', '调用前仍需批准，忽略链接及受保护内容，结果将发送给所选模型。'],
    fields: [{ key: 'read', label: '读取文本', kind: 'boolean' }, { key: 'list', label: '列出目录', kind: 'boolean' }, { key: 'search', label: '字面量搜索', kind: 'boolean' }] },
  contributeContext: () => [],
  contributeTools: (config, session) => {
    const access = new FileAccess(session.workspaceDirectory ?? '')
    const scope = async (args: unknown) => {
      const path = z.object({ path: z.string().optional() }).parse(args).path ?? '.'
      await access.path(path)
      return `只读目录 ${await access.root()}，结果会发送给当前模型。排除链接及已知敏感名称，不是操作系统沙箱。`
    }
    const tools: ToolContribution[] = []
    if (config.read) {
      tools.push({ toolId: 'read', scope, tool: { name: 'read_file', label: '读取文本文件', description: 'Read UTF-8 text inside the authorized directory. No binary, links or protected files. Maximum 2 MiB.', parameters: z.toJSONSchema(readArgs, { io: 'input' }),
        execute: async (id, input, signal, update) => {
          const args = readArgs.parse(input)
          const tool = createReadTool(await access.root(), { autoResizeImages: false, operations: {
            access: async (path) => { await access.path(path) }, readFile: (path) => access.read(path, signal),
          } })
          return tool.execute(id, { ...args, path: await access.path(args.path) }, signal, update)
        } } })
    }
    if (config.list) tools.push({ toolId: 'list', scope, tool: { name: 'list_directory', label: '列出目录', description: 'List authorized directory entries, excluding links and protected names.', parameters: z.toJSONSchema(listArgs, { io: 'input' }),
      execute: async (id, input, signal, update) => {
        const args = listArgs.parse(input)
        const tool = createLsTool(await access.root(), { operations: { exists: async (path) => { await access.path(path); return true },
          stat: async (path) => stat(await access.path(path)), readdir: (path) => access.list(path) } })
        return tool.execute(id, args, signal, update)
      } } })
    if (config.search) tools.push({ toolId: 'search', scope, tool: { name: 'search_files', label: '搜索目录内文本', description: 'Search literal text in the authorized directory. Returns file names, line numbers and excerpts. Bounded, no regex.', parameters: z.toJSONSchema(searchArgs, { io: 'input' }),
      execute: async (_id, input, signal) => ({ content: [{ type: 'text', text: JSON.stringify(await searchFiles(access, searchArgs.parse(input), signal!)) }], details: undefined }) } })
    return tools.map((tool) => ({ ...tool, scopeIdentity: session.workspaceDirectory, ...(!session.workspaceDirectory ? { issue: '请在会话设置中选择工作目录' } : {}) }))
  },
}
