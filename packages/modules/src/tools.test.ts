import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileAccess, fileTools, searchFiles } from './file-tools'
import { fetchWeb, searchWeb, webTools } from './web-tools'
import { publicAddress, publicUrl, type HttpRequest } from './web-tools/http'

const folders: string[] = []
const signal = () => new AbortController().signal
afterEach(async () => { for (const path of folders.splice(0)) await rm(path, { recursive: true, force: true }) })
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'chatsupi-files-')); folders.push(folder)
  const root = join(folder, 'root'); await mkdir(root)
  await writeFile(join(root, 'note.txt'), '第一行\n工具测试 TOKEN_ABC\n第三行')
  await writeFile(join(root, '.env'), 'SECRET_MUST_NOT_READ')
  await writeFile(join(folder, 'outside.txt'), 'OUTSIDE')
  return { folder, root, access: new FileAccess(root) }
}
describe('文件工具的真实文件边界', () => {
  it('pi 读取与列表可用，独立搜索返回真实文件行号', async () => {
    const { root, access } = await fixture()
    const tools = fileTools.contributeTools!({ read: true, list: true, search: true }, { workspaceDirectory: root, userPersona: null })
    expect(fileTools.contributeContext({ read: true, list: true, search: true }, { workspaceDirectory: root, userPersona: null })).toEqual([])
    const read = await tools[0].tool.execute('read', { path: 'note.txt' }, signal())
    expect(JSON.stringify(read.content)).toContain('TOKEN_ABC')
    const list = await tools[1].tool.execute('list', { path: '.' }, signal())
    expect(JSON.stringify(list.content)).toContain('note.txt'); expect(JSON.stringify(list.content)).not.toContain('.env')
    const found = await searchFiles(access, { path: '.', query: 'TOKEN', limit: 10 }, signal())
    expect(found.matches).toEqual([{ path: 'note.txt', line: 2, column: 6, text: '工具测试 TOKEN_ABC', textStartColumn: 1, textTruncated: false }])
  })
  it('拒绝父目录、绝对越界、敏感名称和 NTFS 附加流', async () => {
    const { folder, access } = await fixture()
    for (const path of ['../outside.txt', join(folder, 'outside.txt'), '.env', 'note.txt:stream']) await expect(access.read(path)).rejects.toThrow()
  })
  it('不能通过把受保护目录直接设为根目录绕过限制', async () => {
    const { root } = await fixture()
    const sensitive = join(root, '.ssh'); await mkdir(sensitive)
    await expect(new FileAccess(sensitive).root()).rejects.toThrow('受保护')
  })
  it('不跟随目录联接或符号链接', async () => {
    const { folder, root, access } = await fixture()
    const target = join(folder, 'other'); await mkdir(target); await writeFile(join(target, 'secret.txt'), 'SECRET')
    await symlink(target, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await access.list('.')).not.toContain('linked')
    await expect(access.read('linked/secret.txt')).rejects.toThrow('链接')
  })
  it('拒绝二进制，允许大文本且取消搜索不继续访问', async () => {
    const { root, access } = await fixture()
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]))
    await writeFile(join(root, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65))
    await expect(access.read('binary.bin')).rejects.toThrow('二进制')
    expect((await access.read('large.txt')).length).toBe(2 * 1024 * 1024 + 1)
    const controller = new AbortController(); controller.abort()
    await expect(searchFiles(access, { path: '.', query: 'TOKEN', limit: 1 }, controller.signal)).rejects.toThrow()
  })
})
describe('Web 协议与安全边界', () => {
  it('缺少搜索凭据时明确标记不可用，不影响网页读取', () => {
    const tools = webTools(() => '', () => false).contributeTools!({ provider: 'exa', search: true, fetch: true }, { workspaceDirectory: null, userPersona: null })
    expect(tools[0].issue).toContain('exa API Key'); expect(tools[1].issue).toBeUndefined()
  })
  it.each(['127.0.0.1', '10.0.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', '0.0.0.0'])('拒绝非公共地址 %s', (ip) => expect(publicAddress(ip)).toBe(false))
  it.each(['http://localhost/', 'http://127.1/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/', 'https://key:secret@example.com/', 'file:///etc/passwd'])('拒绝 URL %s', (url) => expect(() => publicUrl(url)).toThrow())
  it.each(['tavily', 'exa'] as const)('%s 单次请求、独立凭据和统一结果', async (provider) => {
    const request = vi.fn<HttpRequest>(async () => ({ status: 200, contentType: 'application/json', url: '', text: JSON.stringify({ results: [
      { title: '来源', url: 'https://example.com/a', content: '正文摘要', highlights: ['高亮摘要'] },
      { title: '重复', url: 'https://example.com/a' }, { url: 'http://127.0.0.1/private', content: '不允许' },
    ] }) }))
    const result = await searchWeb(provider, 'private-search-key', { query: '问题', limit: 5 }, signal(), request)
    expect(request).toHaveBeenCalledTimes(1)
    const input = request.mock.calls[0][0]
    expect(input.url).toBe(provider === 'tavily' ? 'https://api.tavily.com/search' : 'https://api.exa.ai/search')
    expect(input.headers![provider === 'tavily' ? 'Authorization' : 'x-api-key']).toContain('private-search-key')
    expect(input.body).not.toContain('private-search-key')
    expect(result.results).toHaveLength(1); expect(result.results[0].url).toBe('https://example.com/a')
    expect(JSON.stringify(result)).not.toContain('private-search-key')
  })
  it.each([401, 402, 429, 500])('HTTP %s 不回退、不泄露原始错误', async (status) => {
    const request = vi.fn<HttpRequest>(async () => ({ status, text: 'SECRET_PROVIDER_ERROR', contentType: 'application/json', url: '' }))
    await expect(searchWeb('tavily', 'key', { query: 'q', limit: 1 }, signal(), request)).rejects.not.toThrow('SECRET')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('未配置 Key 不请求网络，异常 JSON 不是空结果成功', async () => {
    const request = vi.fn<HttpRequest>(async () => ({ status: 200, text: '{}', contentType: 'application/json', url: '' }))
    await expect(searchWeb('exa', '', { query: 'q', limit: 1 }, signal(), request)).rejects.toThrow('Key')
    expect(request).not.toHaveBeenCalled()
    await expect(searchWeb('exa', 'key', { query: 'q', limit: 1 }, signal(), request)).rejects.toThrow('格式')
  })
  it('读取静态正文、保留来源、清除脚本且明确截断', async () => {
    const request: HttpRequest = async () => ({ status: 200, url: 'https://example.com/final', contentType: 'text/html', text: `<html><title>标题</title><script>DO_NOT_EXECUTE</script><main>${'正文'.repeat(15000)}</main></html>` })
    const result = await fetchWeb('https://example.com', signal(), request)
    expect(result.title).toBe('标题'); expect(result.url).toContain('/final'); expect(result.truncated).toBe(true)
    expect(result.text.length).toBeLessThanOrEqual(24000); expect(result.totalCharacters).toBe(30000)
    expect(result.next).not.toBeNull(); expect(result.text).not.toContain('DO_NOT_EXECUTE')
  })
})
