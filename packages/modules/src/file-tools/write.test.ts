import { afterEach, expect, it } from 'vitest'
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileTools } from './index'

const folders: string[] = []
afterEach(async () => { for (const dir of folders.splice(0)) await rm(dir, { recursive: true, force: true }) })
const oldConfig = { read: true, list: true, search: true }
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'chatsupi-file-changes-')); folders.push(folder)
  const root = join(folder, 'work'); await mkdir(root)
  const tools = fileTools.contributeTools!(fileTools.configSchema.parse({ ...oldConfig, create: true, edit: true }), { workspaceDirectory: root, userPersona: null })
  const prepare = (id: string, args: object) => {
    const tool = tools.find(entry => entry.toolId === id)?.tool
    if (!tool || !('prepareChange' in tool)) throw new Error(`缺少可预览的工具：${id}`)
    return tool.prepareChange(args)
  }
  return { root, folder, create: (path: string, content: string) => prepare('create', { path, content }),
    edit: (path: string, edits = [{ oldText: '旧', newText: '新' }]) => prepare('edit', { path, edits }) }
}

it('旧实例和默认实例仍只读，两项写能力可独立装配', () => {
  const names = (config: Record<string, boolean>) => fileTools.contributeTools!(fileTools.configSchema.parse(config), { workspaceDirectory: null, userPersona: null }).map(t => t.tool.name)
  const oldNames = ['read_file', 'list_directory', 'search_files']
  expect(names(oldConfig)).toEqual(oldNames)
  expect(names(fileTools.defaultConfig)).toEqual(oldNames)
  expect(names({ ...oldConfig, edit: true })).toEqual([...oldNames, 'edit_file'])
  expect(names({ ...oldConfig, create: true })).toEqual([...oldNames, 'create_file'])
})

it('新建预览不落盘，批准时若已有同名文件，保留对方的文件', async () => {
  const { root, create } = await fixture(), target = join(root, 'notes.md')
  const change = await create('notes.md', '角色约定\n')
  expect(change.preview).toMatchObject({ kind: 'create', text: '角色约定\n' })
  expect(await readdir(root)).toEqual([])
  await writeFile(target, '先保存的文件')
  await expect(change.apply()).rejects.toThrow('已存在')
  await expect(create('notes.md', '不能覆盖')).rejects.toThrow('已存在')
  expect(await readFile(target, 'utf8')).toBe('先保存的文件')
  await (await create('empty.md', '')).apply()
  expect(await readFile(join(root, 'empty.md'), 'utf8')).toBe('')
})

it('以同一份原文批准多处替换，保留 BOM、未改字节和修改位置的换行风格', async () => {
  const { root, edit } = await fixture(), target = join(root, 'notes.md')
  const original = '\uFEFF标题\r\n原文\r\n第二行\r\n保持  \nAct II\n结尾'
  await writeFile(target, original)
  const change = await edit('notes.md', [{ oldText: '原文\n第二行', newText: 'Act II\n更新' }, { oldText: 'Act II', newText: '尾声' }])
  expect(change.preview.text).toContain('-原文'); expect(change.preview.text).toContain('+尾声')
  expect(await readFile(target, 'utf8')).toBe(original)
  await change.apply()
  expect(await readFile(target, 'utf8')).toBe('\uFEFF标题\r\nAct II\r\n更新\r\n保持  \n尾声\n结尾')
})

it('新建和修改都拒绝超出写入预览容量的文件', async () => {
  const { root, edit, create } = await fixture(), text = 'a'.repeat(4 * 1024 * 1024 + 1)
  await writeFile(join(root, 'large.txt'), text)
  await expect(edit('large.txt')).rejects.toThrow('4 MiB')
  await expect(create('new.txt', text)).rejects.toThrow('4 MiB')
  expect(await readdir(root)).toEqual(['large.txt'])
})

it('整批拒绝找不到、非唯一（含自重叠）或相互重叠的原文，不模糊替换标点', async () => {
  const { root, edit } = await fixture(), target = join(root, 'notes.md'), text = '“引号” aaa\n长段落\n'
  await writeFile(target, text)
  for (const olds of [['长段落', '找不到'], ['"引号"'], ['aa'], ['长段落', '段落']]) {
    await expect(edit('notes.md', olds.map(oldText => ({ oldText, newText: '修改' })))).rejects.toThrow(/匹配|重叠/)
  }
  expect(await readFile(target, 'utf8')).toBe(text)
})

it('批准后核对整个文件，其他位置的同长度修改和另一份已批准的写入都不能被覆盖', async () => {
  const { root, edit } = await fixture(), target = join(root, 'notes.md')
  await writeFile(target, '旧\n甲'); const stale = await edit('notes.md'); await writeFile(target, '旧\n乙')
  await expect(stale.apply()).rejects.toThrow('已变更'); expect(await readFile(target, 'utf8')).toBe('旧\n乙')
  const [a, b] = await Promise.all(['一', '二'].map(newText => edit('notes.md', [{ oldText: '旧', newText }])))
  const results = await Promise.allSettled([a.apply(), b.apply()])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(['一\n乙', '二\n乙']).toContain(await readFile(target, 'utf8'))
  expect(await readdir(root)).toEqual(['notes.md'])
})

it('拒绝目录外、受保护路径、非文本与不存在的父目录，提交前重新检查目录联接', async () => {
  const { root, folder, create, edit } = await fixture()
  for (const path of ['../outside.md', '.git/config', '.env', 'note.md:stream', join(folder, 'outside.md'), 'missing/note.md']) {
    await expect(create(path, '内容')).rejects.toThrow()
  }
  for (const [name, data] of [['bad.txt', Buffer.from([0xff])], ['binary', Buffer.from([0])]] as const) {
    await writeFile(join(root, name), data); await expect(edit(name)).rejects.toThrow(/UTF-8|二进制/)
  }
  await expect(create('bad.md', '\ud800')).rejects.toThrow('UTF-8')
  const parent = join(root, 'docs'), outside = join(folder, 'outside')
  await mkdir(parent); await mkdir(outside); await writeFile(join(parent, 'a'), '旧'); await writeFile(join(outside, 'a'), '旧')
  const creation = await create('docs/b', '新'), modification = await edit('docs/a')
  await rename(parent, join(root, 'saved')); await symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(creation.apply()).rejects.toThrow(); await expect(modification.apply()).rejects.toThrow()
  expect(await readdir(outside)).toEqual(['a']); expect(await readFile(join(outside, 'a'), 'utf8')).toBe('旧')
  await link(join(outside, 'a'), join(root, 'alias')); await expect(edit('alias')).rejects.toThrow('硬链接')
})
