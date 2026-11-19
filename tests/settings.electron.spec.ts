import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'

let app: ElectronApplication, page: Page, profile: string
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-settings-'))
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHATSUPI_ENABLE_PROBE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:12345/v1', modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  await page.reload()
})
test.afterEach(async () => {
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('设置按应用与模块组织，没有实体也可配置模块，宽窄窗口保留导航和保存操作', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const application = settings.getByRole('group', { name: '应用设置', exact: true })
  const modules = settings.getByRole('group', { name: '模块设置', exact: true })
  await expect(application.getByRole('button')).toHaveText(['模型配置', '运行预算', '外观'])
  await expect(modules.getByRole('button')).toHaveText(['用户人设', '网络工具'])
  expect((await load()).entities).toHaveLength(0)
  for (const [width, height] of [[1280, 840], [480, 640]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
    await page.setViewportSize({ width, height })
    for (const name of ['模型配置', '用户人设', '网络工具', '运行预算', '外观']) {
      const trigger = settings.getByRole('button', { name, exact: true })
      await trigger.focus(); await trigger.press('Enter')
      await expect(trigger).toHaveAttribute('aria-current', 'page')
      await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible()
      expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      await expect(settings.getByRole('button', { name: name === '网络工具' ? '关闭' : '保存全局设置', exact: true })).toBeInViewport()
      await captureWindow(app, test.info().outputPath(`settings-${name}-${width}.png`))
    }
  }
})

test('模块人设与应用设置共享普通草稿，切换不丢失，默认选择只影响新会话', async () => {
  const made = await command({ type: 'entity.create', name: '设置助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const first = await command({ type: 'session.create', entityId: made.id, title: '已有会话' })
  if (first.kind !== 'session') throw new Error('没有会话')
  const before = (await load(first.id)).session!
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await settings.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await settings.getByLabel('用户称呼', { exact: true }).fill('项目维护者')
  await settings.getByRole('textbox', { name: '用户身份与背景', exact: true }).fill('负责桌面客户端的维护与发布。')
  const [newPersona] = await settings.getByRole('combobox', { name: '新会话默认用户人设', exact: true }).selectOption({ label: '项目维护者' })
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.getByLabel('模型请求上限（次）', { exact: true }).fill('6')
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await expect(settings.getByLabel('用户称呼', { exact: true })).toHaveValue('项目维护者')
  await expect(settings.getByRole('textbox', { name: '用户身份与背景', exact: true })).toHaveValue('负责桌面客户端的维护与发布。')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('status')).toContainText('全局设置已保存')
  const after = await load(first.id)
  expect(after.global.defaultUserPersonaId).toBe(newPersona)
  expect(after.global.runBudget).toEqual({ requests: 6 })
  expect(after.session).toEqual(before)
  const second = await command({ type: 'session.create', entityId: made.id, title: '新会话' })
  if (second.kind !== 'session') throw new Error('没有会话')
  expect((await load(second.id)).session!.settings.userPersonaId).toBe(newPersona)
})

test('删除未被引用的默认人设后可保存空人设库，并从空状态重新添加', async () => {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: '用户人设', exact: true }).click()
  await settings.getByRole('button', { name: '删除用户人设', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除用户人设？', exact: true }).getByRole('button', { name: '删除用户人设', exact: true }).click()
  await expect(settings.getByText('还没有用户人设', { exact: true })).toBeVisible()
  await expect(settings.getByRole('combobox', { name: '新会话默认用户人设', exact: true })).toHaveValue('')
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(settings.getByRole('status')).toContainText('全局设置已保存')
  const empty = (await load()).global
  expect(empty.personas).toEqual([]); expect(empty.defaultUserPersonaId).toBeNull()
  await captureWindow(app, test.info().outputPath('settings-empty-personas.png'))
  await settings.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await settings.getByLabel('用户称呼', { exact: true }).fill('资料整理者')
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const next = (await load()).global
  expect(next.personas).toMatchObject([{ name: '资料整理者', description: '' }])
  expect(next.defaultUserPersonaId).toBeNull()
})

test('会话内管理全局人设后返回仍保留会话草稿，新增人设可以立即选择并保存', async () => {
  const made = await command({ type: 'entity.create', name: '设置助手', presetId: 'assistant' })
  if (made.kind !== 'entity') throw new Error('没有实体')
  const created = await command({ type: 'session.create', entityId: made.id, title: '快捷配置会话' })
  if (created.kind !== 'session') throw new Error('没有会话')
  await page.reload(); await openSession(page, '快捷配置会话')
  const before = (await load(created.id)).session!
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  const session = page.getByRole('dialog', { name: '会话设置', exact: true })
  await session.getByLabel('本会话工作目录', { exact: true }).fill(profile)
  await session.getByRole('button', { name: '管理用户人设', exact: true }).click()
  const global = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(global.getByRole('heading', { name: '用户人设', exact: true })).toBeVisible()
  await global.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await global.getByLabel('用户称呼', { exact: true }).fill('审阅者')
  await global.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(session).toBeVisible()
  await expect(session.getByLabel('本会话工作目录', { exact: true })).toHaveValue(profile)
  expect((await load(created.id)).session).toEqual(before)
  const personaId = (await load()).global.personas.find((persona) => persona.name === '审阅者')!.id
  await session.getByRole('combobox', { name: '使用用户人设', exact: true }).selectOption(personaId)
  await session.getByRole('button', { name: '保存会话设置', exact: true }).click()
  expect((await load(created.id)).session!.settings).toEqual({ ...before.settings, userPersonaId: personaId, workspaceDirectory: profile })
})
