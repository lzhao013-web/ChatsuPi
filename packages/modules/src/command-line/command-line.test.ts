import { afterEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { commandLine } from './index'

const folders: string[] = []
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }) })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'chatsupi-command-')); folders.push(root)
  const { tool } = commandLine.contributeTools!({}, { workspaceDirectory: root, userPersona: null })[0]
  if (!('execute' in tool)) throw new Error('缺少运行命令工具')
  return { root, run: async (command: string) => {
    const result = await tool.execute('call', { command }, new AbortController().signal)
    const content = result.content[0]
    if (content.type !== 'text') throw new Error('命令未返回文本')
    return { ...result, text: content.text }
  } }
}

it('每次从会话目录启动，保留引号、多行命令、标准错误和外部程序的非零退出码', async () => {
  const { root, run } = await fixture(); await mkdir(join(root, '子目录'))
  await writeFile(join(root, 'report.cjs'), "console.log(process.argv[2]); console.error('测试失败'); process.exitCode = 7")
  expect((await run("cd '子目录'\npwd")).text).toContain('子目录')
  const result = await run('node report.cjs "包含 空格"')
  expect(result).toMatchObject({ isError: true, details: { exitCode: 7, durationMs: expect.any(Number) } })
  expect(result.text).toMatch(/标准输出：\n包含 空格\r?\n/); expect(result.text).toContain('标准错误：\n测试失败')
})

it('两路长输出独立保留首尾，截断不切坏中文或表情', async () => {
  const { root, run } = await fixture()
  await writeFile(join(root, 'logs.cjs'), `for (const [name, stream] of [['OUT', process.stdout], ['ERR', process.stderr]]) {
    stream.write(name + '开始' + '🧭资料'.repeat(16000) + '只在中间' + '进度🌿'.repeat(16000) + name + '结尾' + '\\n')
  }`)
  const result = await run('node logs.cjs')
  expect(result).toMatchObject({ isError: false, details: { exitCode: 0 } })
  for (const marker of ['OUT开始', 'ERR开始', 'OUT结尾', 'ERR结尾']) expect(result.text).toContain(marker)
  expect(result.text.match(/中间输出已省略/g)).toHaveLength(2)
  expect(result.text).not.toMatch(/只在中间|\uFFFD/u)
  expect(Buffer.byteLength(result.text)).toBeLessThan(52 * 1024)
})
