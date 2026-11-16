import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileAccess, fileTools, listDirectory, readFileRange, searchFiles } from './index'
import { OUTPUT_BYTES } from '../text-window'

const folders: string[] = []
afterEach(async () => { for (const path of folders.splice(0)) await rm(path, { recursive: true, force: true }) })
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'chatsupi-pages-')); folders.push(root); return { root, access: new FileAccess(root) } }

describe('完整范围、有限输出', () => {
  it('超过 2 MiB 的长行按列续读，不破坏 Unicode 且可以读取文件尾部', async () => {
    const { root, access } = await fixture(), text = '正文🧭'.repeat(400000) + 'TAIL'
    await writeFile(join(root, 'large.txt'), text)
    const first = await readFileRange(access, { path: 'large.txt' })
    expect(first.next).not.toBeNull(); expect(Buffer.from(first.text, 'utf8').toString('utf8')).toBe(first.text)
    expect(Buffer.byteLength(first.text)).toBeLessThanOrEqual(OUTPUT_BYTES)
    const second = await readFileRange(access, { path: 'large.txt', ...first.next! })
    expect(first.text + second.text).toBe(text.slice(0, first.text.length + second.text.length))
    expect(second.start.column).toBe(first.next!.column)
    const tail = await readFileRange(access, { path: 'large.txt', column: text.length - 3 })
    expect(tail.text).toBe('TAIL'); expect(tail.next).toBeNull()
  })
  it('按行读取给出真实续读位置，非法 UTF-8、二进制和取消仍失败', async () => {
    const { root, access } = await fixture()
    await writeFile(join(root, 'lines.txt'), '第一行\n第二行\n第三行')
    const first = await readFileRange(access, { path: 'lines.txt', limit: 1 })
    expect(first.text).toBe('第一行\n'); expect(first.next).toEqual({ offset: 2, column: 1 })
    expect((await readFileRange(access, { path: 'lines.txt', ...first.next! })).text).toBe('第二行\n第三行')
    await writeFile(join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1]))
    await expect(readFileRange(access, { path: 'invalid.txt' })).rejects.toThrow('UTF-8')
    await expect(readFileRange(access, { path: 'binary.bin' })).rejects.toThrow('二进制')
    const controller = new AbortController(); controller.abort()
    await expect(readFileRange(access, { path: 'lines.txt' }, controller.signal)).rejects.toThrow()
  })
  it('目录超过 500 项可全部翻页，搜索超过 1000 个条目及 8 层目录仍能找到结果', async () => {
    const { root, access } = await fixture()
    for (let start = 0; start < 1050; start += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(root, `${String(start + i).padStart(4, '0')}.txt`), '普通文本')))
    const nested = join(root, 'z-deep', ...Array.from({ length: 12 }, (_, i) => `level-${i}`))
    await mkdir(nested, { recursive: true }); await writeFile(join(nested, 'target.ts'), 'const DEEP_TOKEN = true')
    const names: string[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = await listDirectory(access, { path: '.', offset })
      names.push(...page.entries.map((entry) => entry.name)); offset = page.nextOffset
    }
    expect(names).toHaveLength(1051); expect(new Set(names).size).toBe(1051)
    const found = await searchFiles(access, { path: '.', query: 'DEEP_TOKEN', limit: 30 })
    expect(found.examined).toBeGreaterThan(1000); expect(found.matches).toHaveLength(1)
    expect(found.matches[0].path).toContain('level-11/target.ts'); expect(found.nextOffset).toBeNull()
  }, 30000)
  it('搜索长行命中保留列坐标，文件范围、glob 和续页都可用', async () => {
    const { root, access } = await fixture(), prefix = 'a'.repeat(65534) + '🧭', query = 'TOKEN[1]'
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'long.ts'), prefix + query + 'z'.repeat(1000) + '\n' + query + '\n' + query)
    await writeFile(join(root, 'src', 'other.json'), query)
    const first = await searchFiles(access, { path: 'src', glob: '*.ts', query, limit: 1 })
    expect(first.matches[0]).toMatchObject({ path: 'src/long.ts', line: 1, column: prefix.length + 1, textTruncated: true })
    expect(first.matches[0].text).toContain(query); expect(first.nextOffset).toBe(1)
    const second = await searchFiles(access, { path: 'src', glob: '*.ts', query, limit: 5, offset: first.nextOffset! })
    expect(second.matches.map((match) => match.line)).toEqual([2, 3]); expect(second.nextOffset).toBeNull()
    const direct = await searchFiles(access, { path: 'src/long.ts', query, limit: 5 })
    expect(direct.matches).toHaveLength(3)
    const source = await readFileRange(access, { path: first.matches[0].path, offset: 1, column: first.matches[0].column })
    expect(source.text.startsWith(query)).toBe(true)
  })
  it('正式工具 schema 接受大于旧单次数量的请求，分页数据可直接用于下一次调用', async () => {
    const { root } = await fixture()
    await writeFile(join(root, 'a.txt'), 'TOKEN\nTOKEN')
    const tools = fileTools.contributeTools!({ read: true, list: true, search: true }, { workspaceDirectory: root, userPersona: null })
    await expect(tools[0].tool.execute('read', { path: 'a.txt', limit: 3000 }, new AbortController().signal)).resolves.toBeTruthy()
    await expect(tools[1].tool.execute('list', { path: '.', limit: 1000 }, new AbortController().signal)).resolves.toBeTruthy()
    await expect(tools[2].tool.execute('search', { path: '.', query: 'TOKEN', limit: 200 }, new AbortController().signal)).resolves.toBeTruthy()
  })
})
