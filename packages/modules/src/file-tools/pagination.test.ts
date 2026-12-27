import { afterEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileTools } from './index'
import type { listDirectory, readFileRange } from './read'
import type { searchFiles } from './search'
import { OUTPUT_BYTES } from '../text-window'

const folders: string[] = []
afterEach(async () => { for (const path of folders.splice(0)) await rm(path, { recursive: true, force: true }) })

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'chatsupi-files-'))
  folders.push(folder)
  const root = join(folder, 'workspace')
  await mkdir(root)
  return { folder, root, ...toolsFor(root) }
}

function toolsFor(root: string) {
  const tools = fileTools.contributeTools!({ read: true, list: true, search: true }, { workspaceDirectory: root, userPersona: null })
  async function execute<T>(toolId: string, args: object, signal = new AbortController().signal): Promise<T> {
    const { tool } = tools.find((entry) => entry.toolId === toolId)!
    if (!('execute' in tool)) throw new Error('预期为只读工具')
    const result = await tool.execute(toolId, args, signal)
    const part = result.content[0]
    if (part.type !== 'text') throw new Error('缺少文件工具结果')
    return JSON.parse(part.text) as T
  }
  return {
    read: (args: object) => execute<Awaited<ReturnType<typeof readFileRange>>>('read', args),
    list: (args: object) => execute<Awaited<ReturnType<typeof listDirectory>>>('list', args),
    search: (args: object, signal?: AbortSignal) => execute<Awaited<ReturnType<typeof searchFiles>>>('search', args, signal),
  }
}

it('按返回的行号续读，并拒绝无效 UTF-8 和二进制文件', async () => {
  const { root, read } = await fixture()
  await writeFile(join(root, 'notes.txt'), '第一行\n第二行\n第三行')
  const first = await read({ path: 'notes.txt', limit: 1 })
  expect(first.text).toBe('第一行\n')
  expect(first.next).toEqual({ offset: 2, column: 1 })
  expect(await read({ path: 'notes.txt', ...first.next! })).toMatchObject({ text: '第二行\n第三行', next: null })
  await writeFile(join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
  await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1]))
  await expect(read({ path: 'invalid.txt' })).rejects.toThrow('UTF-8')
  await expect(read({ path: 'binary.bin' })).rejects.toThrow('二进制')
})

it('可从超过 2 MiB 的单行日志按列续读，也可直接读取行尾', async () => {
  const { root, read } = await fixture()
  const text = '正文🧭'.repeat(220_000) + 'TAIL'
  await writeFile(join(root, 'large.txt'), text)
  const first = await read({ path: 'large.txt' })
  expect(first.next).not.toBeNull()
  expect(Buffer.byteLength(first.text)).toBeLessThanOrEqual(OUTPUT_BYTES)
  const second = await read({ path: 'large.txt', ...first.next! })
  const combined = first.text + second.text
  expect(combined).toBe(text.slice(0, combined.length))
  for (const { text: page } of [first, second]) expect(Buffer.from(page).toString('utf8')).toBe(page)
  expect(await read({ path: 'large.txt', column: text.length - 3 })).toMatchObject({ text: 'TAIL', next: null })
})

