import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { ToolError } from '@chatsupi/core/modules'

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
    const root = await this.root(), target = resolve(root, value), rel = relative(root, target)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || rel.split(sep).some((part) => part.includes(':') || blocked(part))) throw new FileAccessError('路径不在授权范围内或属于受保护内容')
    let current = root
    for (const part of rel.split(sep).filter(Boolean)) {
      current = resolve(current, part)
      if ((await lstat(current)).isSymbolicLink()) throw new FileAccessError('不读取符号链接或目录联接')
    }
    const actual = await realpath(target), actualRel = relative(root, actual)
    if (isAbsolute(actualRel) || actualRel === '..' || actualRel.startsWith(`..${sep}`)) throw new FileAccessError('真实路径越过授权目录')
    return actual
  }
  async *text(value: string, signal?: AbortSignal): AsyncGenerator<string> {
    signal?.throwIfAborted()
    const handle = await open(await this.path(value), 'r')
    try {
      if (!(await handle.stat()).isFile()) throw new FileAccessError('只读取普通文本文件')
      const buffer = Buffer.alloc(64 * 1024), decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      while (true) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
        signal?.throwIfAborted()
        const bytes = buffer.subarray(0, bytesRead)
        if (bytes.includes(0)) throw new FileAccessError('不支持二进制文件')
        let text: string
        try { text = decoder.decode(bytes, { stream: bytesRead !== 0 }) }
        catch { throw new FileAccessError('只支持 UTF-8 文本') }
        if (text) yield text
        if (!bytesRead) break
      }
    } finally { await handle.close() }
  }
  async read(value: string, signal?: AbortSignal): Promise<Buffer> {
    const parts: string[] = []
    for await (const text of this.text(value, signal)) parts.push(text)
    return Buffer.from(parts.join(''), 'utf8')
  }
  async list(value: string): Promise<string[]> {
    const entries = await readdir(await this.path(value), { withFileTypes: true })
    return entries.filter((entry) => !entry.isSymbolicLink() && !blocked(entry.name)).map((entry) => entry.name).sort()
  }
}
