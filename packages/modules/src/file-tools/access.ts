import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { ToolError } from '@chatsupi/core/modules'

const blocked = (part: string) => /^(?:\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|node_modules|credentials)$/i.test(part) || /^\.env(?:\.|$)/i.test(part) || /\.(?:pem|key|pfx|p12)$/i.test(part)
export class FileAccessError extends ToolError {}

const outsideRoot = (rel: string) => isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)
function checkRelativePath(rel: string) {
  if (outsideRoot(rel) || rel.split(sep).some(part => part.includes(':') || blocked(part))) throw new FileAccessError('路径不在授权范围内或属于受保护内容')
}

export class FileAccess {
  private canonicalRoot: Promise<string> | null = null
  constructor(private readonly directory: string) {}
  root(): Promise<string> { return this.canonicalRoot ??= this.resolveRoot() }
  private async resolveRoot(): Promise<string> {
    if (!isAbsolute(this.directory) || this.directory.startsWith('\\\\') || this.directory.startsWith('//') || resolve(this.directory) === parse(resolve(this.directory)).root) throw new FileAccessError('请选择明确的绝对目录，不能授权整个磁盘')
    const root = await realpath(this.directory)
    if (root === parse(root).root || root.startsWith('\\\\') || root.startsWith('//')) throw new FileAccessError('请选择本地工作目录，不能授权整个磁盘或网络共享')
    if (root.split(/[\\/]/).some(blocked)) throw new FileAccessError('工作目录属于受保护路径')
    if (!(await stat(root)).isDirectory()) throw new FileAccessError('工作目录不存在或不是目录')
    return root
  }
  async path(value: string): Promise<string> {
    const root = await this.root(), target = resolve(root, value)
    let rel = relative(root, target)
    // 所选目录可能使用 Windows 短路径。只用原路径计算相对位置，逐级检查和访问仍从真实根目录开始。
    if (isAbsolute(value) && outsideRoot(rel)) rel = relative(this.directory, target)
    checkRelativePath(rel)
    let current = root
    for (const part of rel.split(sep).filter(Boolean)) {
      current = resolve(current, part)
      if ((await lstat(current)).isSymbolicLink()) throw new FileAccessError('不访问符号链接或目录联接')
    }
    const actual = await realpath(current)
    checkRelativePath(relative(root, actual))
    return actual
  }
  /** 新文件还没有真实路径。校验已有父目录，并单独校验目标文件名。 */
  async writeTarget(value: string): Promise<string> {
    if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) throw new FileAccessError('文件路径不能包含控制字符或换行')
    const parts = value.split(sep === '\\' ? /[\\/]/ : '/')
    if (isAbsolute(value) || parts.some(part => !part || part === '..' || part.includes(':') || blocked(part)) || parts.at(-1) === '.') throw new FileAccessError('请使用工作目录内的相对文件路径，不得访问受保护内容')
    if (process.platform === 'win32' && parts.some(part => part !== '.' && (/[. ]$|[<>"|?*]/.test(part) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(part)))) throw new FileAccessError('文件名不能使用 Windows 设备名、保留字符或尾随空格和句点')
    let parent: string
    try { parent = await this.path(dirname(value)) }
    catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new FileAccessError('父目录不存在或不是目录，请选择已有目录')
      throw error
    }
    if (!(await stat(parent)).isDirectory()) throw new FileAccessError('父路径不是目录')
    return join(parent, basename(value))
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
  async list(value: string): Promise<string[]> {
    const entries = await readdir(await this.path(value), { withFileTypes: true })
    return entries.filter((entry) => !entry.isSymbolicLink() && !blocked(entry.name)).map((entry) => entry.name).sort()
  }
}