it('目录按返回的位置续页，越界路径、受保护内容和目录链接不可读取', async () => {
  const { folder, root, list, read, search } = await fixture()
  await writeFile(join(root, 'a.txt'), '普通文件')
  await writeFile(join(root, 'b.txt'), '另一文件')
  await writeFile(join(root, '.env'), '受保护内容')
  const target = join(folder, 'outside')
  await mkdir(target)
  await writeFile(join(target, 'outside.txt'), '目录外的文件')
  await symlink(target, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const first = await list({ limit: 1 })
  expect(first.entries).toEqual([{ name: 'a.txt', kind: 'file' }])
  expect(first.nextOffset).toBe(1)
  const second = await list({ limit: 1, offset: first.nextOffset })
  expect(second.entries).toEqual([{ name: 'b.txt', kind: 'file' }])
  expect(second.nextOffset).toBeNull()
  for (const path of ['../outside/outside.txt', join(target, 'outside.txt'), '.env', 'a.txt:stream']) {
    await expect(read({ path })).rejects.toThrow('授权范围')
  }
  await expect(read({ path: 'linked/outside.txt' })).rejects.toThrow('链接')
  expect(await search({ path: root, query: '文件' })).toMatchObject({
    matches: [{ path: 'a.txt' }, { path: 'b.txt' }], skipped: 0, notice: expect.stringContaining('排除链接和受保护名称'),
  })
  expect(await search({ path: root, query: '受保护内容' })).toMatchObject({ matches: [], skipped: 0 })
})

it('工作目录的原始绝对路径和真实路径都可用，但不跟随目录内的链接', async () => {
  const { folder, root } = await fixture()
  const alias = join(folder, 'selected'), docs = join(root, 'docs')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(docs)
  await writeFile(join(docs, 'note.txt'), '搜索目标')
  await symlink(root, alias, linkType)
  await symlink(docs, join(root, 'linked'), linkType)
  const { search, read } = toolsFor(alias)
  expect((await search({ path: alias, query: '搜索目标' })).matches).toMatchObject([{ path: 'docs/note.txt' }])
  for (const base of [alias, await realpath(root)]) {
    expect((await read({ path: join(base, 'docs', 'note.txt') })).text).toBe('搜索目标')
    await expect(read({ path: join(base, 'linked', 'note.txt') })).rejects.toThrow('链接')
  }
  await expect(read({ path: join(alias, '.env') })).rejects.toThrow('授权范围')
  const other = join(folder, 'selected-other')
  await symlink(docs, other, linkType)
  await expect(read({ path: join(other, 'note.txt') })).rejects.toThrow('授权范围')
})

it('选择受保护目录作为工作目录时也不能读取内容', async () => {
  const { root } = await fixture()
  const workspaceDirectory = join(root, '.ssh')
  await mkdir(workspaceDirectory)
  await writeFile(join(workspaceDirectory, 'config'), '受保护内容')
  const [read] = fileTools.contributeTools!({ read: true, list: false, search: false }, { workspaceDirectory, userPersona: null })
  if (!('execute' in read.tool)) throw new Error('预期为读取工具')
  await expect(read.tool.execute('read', { path: 'config' }, new AbortController().signal)).rejects.toThrow('受保护路径')
})

it('能在超过 1000 个条目的仓库中用 glob 搜到深层源码，并直接列出靠后的目录项', async () => {
  const { root, list, search } = await fixture()
  for (let start = 0; start < 1000; start += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, index) => writeFile(join(root, `${start + index}.txt`), '')))
  }
  const levels = Array.from({ length: 9 }, (_, index) => `level-${index}`)
  const nested = join(root, 'src', ...levels)
  await mkdir(nested, { recursive: true })
  await writeFile(join(nested, 'target.ts'), 'const DEEP_TOKEN = true')

  const last = await list({ offset: 1000 })
  expect(last).toMatchObject({ entries: [{ name: 'src', kind: 'directory' }], total: 1001, nextOffset: null })
  const found = await search({ query: 'DEEP_TOKEN', glob: '*.ts' })
  expect(found.examined).toBeGreaterThan(1000)
  expect(found.matches.map(({ path }) => path)).toEqual([['src', ...levels, 'target.ts'].join('/')])
  expect(found.nextOffset).toBeNull()
}, 30_000)

it('字面量搜索可续页，长行命中的列号能直接交给读取工具', async () => {
  const { root, read, search } = await fixture()
  const prefix = 'a'.repeat(65_534) + '🧭', query = 'TOKEN[1]'
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'long.ts'), prefix + query + 'z'.repeat(1000) + '\n' + query + '\n' + query)
  await writeFile(join(root, 'src', 'other.json'), query)
  const args = { path: 'src', glob: '*.ts', query, limit: 1 }
  const first = await search(args)
  const [hit] = first.matches
  expect(hit).toMatchObject({ path: 'src/long.ts', line: 1, column: prefix.length + 1, textTruncated: true })
  expect(first.nextOffset).toBe(1)
  const second = await search({ ...args, limit: 5, offset: first.nextOffset })
  expect(second.matches.map((match) => match.line)).toEqual([2, 3])
  expect(second.nextOffset).toBeNull()
  expect((await read({ path: hit.path, offset: hit.line, column: hit.column })).text.startsWith(query)).toBe(true)

  const controller = new AbortController()
  controller.abort()
  await expect(search(args, controller.signal)).rejects.toThrow()
})
