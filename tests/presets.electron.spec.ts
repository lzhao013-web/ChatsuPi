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
  await expect(card).toContainText('模块不可用'); await card.getByRole('button', { name: '编辑预设：基础助手', exact: true }).click()
  const item = page.getByTestId('module-instance').last()
  await item.getByRole('button', { name: /^配置/ }).click(); await expect(page.getByRole('region', { name: '配置：待安装模块' })).toContainText('必须保留')
  await page.getByRole('button', { name: '模块操作' }).press('Enter')
  const remove = page.getByRole('button', { name: '移除实例', exact: true })
  await expect(remove).toBeFocused()
  await remove.press('Enter')
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  expect((await start(preset.id)).session).not.toBeNull()
})
test('完整界面管理自建预设，列表搜索、多资料、排序、停用、配置表单与首次人设选择', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设' }).click()
  await expect(page.getByRole('textbox', { name: '预设名称' })).toBeHidden()
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '预设名称' })).toBeFocused()
  await page.getByRole('textbox', { name: '预设名称' }).fill('研究预设')
  await page.getByRole('textbox', { name: '预设说明' }).fill('两份资料和 Web')
  await page.getByRole('button', { name: '返回模块', exact: true }).click()
  const addModule = page.getByRole('button', { name: '添加模块', exact: true })
  await expect(page.getByRole('region', { name: '模块目录' })).toHaveCount(0)
  await addModule.click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块' })
  await expect(search).toBeFocused()
  await expect(picker.getByRole('button', { name: '保存预设' })).toHaveCount(0)
  await search.fill('参考资料')
  await expect(page.getByTestId('module-catalog-item')).toHaveCount(1)
  await page.getByRole('button', { name: '添加文本资料' }).click()
  await expect(page.getByRole('heading', { name: '配置：文本资料' })).toBeFocused()
  await expect(page.getByRole('region', { name: '模块目录' })).toHaveCount(0)
  await page.getByLabel('资料正文').fill('资料 A')
  await addModule.click()
  await expect(page.getByRole('region', { name: '模块装配' })).toHaveCount(0)
  await picker.getByRole('button', { name: '取消选择' }).click()
  await expect(addModule).toBeFocused()
  await expect(page.getByRole('textbox', { name: '资料正文' })).toHaveValue('资料 A')
  await addModule.click()
  await page.getByRole('button', { name: '添加文本资料' }).click()
  await expect(page.getByRole('button', { name: '配置文本资料 #1', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '配置文本资料 #2', exact: true })).toBeVisible()
  const b = page.getByTestId('module-instance').nth(1)
  await page.getByLabel('实例名称').fill('第二份资料'); await page.getByLabel('资料正文').fill('资料 B')
  await page.getByLabel('默认启用', { exact: true }).uncheck()
  await expect(b).toContainText('已停用')
  await expect(page.getByRole('button', { name: '上移实例' })).toHaveCount(0)
  await page.getByRole('button', { name: '调整顺序' }).click()
  await b.getByRole('button', { name: '上移实例' }).click()
  await page.getByRole('button', { name: '完成调序' }).click()
  await addModule.click()
  const tools = picker.getByRole('button', { name: '工具', exact: true })
  await tools.click()
  await expect(tools).toHaveAttribute('aria-pressed', 'true')
  await captureWindow(app, test.info().outputPath('preset-module-picker.png'))
  await expect(page.getByTestId('module-catalog-item')).toHaveCount(2)
  await search.fill('公开静态网页')
  await expect(page.getByTestId('module-catalog-item')).toHaveCount(1)
  await picker.getByRole('button', { name: '内容', exact: true }).click()
  await expect(picker.getByText('没有匹配的模块。', { exact: false })).toBeVisible()
  await tools.click()
  await page.getByRole('button', { name: '添加Web 工具' }).click()
  await page.getByLabel('搜索后端').selectOption('exa')
  await addModule.click()
  await expect(page.getByRole('button', { name: '添加Web 工具' })).toBeDisabled()
  await search.press('Escape')
  await expect(addModule).toBeFocused()
  await expect(page.getByLabel('搜索后端')).toHaveValue('exa')
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  const preset = (await load()).presets.find((item) => item.name === '研究预设')!
  expect(preset.modules.map((item) => item.enabled)).toEqual([false, true, true]); expect(preset.modules[2].config.provider).toBe('exa')
  await captureWindow(app, test.info().outputPath('preset-library.png'))
  await page.getByRole('button', { name: '关闭编辑器' }).click()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator(`[role="radio"][data-preset-id="${preset.id}"]`).click(); await page.getByLabel('实体名称').fill('我的研究实体')
  await page.getByLabel('首个会话用户人设').selectOption('')
  await page.getByRole('button', { name: '创建实体与会话' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await load(), current = await load(state.sessions[0].id)
  expect(current.session!.settings.userPersonaId).toBeNull(); expect(current.tools).toHaveLength(2); expect(current.toolGrants).toHaveLength(0)
  expect(current.entities[0].instances[0].name).toBe('第二份资料')
})
test('界面复制预设和实体另存可用，不依赖原生输入弹窗', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByTestId('preset-item').first().getByRole('button', { name: /^预设操作：/ }).click()
  await page.getByRole('menuitem', { name: '复制预设', exact: true }).click()
  await expect(page.getByTestId('preset-item')).toHaveCount(3)
  await page.getByRole('button', { name: '关闭编辑器' }).click()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="assistant"]').click()
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openEntitySettings(page)
  await page.getByRole('button', { name: '另存为预设', exact: true }).click()
  await page.getByLabel('另存预设名称', { exact: true }).fill('界面另存')
  await page.getByLabel('预设说明（可选）', { exact: true }).fill('从实体另存的说明')
  await page.getByRole('button', { name: '确认另存预设', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('已另存为全局预设')
  expect((await load()).presets.find((item) => item.name === '界面另存')?.description).toBe('从实体另存的说明')
})

