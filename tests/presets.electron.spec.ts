import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, PresetLibrary } from '@chatsupi/core/preset-contracts'
import { captureWindow } from './fixtures/capture-window'
import { openEntitySettings } from './fixtures/entity-actions'

let profile: string, app: ElectronApplication, page: Page
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const catalogPath = () => join(profile, 'config', 'global', 'presets.json')
const readCatalog = async (): Promise<PresetLibrary> => JSON.parse(await readFile(catalogPath(), 'utf8'))
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  page.on('pageerror', (error) => console.error(error.message))
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function start(presetId: string | null = null, personaId?: string | null) {
  const state = await load(), preset = state.presets.find((item) => item.id === presetId)
  const result = await command({ type: 'entity.start', name: '预设验收实体', preset: preset ? { id: preset.id, revision: preset.revision } : null,
    modelProfileId: state.global.defaultModelProfileId, userPersonaId: personaId === undefined ? state.global.defaultUserPersonaId : personaId })
  if (result.kind !== 'session') throw new Error('没有首个会话')
  return load(result.id)
}
const save = (preset: GlobalPreset) => command({ type: 'preset.save', id: preset.id, revision: preset.revision, content: { name: preset.name, description: preset.description, modules: preset.modules } })
function database(action: string) {
  const result = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/presets-database.mjs'), profile, action], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30_000, encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
}
test.beforeEach(async () => { profile = await mkdtemp(join(tmpdir(), 'chatsupi-presets-')); await launch() })
test.afterEach(async () => { await app.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

test('预设库初始化一次，删除全部后重启不补回，仍能创建空白实体', async () => {
  const initial = await load()
  expect(initial.presets.map((item) => item.id)).toEqual(['assistant', 'rp'])
  expect((await readCatalog()).presets).toEqual(initial.presets)
  for (const preset of initial.presets) await command({ type: 'preset.delete', id: preset.id, revision: preset.revision })
  await app.close(); await launch()
  expect((await load()).presets).toEqual([])
  const state = await start()
  expect(state.entities[0].instances).toEqual([]); expect(state.session!.messages).toEqual([])
  expect(state.toolGrants).toEqual([]); expect(state.runs).toEqual([])
  expect((await readCatalog()).presets).toEqual([])
})
test('创建复制编辑删除预设不影响既有实体与会话，每次复制生成独立实例', async () => {
  const source = (await load()).presets[0]
  const copied = await command({ type: 'preset.copy', id: source.id, revision: source.revision, name: '我的预设' })
  if (copied.kind !== 'preset') throw new Error('没有副本')
  const preset = (await load()).presets.find((item) => item.id === copied.id)!
  expect(preset.modules[0].templateId).not.toBe(source.modules[0].templateId)
  const a = await start(preset.id), b = await start(preset.id)
  const first = a.entities.find((item) => item.id === a.session!.entityId)!, second = b.entities.find((item) => item.id === b.session!.entityId)!
  expect(first.instances[0].instanceId).not.toBe(second.instances[0].instanceId)
  preset.modules[0].config.text = '后来修改的模板'; await save(preset)
  expect((await load(a.session!.id)).entities.find((item) => item.id === first.id)).toEqual(first)
  const newest = (await load()).presets.find((item) => item.id === copied.id)!
  await command({ type: 'preset.delete', id: newest.id, revision: newest.revision })
  await app.close(); await launch()
  expect((await load(a.session!.id)).session).toEqual(a.session)
  expect((await load(b.session!.id)).session).toEqual(b.session)
})
test('预设并发修订、重复模块、失效配置与非法范围均被核心拒绝', async () => {
  const preset = (await load()).presets.find((item) => item.id === 'rp')!
  await save({ ...preset, name: '更新的预设' })
  await expect(save(preset)).rejects.toThrow('预设已更新')
  await expect(command({ type: 'preset.delete', id: preset.id, revision: preset.revision })).rejects.toThrow('预设已更新')
  const global = (await load()).global
  await expect(command({ type: 'entity.start', name: '过期创建', preset: { id: preset.id, revision: preset.revision }, modelProfileId: global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId })).rejects.toThrow('预设已更新')
  expect((await load()).entities).toEqual([])
  const current = (await load()).presets.find((item) => item.id === 'rp')!
  await expect(save({ ...current, modules: [...current.modules, { ...current.modules[0], templateId: randomUUID() }] })).rejects.toThrow('不允许重复')
  await expect(save({ ...current, modules: [{ ...current.modules[0], configVersion: 999 }] })).rejects.toThrow('版本不兼容')
  await expect(page.evaluate(() => window.chatsupiChat.command({ type: 'preset.save', id: null, revision: 0, content: { name: '非法', description: '', modules: [], workspaceDirectory: '/private' } } as never))).rejects.toThrow('命令参数不合法')
  expect((await readCatalog()).presets.find((item) => item.id === current.id)).toEqual(current)
})
test('实体与首会话原子创建，失效人设或开场白不留下实体、会话或配置文件', async () => {
  const before = await load(), configEntries = await readdir(join(profile, 'config'))
  await expect(start('rp', null)).rejects.toThrow('缺少变量')
  await expect(start('rp', randomUUID())).rejects.toThrow('人设')
  const preset = before.presets.find((item) => item.id === 'rp')!
  preset.modules[0].config.opening = '{{unknown}}'; await save(preset)
  await expect(start('rp')).rejects.toThrow('未知模板变量')
  const after = await load(); expect(after.entities).toEqual(before.entities); expect(after.sessions).toEqual(before.sessions)
  expect(await readdir(join(profile, 'config'))).toEqual(configEntries)
  preset.revision++; preset.modules[0].config.opening = ''; await save(preset)
  const created = await start('rp', null)
  expect(created.session!.messages).toEqual([]); expect(created.session!.settings.workspaceDirectory).toBeNull()
})
test('已保存实体另存只复制实体配置，不携带会话覆盖、目录或身份选择', async () => {
  const state = await start('assistant'), session = state.session!, entity = state.entities[0]
  const entry = session.context.entries[0]
  await command({ type: 'entry.save', sessionId: session.id, version: session.version, entryId: entry.id, enabled: true, override: '不应进入预设的会话覆盖', mode: { kind: 'system' } })
  const changed = (await load(session.id)).session!
  await command({ type: 'session.settings', sessionId: session.id, version: changed.version, settings: { ...changed.settings, workspaceDirectory: profile } })
  const result = await command({ type: 'preset.from-entity', entityId: entity.id, entityRevision: entity.revision, name: '从实体另存', description: '独立模板' })
  if (result.kind !== 'preset') throw new Error('没有预设')
  const preset = (await load()).presets.find((item) => item.id === result.id)!
  expect(preset.modules[0].config).toEqual(entity.instances[0].config)
  expect(JSON.stringify(preset)).not.toContain('不应进入预设'); expect(JSON.stringify(preset)).not.toContain(profile)
  const next = await start(preset.id)
  expect(next.session!.settings.workspaceDirectory).toBeNull(); expect(next.toolGrants).toEqual([])
  expect(next.session!.context.entries[0]).toMatchObject({ override: null })
  expect(next.session!.context.includedInstances).not.toEqual(session.context.includedInstances)
})
test('外部预设中的缺失模块保留并显示错误，删除问题条目后能保存并创建', async () => {
  const library = await readCatalog(), preset = library.presets[0]
  preset.modules.push({ templateId: randomUUID(), moduleId: 'uninstalled-module', name: '待安装模块', configVersion: 1, enabled: true, config: { note: '必须保留' } })
  await writeFile(catalogPath(), JSON.stringify(library, null, 2))
  expect((await load()).presetIssues[preset.id].join()).toContain('模块不可用')
  await expect(start(preset.id)).rejects.toThrow('模块不可用')
  expect((await readCatalog()).presets[0].modules.at(-1)?.config).toEqual({ note: '必须保留' })
  await page.reload(); await page.getByRole('button', { name: '预设库', exact: true }).click()
  const card = page.getByTestId('preset-item').filter({ hasText: '基础助手' })
  await expect(card).toContainText('模块不可用'); await card.getByRole('button', { name: '编辑预设' }).click()
  const item = page.getByTestId('module-instance').last()
  await item.getByRole('button', { name: /^配置/ }).click(); await expect(item).toContainText('必须保留')
  await item.getByRole('button', { name: '移除实例' }).click()
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  expect((await start(preset.id)).session).not.toBeNull()
})
test('完整界面管理自建预设，列表搜索、多资料、排序、停用、配置表单与首次人设选择', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设' }).click()
  await page.getByLabel('预设名称', { exact: true }).fill('研究预设')
  await page.getByLabel('预设说明').fill('两份资料和 Web')
  await page.getByLabel('搜索模块').fill('资料')
  await expect(page.getByTestId('module-catalog-item')).toHaveCount(1)
  await page.getByRole('button', { name: '添加文本资料' }).click()
  await page.getByTestId('module-instance').nth(0).getByLabel('资料正文').fill('资料 A')
  await page.getByRole('button', { name: '添加文本资料' }).click()
  const b = page.getByTestId('module-instance').nth(1)
  await b.getByLabel('实例名称').fill('第二份资料'); await b.getByLabel('资料正文').fill('资料 B')
  await b.getByLabel('默认启用', { exact: true }).uncheck(); await b.getByRole('button', { name: '上移实例' }).click()
  await page.getByLabel('搜索模块').fill('Web')
  await page.getByRole('button', { name: '添加Web 工具' }).click()
  await page.getByLabel('搜索后端').selectOption('exa')
  await expect(page.getByRole('button', { name: '添加Web 工具' })).toBeDisabled()
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  const preset = (await load()).presets.find((item) => item.name === '研究预设')!
  expect(preset.modules.map((item) => item.enabled)).toEqual([false, true, true]); expect(preset.modules[2].config.provider).toBe('exa')
  await captureWindow(app, test.info().outputPath('preset-library.png'))
  await page.getByRole('button', { name: '关闭编辑器' }).click()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.getByLabel('创建预设').selectOption(preset.id); await page.getByLabel('实体名称').fill('我的研究实体')
  await page.getByLabel('首个会话用户人设').selectOption('')
  await page.getByRole('button', { name: '创建实体与会话' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await load(), current = await load(state.sessions[0].id)
  expect(current.session!.settings.userPersonaId).toBeNull(); expect(current.tools).toHaveLength(2); expect(current.toolGrants).toHaveLength(0)
  expect(current.entities[0].instances[0].name).toBe('第二份资料')
})
test('界面复制预设和实体另存可用，不依赖原生输入弹窗', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByTestId('preset-item').first().getByRole('button', { name: '复制预设' }).click()
  await expect(page.getByTestId('preset-item')).toHaveCount(3)
  await page.getByRole('button', { name: '关闭编辑器' }).click()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.getByLabel('创建预设').selectOption('assistant')
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openEntitySettings(page)
  await page.getByRole('button', { name: '已保存实体另存为预设' }).click()
  await page.getByLabel('另存预设名称').fill('界面另存')
  await page.getByRole('button', { name: '确认另存预设' }).click()
  await expect(page.getByRole('status')).toContainText('已另存为全局预设')
  expect((await load()).presets.some((item) => item.name === '界面另存')).toBe(true)
})

test('v7 升级只初始化预设库，旧实体、会话、配置和覆盖原样保留', async () => {
  const state = await start('rp'), session = state.session!, entity = state.entities[0]
  await command({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: entity.instances[0].instanceId, name: 'char', value: '保留覆盖' })
  const before = await load(session.id)
  await app.close(); database('v7'); await rm(catalogPath()); await launch()
  const after = await load(session.id)
  expect(after.entities).toEqual(before.entities); expect(after.session).toEqual(before.session); expect(after.global).toEqual(before.global)
  expect(after.presets).toHaveLength(2)
})
test('配置发布中断后重启恢复预设，不重复初始化示例', async () => {
  const library = await readCatalog(); library.presets = []; library.revision++
  await app.close()
  await writeFile(join(profile, 'pending-presets.json'), JSON.stringify(library))
  database('publish'); await launch()
  expect((await load()).presets).toEqual([]); expect(await readCatalog()).toEqual(library)
})
test('窄窗口可以编辑长名称预设和模块，表单不产生横向溢出', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设' }).click()
  await page.getByLabel('预设名称', { exact: true }).fill('A'.repeat(120))
  await page.getByRole('button', { name: '添加通用指令' }).click()
  await page.getByTestId('module-instance').getByLabel('实例名称').fill('B'.repeat(120))
  const overflow = await page.getByRole('dialog').evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  expect(await page.getByRole('dialog').evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('preset-narrow.png'))
})

test('初始化后文件意外缺失明确报错，不静默重建模板', async () => {
  const original = await readFile(catalogPath(), 'utf8')
  await rm(catalogPath())
  await expect(load()).rejects.toThrow('预设库缺失')
  await writeFile(catalogPath(), '{malformed')
  await expect(load()).rejects.toThrow()
  await writeFile(catalogPath(), original)
  expect((await load()).presets).toHaveLength(2)
})