test('实体设置共用双栏模块装配、独立模块选择器、基本信息切换与窄窗口无溢出', async () => {
  await start('rp')
  await page.reload()
  await openEntitySettings(page, '预设验收实体')
  const dialog = page.getByRole('dialog', { name: '预设验收实体 · 实体设置', exact: true })
  await expect(dialog.getByRole('region', { name: '模块装配', exact: true })).toBeVisible()
  await expect(dialog.getByRole('region', { name: '模块目录', exact: true })).toHaveCount(0)
  const addModule = dialog.getByRole('button', { name: '添加模块', exact: true })
  await addModule.click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块', exact: true })
  await expect(search).toBeFocused()
  await picker.getByRole('button', { name: '工具', exact: true }).click()
  await expect(picker.getByTestId('module-catalog-item')).toHaveCount(2)
  await picker.getByRole('button', { name: '添加文件工具', exact: true }).click()
  await expect(page.getByRole('heading', { name: '配置：文件工具', exact: true })).toBeFocused()
  await expect(page.getByRole('button', { name: '另存为预设', exact: true })).toBeDisabled()
  await expect(page.getByText('保存实体后可另存', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '调整顺序', exact: true }).click()
  await page.getByTestId('module-instance').last().getByRole('button', { name: '上移实例', exact: true }).click()
  await page.getByRole('button', { name: '完成调序', exact: true }).click()
  await page.getByTestId('module-instance').first().getByRole('button', { name: /^配置/ }).click()
  const opening = page.getByRole('textbox', { name: '开场白（可留空）', exact: true })
  await opening.fill('{{unknown}}')
  await expect(page.getByTestId('module-instance').first()).toContainText('模板有问题')
  await opening.fill('')
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  const nameBox = page.getByRole('textbox', { name: '实体名称', exact: true })
  await expect(nameBox).toBeFocused()
  await nameBox.fill('更新后的实体')
  await page.getByRole('button', { name: '返回模块', exact: true }).click()
  await expect(page.getByRole('button', { name: '基本信息', exact: true })).toBeFocused()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(480)
  expect(await page.getByRole('dialog').evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('entity-editor-narrow.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const saved = (await load()).entities.find((item) => item.name === '更新后的实体')!
  expect(saved.instances.map((item) => item.moduleId)).toContain('file-tools')
})

test('预设库支持按模块搜索、空搜索态与确认删除，新建实体支持预设卡片、人设提示与全局快捷管理', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  const library = page.getByRole('dialog', { name: '管理全局预设', exact: true })
  const search = library.getByRole('searchbox', { name: '搜索预设', exact: true })
  await search.fill('表达规则')
  await expect(library.getByTestId('preset-item')).toHaveCount(1)
  await expect(library.getByTestId('preset-item')).toContainText('1v1 RP')
  await search.fill('根本不存在的预设关键词')
  await expect(library.getByTestId('preset-item')).toHaveCount(0)
  await expect(library.getByRole('heading', { name: '没有匹配的预设', exact: true })).toBeVisible()
  await library.getByRole('button', { name: '清空搜索', exact: true }).last().click()
  await expect(library.getByTestId('preset-item')).toHaveCount(2)
  const boxes = await Promise.all([0, 1].map((index) => library.getByTestId('preset-item').nth(index).boundingBox()))
  expect(boxes[0] && boxes[1] ? Math.abs(boxes[0].height - boxes[1].height) : Infinity).toBeLessThanOrEqual(1)
  const assistantCard = library.getByTestId('preset-item').filter({ hasText: '基础助手' })
  await assistantCard.getByRole('button', { name: '预设操作：基础助手', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(library).toBeVisible()
  await assistantCard.getByRole('button', { name: '预设操作：基础助手', exact: true }).click()
  await page.getByRole('menuitem', { name: '复制预设', exact: true }).click()
  await expect(library.getByTestId('preset-item')).toHaveCount(3)
  await library.getByTestId('preset-item').filter({ hasText: '基础助手 副本' }).getByRole('button', { name: '预设操作：基础助手 副本', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除预设', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除预设？', exact: true }).getByRole('button', { name: '删除预设', exact: true }).click()
  await expect(library.getByTestId('preset-item')).toHaveCount(2)
  await library.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(library).toHaveCount(0)

  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  const createDialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  const nameInput = createDialog.getByLabel('实体名称', { exact: true })
  await expect(nameInput).toBeFocused()
  await nameInput.fill('旅行伙伴')
  const blankCard = createDialog.locator('[role="radio"][data-preset-id=""]')
  await blankCard.focus()
  await page.keyboard.press('ArrowRight')
  await expect(createDialog.locator('[role="radio"][data-preset-id="assistant"]')).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(createDialog.locator('[role="radio"][data-preset-id="rp"]')).toHaveAttribute('aria-checked', 'true')
  await expect(createDialog.getByTestId('create-preset-preview')).toContainText('4 个初始模块')
  await createDialog.getByLabel('首个会话用户人设', { exact: true }).selectOption('')
  await expect(createDialog).toContainText('引用了用户人设名称')
  await createDialog.getByRole('button', { name: '管理人设', exact: true }).click()
  const globalDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await globalDialog.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await globalDialog.getByLabel('用户称呼', { exact: true }).fill('阿明')
  await globalDialog.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(createDialog).toBeVisible()
  await expect(nameInput).toHaveValue('旅行伙伴')
  await expect(createDialog.locator('[role="radio"][data-preset-id="rp"]')).toHaveAttribute('aria-checked', 'true')
  const addedPersona = (await load()).global.personas.find((item) => item.name === '阿明')!
  await createDialog.getByLabel('首个会话用户人设', { exact: true }).selectOption(addedPersona.id)
  await expect(createDialog).not.toContainText('引用了用户人设名称')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(480)
  expect(await createDialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('create-entity-narrow.png'))
  await createDialog.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(createDialog).toHaveCount(0)
  const created = await load(), current = await load(created.sessions[0].id)
  expect(created.entities.some((item) => item.name === '旅行伙伴')).toBe(true)
  expect(current.session!.messages[0]?.text).toContain('阿明')
})

test('多实体、多预设与多模块场景下保持防撑爆、无双滚、支持列表视图与快捷筛选', async () => {
  await page.evaluate(async () => {
    const state = await window.chatsupiChat.load(null)
    const textRef = state.modules.find((m) => m.moduleId === 'text-reference')!
    const fileTools = state.modules.find((m) => m.moduleId === 'file-tools')!
    const heavyModules: GlobalPreset['modules'] = Array.from({ length: 13 }, (_, index) => ({
      templateId: crypto.randomUUID(),
      moduleId: textRef.moduleId,
      name: `资料模块 ${index + 1}`,
      configVersion: textRef.configVersion,
      enabled: index % 4 !== 0,
      config: { text: `内容 ${index + 1}` },
    }))
    heavyModules.push({
      templateId: crypto.randomUUID(),
      moduleId: fileTools.moduleId,
      name: fileTools.name,
      configVersion: fileTools.configVersion,
      enabled: true,
      config: structuredClone(fileTools.defaultConfig),
    })
    const heavy = await window.chatsupiChat.command({
      type: 'preset.save',
      id: null,
      revision: 0,
      content: { name: '大型多模块预设', description: '包含 14 个模块用于验证截断与双栏布局', modules: heavyModules },
    })
    if (heavy.kind !== 'preset') throw new Error('未创建大型预设')
    for (let i = 1; i <= 15; i++) {
      await window.chatsupiChat.command({
        type: 'preset.save',
        id: null,
        revision: 0,
        content: { name: `批量预设 ${i}`, description: `第 ${i} 个预设说明`, modules: [] },
      })
    }
    const fresh = await window.chatsupiChat.load(null)
    const heavyPreset = fresh.presets.find((p) => p.id === heavy.id)!
    await window.chatsupiChat.command({
      type: 'entity.start',
      name: '多模块目标实体',
      preset: { id: heavyPreset.id, revision: heavyPreset.revision },
      modelProfileId: fresh.global.defaultModelProfileId,
      userPersonaId: null,
    })
    for (let i = 1; i <= 8; i++) {
      await window.chatsupiChat.command({ type: 'entity.create', name: `批量实体 ${i}`, presetId: null })
    }
  })
  await page.reload()

  // 1. 侧栏实体多时自动出现筛选框并精准过滤
  const nav = page.getByRole('navigation', { name: '实体和会话', exact: true })
  const entitySearch = nav.getByRole('searchbox', { name: '筛选实体', exact: true })
  await expect(entitySearch).toBeVisible()
  await entitySearch.fill('目标实体')
  await expect(nav.locator('.entity-group')).toHaveCount(1)
  await expect(nav.getByRole('button', { name: '多模块目标实体', exact: true })).toBeVisible()
  await entitySearch.fill('完全匹配不到的实体')
  await expect(nav.getByText('没有匹配的实体。', { exact: false })).toBeVisible()
  await nav.getByRole('button', { name: '清空筛选', exact: true }).click()
  await expect(nav.locator('.entity-group')).toHaveCount(9)

  // 2. 预设库多预设与多模块：卡片截断、含工具筛选、切换列表视图
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  const library = page.getByRole('dialog', { name: '管理全局预设', exact: true })
  const heavyCard = library.getByTestId('preset-item').filter({ hasText: '大型多模块预设' })
  await expect(heavyCard).toContainText('+10 个')
  await library.getByRole('button', { name: '含工具', exact: true }).click()
  await expect(library.getByTestId('preset-item')).toHaveCount(1)
  await library.getByRole('button', { name: '全部', exact: true }).click()
  await library.getByRole('button', { name: '列表视图', exact: true }).click()
  await expect(library.locator('.preset-library-list')).toBeVisible()
  await expect(library.getByTestId('preset-item')).toHaveCount(18)
  await captureWindow(app, test.info().outputPath('preset-library-list-view.png'))
  await library.getByRole('button', { name: '关闭', exact: true }).click()

  // 3. 新建实体双栏：无外层滚动打架、选 14 模块预设不挤出名称/模型表单、支持展开收起与筛选提示
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  const createDialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  const presetFilter = createDialog.getByRole('searchbox', { name: '筛选预设', exact: true })
  await expect(presetFilter).toBeVisible()
  await createDialog.getByRole('radio', { name: /大型多模块预设/ }).click()
  const preview = createDialog.getByTestId('create-preset-preview')
  await expect(preview).toContainText('14 个初始模块')
  await expect(preview.getByRole('button', { name: '+8 个更多', exact: true })).toBeVisible()
  await expect(createDialog.getByLabel('实体名称', { exact: true })).toBeInViewport()
  await expect(createDialog.getByLabel('首个会话使用模型', { exact: true })).toBeInViewport()
  await captureWindow(app, test.info().outputPath('create-entity-many-presets.png'))
  await preview.getByRole('button', { name: '+8 个更多', exact: true }).click()
  await expect(preview.getByRole('button', { name: '收起', exact: true })).toBeVisible()
  await preview.getByRole('button', { name: '收起', exact: true }).click()
  await presetFilter.fill('批量预设 15')
  await expect(createDialog).toContainText('当前已选：大型多模块预设（已筛选隐藏）')
  await createDialog.getByRole('button', { name: '显示全部', exact: true }).click()
  await createDialog.getByRole('button', { name: '取消', exact: true }).click()

  // 4. 实体设置多模块：左侧模块清单自动提供筛选框
  await openEntitySettings(page, '多模块目标实体')
  const moduleFilter = page.getByRole('searchbox', { name: '筛选已装配模块', exact: true })
  await expect(moduleFilter).toBeVisible()
  await moduleFilter.fill('资料模块 13')
  await expect(page.getByTestId('module-instance')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '调整顺序', exact: true })).toBeDisabled()
  await moduleFilter.fill('')
  await expect(page.getByTestId('module-instance')).toHaveCount(14)
  await expect(page.getByRole('button', { name: '调整顺序', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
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
test('RP 预设分开提示开场白的创建条件和字段错误，正常预览按需展开', async () => {
  await command({ type: 'global.save', config: { ...(await load()).global, defaultUserPersonaId: null } })
  await page.reload()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByTestId('preset-item').filter({ hasText: '1v1 RP' }).click()
  await expect(page.getByRole('heading', { name: '编辑全局预设：1v1 RP' })).toBeVisible()
  const character = page.getByRole('button', { name: '配置角色设定', exact: true })
  await expect(character).toHaveAccessibleDescription('创建时需要用户人设')
  await character.click()
  const opening = page.getByRole('textbox', { name: '开场白（可留空）', exact: true })
  await expect(opening).toHaveAccessibleDescription('创建时需要选择带名称的用户人设。 当前没有可用于预览的全局默认人设。')
  await opening.fill('{{user}}，{{unknown}}，你来了。')
  await expect(opening).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByTestId('template-error')).toContainText('未知模板变量 {{unknown}}')
  await expect(page.getByTestId('module-instance').first()).toContainText('模板有问题')
  const validOpening = String.raw`{{char}}对\{{user}}说：“你来了。”` + '\n故事开始了。'.repeat(200)
  await opening.fill(validOpening)
  await expect(page.getByTestId('template-error')).toHaveCount(0)
  await expect(opening).not.toHaveAttribute('aria-describedby')
  const preview = page.getByTestId('template-preview').last()
  await expect(preview).toBeHidden()
  await page.getByText('模板展开预览', { exact: true }).last().click()
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('林对{{user}}说：“你来了。”')
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('button', { name: '添加文本资料', exact: true }).click()
  await page.getByRole('textbox', { name: '资料正文', exact: true }).fill('补充背景')
  await page.getByRole('button', { name: '调整顺序' }).click()
  await page.getByTestId('module-instance').last().getByRole('button', { name: '上移实例' }).click()
  await page.getByRole('button', { name: '完成调序' }).click()
  await captureWindow(app, test.info().outputPath('preset-rp-editor.png'))
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  const saved = (await load()).presets.find((preset) => preset.id === 'rp')!
  expect(saved.modules[0].config.opening).toBe(validOpening)
  expect(saved.modules.at(-2)?.config.text).toBe('补充背景')
})

test('窄窗口放大后模块目录只滚动搜索结果，筛选后从头显示', async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(480, 640)
    window.webContents.setZoomFactor(1.5)
  })
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设' }).click()
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const results = picker.getByRole('region', { name: '模块搜索结果', exact: true })
  const tools = picker.getByRole('button', { name: '工具', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块' })
  const last = results.getByRole('button', { name: '添加Web 工具' })
  await expect(last).not.toBeInViewport()
  await results.press('End')
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(search).toBeInViewport({ ratio: 1 })
  await expect(tools).toBeInViewport({ ratio: 1 })
  await expect(picker.getByRole('button', { name: '取消选择' })).toBeInViewport({ ratio: 1 })
  await tools.click()
  await expect(results.getByRole('button', { name: '添加文件工具' })).toBeInViewport({ ratio: 1 })
  const fileRow = results.getByTestId('module-catalog-item').filter({ hasText: '文件工具' })
  const version = fileRow.getByText(/版本 \d.*只能添加一份/)
  await expect(version).toBeHidden()
  await fileRow.getByText('文件工具', { exact: true }).click()
  await expect(version).toBeVisible()
  await captureWindow(app, test.info().outputPath('preset-module-picker-narrow.png'))
})

test('窄窗口可以编辑长名称预设和模块，表单不产生横向溢出', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '新建空白预设' }).click()
  await page.getByRole('button', { name: '基本信息', exact: true }).click()
  await page.getByRole('textbox', { name: '预设名称', exact: true }).fill('A'.repeat(120))
  await page.getByRole('button', { name: '返回模块', exact: true }).click()
  const addModule = page.getByRole('button', { name: '添加模块', exact: true })
  await addModule.click()
  await page.getByRole('button', { name: '添加通用指令' }).click()
  await page.getByLabel('实例名称').fill('B'.repeat(120))
  await page.getByLabel('指令正文').fill('长指令正文。\n'.repeat(200))
  await expect(addModule).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: '返回预设列表' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: '保存预设', exact: true })).toBeInViewport({ ratio: 1 })
  const overflow = await page.getByRole('dialog').evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('preset-editor-narrow.png'))
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  expect(await page.getByRole('dialog').evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.getByRole('region', { name: '预设列表', exact: true }).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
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
