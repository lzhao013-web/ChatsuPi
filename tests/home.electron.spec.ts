import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'

async function launchApp(profile: string) {
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    CHATSUPI_USER_DATA: profile,
    CHATSUPI_TEST_BACKGROUND: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: executablePath ? [] : [resolve('apps/desktop')],
    cwd: executablePath ? profile : process.cwd(),
    env,
  })
  const page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
  return { app, page }
}

test('主页快速上手跟随配置状态联动，支持收起持久化、起点预选、向导预填草稿与左上角回主页', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-home-'))
  let app: ElectronApplication | undefined
  try {
    let launched = await launchApp(profile)
    app = launched.app
    let { page } = launched

    await expect(page.getByRole('heading', { name: '欢迎使用 ChatsuPi' })).toBeVisible()
    const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
    const brandButton = navigation.getByRole('button', { name: 'ChatsuPi', exact: true })
    await expect(brandButton).toHaveAttribute('aria-current', 'page')

    const onboarding = page.getByRole('region', { name: '快速上手', exact: true })
    await expect(onboarding).toBeVisible()

    await onboarding.getByRole('button', { name: '跳过引导' }).click()
    await expect(onboarding).toHaveCount(0)
    await page.getByRole('button', { name: '尚未配置模型 · 去设置 →' }).click()
    const settingsDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
    await expect(settingsDialog).toBeVisible()
    await expect(settingsDialog.getByRole('button', { name: '模型配置', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Escape')
    await expect(settingsDialog).toHaveCount(0)

    // 跳过引导后仍能独立配置用户人设。
    await page.getByRole('button', { name: '设人设', exact: true }).click()
    await expect(settingsDialog.getByRole('button', { name: '用户人设', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(settingsDialog.getByText('还没有用户人设', { exact: true })).toBeVisible()
    await settingsDialog.getByRole('button', { name: '添加用户人设', exact: true }).click()
    await settingsDialog.getByLabel('用户称呼', { exact: true }).fill('山野旅人')
    await settingsDialog.getByRole('button', { name: '设为新会话默认', exact: true }).click()
    await settingsDialog.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(settingsDialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: '山野旅人', exact: true })).toBeVisible()

    // 重新进入后可再次跳过，重启后保持收起。
    await page.getByRole('button', { name: '入门指引' }).click()
    await onboarding.getByRole('button', { name: '跳过引导' }).click()
    await expect(onboarding).toHaveCount(0)
    await expect(page.getByRole('button', { name: '尚未配置模型 · 去设置 →', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '入门指引', exact: true })).toBeVisible()

    await app.close()
    app = undefined
    launched = await launchApp(profile)
    app = launched.app
    page = launched.page
    await expect(page.getByRole('region', { name: '快速上手', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '尚未配置模型 · 去设置 →', exact: true })).toBeVisible()

    // 配置免密连接作为默认模型后，未配置模型提醒隐去，展开指引显示“已就绪”
    await page.evaluate(async () => {
      const state = await window.chatsupiChat.load(null)
      const connectionId = crypto.randomUUID()
      const modelId = crypto.randomUUID()
      await window.chatsupiChat.command({
        type: 'global.save',
        config: {
          ...state.global,
          defaultModelProfileId: modelId,
          connections: [...state.global.connections, { id: connectionId, name: '本机服务', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }],
          models: [...state.global.models, { id: modelId, name: '本机测试模型', modelId: 'local-test', connectionId, maxTokens: 512, temperature: null }],
        },
      })
    })
    await page.reload()
    await expect(page.getByRole('button', { name: '尚未配置模型 · 去设置 →', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '入门指引', exact: true }).click()
    const reopened = page.getByRole('region', { name: '快速上手', exact: true })
    await expect(reopened.getByRole('button', { name: '已就绪', exact: true })).toBeVisible()
    await expect(reopened.getByRole('button', { name: '开始聊天', exact: true })).toBeVisible()
    await captureWindow(app, test.info().outputPath('home-connected.png'))

    // 起点磁贴预选对应来源，未修改按 Esc 直接关闭不弹放弃确认框
    const tiles = page.getByRole('region', { name: '创建实体起点', exact: true })
    for (const [label, selector] of [
      ['基础助手', '[role="radio"][data-preset-id="assistant"]'],
      ['1v1 角色扮演', '[role="radio"][data-preset-id="rp"]'],
      ['空白实体', '[role="radio"][data-preset-id=""]'],
      ['从文件导入', '[role="radio"]:has-text("从文件导入")'],
    ] as const) {
      await tiles.getByRole('button', { name: label, exact: true }).click()
      const createDialog = page.getByRole('dialog', { name: '新建实体', exact: true })
      await expect(createDialog).toBeVisible()
      await expect(createDialog.locator(selector)).toHaveAttribute('aria-checked', 'true')
      await page.keyboard.press('Escape')
      await expect(createDialog).toHaveCount(0)
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
    }

    // 向导灵感短胶囊：空白会话复用不堆空会话，已有消息时自动新建空白向导单聊；纯点“问问 ChatsuPi 向导”继续当前会话
    await page.getByRole('button', { name: '装一块状态面板', exact: true }).click()
    const composer = page.getByLabel('输入消息')
    await expect(composer).toBeVisible()
    await expect(composer).toHaveValue('给我的角色装一块能记录关键状态与进度的交互状态面板')
    await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-message')).toHaveCount(0)

    const navBrand = page.getByRole('navigation', { name: '实体和会话', exact: true }).getByRole('button', { name: 'ChatsuPi', exact: true })
    await expect(navBrand).not.toHaveAttribute('aria-current', 'page')
    await navBrand.click()
    await expect(page.getByRole('heading', { name: '你的对话，由你组合', exact: true })).toBeVisible()
    await expect(navBrand).toHaveAttribute('aria-current', 'page')

    // 上次向导单聊仍为空白时换点另一胶囊，复用同一空白会话并替换草稿
    await page.getByRole('button', { name: '建一个审稿助手', exact: true }).click()
    await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
    await expect(composer).toHaveValue('帮我新建一个逐章点评的小说审稿助手，再给它加一本会话记忆本')

    // 当前向导会话产生消息后，回主页再点胶囊应新建空白向导会话“对话 2”
    await page.evaluate(async () => {
      const catalog = await window.chatsupiChat.load(null)
      const firstGuide = catalog.sessions.find((s) => s.entityId === catalog.guideEntityId)!
      const loaded = await window.chatsupiChat.load(firstGuide.id)
      await window.chatsupiChat.command({
        type: 'message.insert',
        sessionId: firstGuide.id,
        version: loaded.session!.version,
        role: 'user',
        text: '之前的旧配置任务',
      })
    })
    await navBrand.click()
    await page.getByRole('button', { name: '导入酒馆世界书', exact: true }).click()
    await expect(page.getByRole('heading', { name: '对话 2', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-message')).toHaveCount(0)
    await expect(composer).toHaveValue('怎么导入 SillyTavern 世界书，并在发消息前查看有没有命中条目？')

    // 为“对话 2”也写入消息后，回主页点“问问 ChatsuPi 向导”保持继续“对话 2”
    await page.evaluate(async () => {
      const catalog = await window.chatsupiChat.load(null)
      const secondGuide = catalog.sessions.find((s) => s.entityId === catalog.guideEntityId && s.title === '对话 2')!
      const loaded = await window.chatsupiChat.load(secondGuide.id)
      await window.chatsupiChat.command({
        type: 'message.insert',
        sessionId: secondGuide.id,
        version: loaded.session!.version,
        role: 'user',
        text: '正在询问世界书',
      })
    })
    await navBrand.click()
    await page.getByRole('button', { name: '问问 ChatsuPi 向导', exact: true }).click()
    await expect(page.getByRole('heading', { name: '对话 2', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-message')).toContainText('正在询问世界书')
    await navBrand.click()
    await expect(page.getByRole('heading', { name: '你的对话，由你组合', exact: true })).toBeVisible()
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('AI 向导默认置顶，离线可查看步骤，选择会话模型后示例只填入草稿', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-guide-start-'))
  const { app, page } = await launchApp(profile)
  try {
    const navigation = page.getByRole('navigation', { name: '实体和会话' })
    const entry = navigation.getByRole('button', { name: 'AI 向导', exact: true })
    const guide = page.getByRole('region', { name: 'AI 向导指引' })
    const button = (name: string) => guide.getByRole('button', { name, exact: true })
    const composer = page.getByLabel('输入消息', { exact: true })
    await expect(navigation).not.toContainText('需要模型')
    await expect(entry).toHaveAccessibleDescription('已置顶')
    await entry.press('Enter')
    await expect(guide.getByRole('heading', { name: '你想先做什么？' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button('接入聊天模型')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(guide.getByRole('listitem')).toHaveCount(3)
    await button('打开模型设置').click()
    const settings = page.getByRole('dialog', { name: '全局设置' })
    await expect(settings.getByRole('button', { name: '本地模型' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button('返回指引').click()
    await expect(button('接入聊天模型')).toBeFocused()
    await button('创建助手或角色').press('Enter')
    await page.keyboard.press('Escape')
    await expect(button('创建助手或角色')).toBeFocused()
    await navigation.getByRole('button', { name: 'ChatsuPi', exact: true }).click()
    await expect(page.getByRole('heading', { name: '欢迎使用 ChatsuPi' })).toBeVisible()
    await entry.click()
    await button('跟着练习').click()
    await button('开始操作练习').click()
    await expect(page.getByRole('heading', { name: '课程导航' })).toBeVisible()
    await expect(guide).toHaveCount(0)

    const model = await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', modelId: 'guide-test', authMode: 'none' }, maxTokens: 512, temperature: null })
    await page.reload()
    await entry.click()
    await button('为向导选择模型').click()
    await button('打开会话设置').click()
    const selection = page.getByRole('combobox', { name: '使用模型', exact: true })
    await expect(selection).toHaveValue('')
    await selection.selectOption(model)
    await page.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await button('建一个审稿助手').press('Enter')
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue(/逐章点评的小说审稿助手/)
    await composer.fill('帮我检查设置，只给建议。')
    await button('试试现成的角色').click()
    await button('返回指引').click()
    await expect(composer).toHaveValue('帮我检查设置，只给建议。')
    await expect(button('建一个审稿助手')).toHaveCount(0)
    const result = await page.evaluate(async () => {
      const state = await window.chatsupiChat.load(null)
      const sessions = state.sessions.filter(s => s.entityId === state.guideEntityId)
      const chat = await window.chatsupiChat.load(sessions[0].id)
      return { count: sessions.length, messages: chat.session!.messages.length, runs: chat.executions.length }
    })
    expect(result).toEqual({ count: 1, messages: 0, runs: 0 })
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('工作空间按实际访问续聊，区分多人场景与单聊，重启后仍可找回完整指引', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-workspace-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    let page = launched.page
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const main = () => page.getByRole('main')
    const home = () => button('ChatsuPi').click()
    await button('跳过引导').click()
    await expect(button('入门指引')).toBeVisible()
    const ids = await page.evaluate(async () => {
      const { command } = window.chatsupiChat
      const a = await command({ type: 'entity.create', name: '林间旅人', presetId: 'assistant' })
      const b = await command({ type: 'entity.create', name: '审稿助手', presetId: 'assistant' })
      if (a.kind !== 'entity' || b.kind !== 'entity') throw new Error('未创建实体')
      await command({ type: 'entity.pin', id: b.id, pinned: true })
      const first = await command({ type: 'session.create', entityId: a.id, title: '湖畔来信' })
      const group = await command({ type: 'scene.create', memberIds: [a.id, b.id], name: '雾都剧场', background: '' })
      if (first.kind !== 'session' || group.kind !== 'session') throw new Error('未创建会话')
      await command({ type: 'session.rename', sessionId: group.id, title: '旧站台' })
      return { first: first.id, group: group.id }
    })
    await page.reload()
    await expect(main().getByRole('heading', { name: '我的工作空间' })).toBeVisible()
    await expect(main().getByRole('heading', { name: '旧站台' })).toBeVisible()
    await expect(main().getByText('最近创建')).toBeVisible()
    await button('继续对话').click()
    await expect(button('成员与发言')).toBeVisible()
    await home()
    await main().getByRole('button', { name: /湖畔来信/ }).press('Enter')
    await expect(page.getByRole('heading', { name: '湖畔来信' })).toBeVisible()
    await page.getByLabel('输入消息').fill('保留在草稿里')
    await home()
    await expect(main().getByRole('heading', { name: '湖畔来信' })).toBeVisible()
    await expect(main().getByRole('region', { name: '最近会话' }).getByRole('button')).toHaveCount(1)
    await button('继续对话').click()
    await expect(page.getByLabel('输入消息')).toHaveValue('保留在草稿里')
    await home()
    const before = await page.evaluate(async (id) => (await window.chatsupiChat.load(id)).sessions, ids.group)
    expect(before.find(s => s.id === ids.first)?.version).toBe(1)
    await app.close()
    const restarted = await launchApp(profile)
    app = restarted.app
    page = restarted.page
    await expect(main().getByRole('heading', { name: '湖畔来信' })).toBeVisible()
    expect(await page.evaluate(async () => (await window.chatsupiChat.load(null)).sessions)).toEqual(before)
    await button('入门指引').click()
    await expect(page.getByRole('region', { name: '快速上手' })).toBeVisible()
    await button('去配置').click()
    await expect(page.getByRole('dialog', { name: '全局设置' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(button('基础助手')).toBeVisible()
    await expect(button('建一个审稿助手')).toBeVisible()
    await button('返回工作空间').click()
    await expect(button('尚未配置模型 · 去设置 →')).toBeVisible()
    const quick = main().getByRole('region', { name: '发起新对话' })
    await expect(quick.getByRole('button', { name: /新建会话/ }).first()).toContainText('审稿助手')
    await quick.getByRole('button', { name: /林间旅人/ }).click()
    await expect(page.getByRole('heading', { name: '对话 2' })).toBeVisible()
    const after = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(after.sessions).toHaveLength(3)
    expect(after.active).toEqual([])
    expect(after.global.chatPreferences.hideHomeGuide).toBe(true)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('窄窗口的工作空间限制最近会话数量，长标题不挤出创建和指引入口', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-home-narrow-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    await page.evaluate(async () => {
      const { command } = window.chatsupiChat
      const entity = await command({ type: 'entity.create', name: '旅行笔记'.repeat(20), presetId: 'assistant' })
      if (entity.kind !== 'entity') throw new Error('未创建实体')
      for (let i = 1; i <= 6; i++) await command({ type: 'session.create', entityId: entity.id, title: `第 ${i} 章 ${'沿着湖岸走向车站'.repeat(12)}` })
    })
    await page.setViewportSize({ width: 480, height: 600 })
    await page.reload()
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: /^第 6 章/ })).toBeVisible()
    const recents = main.getByRole('region', { name: '最近会话' })
    await expect(recents.getByRole('button')).toHaveCount(4)
    await expect(recents.getByRole('button').first()).toContainText('第 5 章')
    await expect(main.getByRole('region', { name: '发起新对话' }).getByRole('button', { name: /新建会话/ })).toHaveCount(1)
    expect(await page.locator('.home-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await main.getByRole('button', { name: '从文件导入' }).click()
    await expect(page.getByRole('radio', { name: /从文件导入/ })).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await main.getByRole('button', { name: '新建实体' }).click()
    await expect(page.getByRole('dialog', { name: '新建实体' })).toBeVisible()
    await page.keyboard.press('Escape')
    await main.getByRole('button', { name: '多人会话' }).click()
    await expect(page.getByRole('dialog', { name: '新建多人会话' })).toBeVisible()
    await page.keyboard.press('Escape')
    await main.getByRole('button', { name: '入门指引' }).click()
    await expect(main.getByRole('region', { name: '快速上手' })).toBeInViewport()
    await expect(main.getByRole('region', { name: '创建实体起点' })).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.home-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await main.getByRole('button', { name: '返回工作空间' }).click()
    await expect(main.getByRole('button', { name: '继续对话' })).toBeInViewport()
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('从主页进入模型配置和新建实体，表单与弹窗操作保持同一规格', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-controls-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    await page.setViewportSize({ width: 1280, height: 840 })
    const shape = (element: HTMLElement) => {
      const { fontSize, borderRadius } = getComputedStyle(element)
      return { fontSize, borderRadius, height: element.offsetHeight }
    }
    await page.getByRole('button', { name: '跳过引导' }).click()
    const configure = page.getByRole('button', { name: '尚未配置模型 · 去设置 →', exact: true })
    const compact = await configure.evaluate(shape)
    await configure.click()
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
    await settings.getByRole('button', { name: '本地模型', exact: true }).click()
    const field = await settings.getByRole('combobox', { name: '接入方式', exact: true }).evaluate(shape)
    const action = await settings.getByRole('button', { name: '保存并继续', exact: true }).evaluate(shape)
    expect(compact.height).toBeLessThan(field.height)
    expect(field.height).toBeLessThan(action.height)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '放弃修改', exact: true }).click()
    await page.getByRole('button', { name: '基础助手', exact: true }).click()
    const create = page.getByRole('dialog', { name: '新建实体', exact: true })
    for (const name of ['实体名称', '首个会话使用模型']) {
      expect(await create.getByLabel(name, { exact: true }).evaluate(shape)).toEqual(field)
    }
    for (const name of ['取消', '创建实体与会话']) {
      expect(await create.getByRole('button', { name, exact: true }).evaluate(shape)).toEqual(action)
    }
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

async function openOptionalPractice(page: Page) {
  const setup = page.getByRole('region', { name: '快速上手', exact: true })
  const practice = setup.getByRole('button', { name: '操作练习（可选）' })
  const help = setup.getByText('接入帮助', { exact: true })
  await expect(help).toBeVisible()
  await expect(practice).toBeHidden()
  await help.press('Enter')
  await practice.press('Enter')
}

test('从接入帮助打开可选的操作练习并绑定课程导航面板，重复开启复用原会话', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-home-practice-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched

    await openOptionalPractice(page)

    await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-message').first()).toContainText('看课不需要发送消息')
    const panelRegion = page.getByRole('region', { name: '初始状态面板', exact: true })
    await expect(panelRegion.getByRole('heading', { name: '课程导航', exact: true })).toBeVisible()
    const course = panelRegion.frameLocator('iframe[title="课程导航"]')
    const button = (name: string | RegExp) => course.getByRole('button', { name, exact: true })
    await button('我找到了').press('Enter')
    await expect(button('完成这一步')).toBeDisabled()
    await button('配置模型').click()
    await expect(page.getByRole('list', { name: '接入进度' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button('先学创建助手').click()
    await button('新建实体').click()
    const create = page.getByRole('dialog', { name: '新建实体' })
    await expect(create.locator('[data-preset-id="assistant"]')).toHaveAttribute('aria-checked', 'true')
    await create.getByRole('button', { name: '取消', exact: true }).click()
    await button('课程目录').click()
    await button(/认识 ChatsuPi/).click()
    await button(/选好聊天用的模型/).click()
    await button('稍后再学').click()
    await expect(course.getByRole('heading', { name: '发送第一条消息' })).toBeVisible()
    await expect(button('完成这一步')).toBeDisabled()
    const input = page.getByLabel('输入消息', { exact: true })
    await input.fill('留着我的草稿')
    await expect(button('填入示例')).toBeDisabled()
    await page.setViewportSize({ width: 480, height: 680 })
    await button('课程目录').press('Enter')
    await expect(course.getByText('已完成 1 / 39')).toBeVisible()
    await button(/组合能力/).click()
    await button(/让模板自动填入日期/).click()
    await expect(course.getByRole('heading', { name: '让模板自动填入日期' })).toBeVisible()
    await expect(input).toHaveValue('留着我的草稿')
    await expect(page.getByTestId('chat-message')).toHaveCount(1)
    expect(await course.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.setViewportSize({ width: 1150, height: 760 })

    const firstState = await page.evaluate(() => window.chatsupiChat.load(null))
    const practiceEntities = firstState.entities.filter((entity) => entity.name === 'ChatsuPi 操作向导')
    expect(practiceEntities).toHaveLength(1)
    expect(firstState.global.statusPanels?.flatMap((group) => group.styles.map((style) => style.name))).toEqual(['课程导航'])

    const navBrand = page.getByRole('navigation', { name: '实体和会话', exact: true }).getByRole('button', { name: 'ChatsuPi', exact: true })
    await navBrand.click()
    const continueBtn = page.getByRole('region', { name: '快速上手', exact: true }).getByRole('button', { name: '继续练习 →', exact: true })
    await expect(continueBtn).toBeVisible()

    await continueBtn.click()
    await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
    await expect(course.getByRole('heading', { name: '让模板自动填入日期' })).toBeVisible()
    await button('上一步').click()
    await expect(course.getByRole('heading', { name: '看看向导装了哪些模块' })).toBeVisible()
    await expect(input).toHaveValue('留着我的草稿')
    const secondState = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(secondState.entities.filter((entity) => entity.name === 'ChatsuPi 操作向导')).toHaveLength(1)
    expect(secondState.sessions.filter((session) => session.entityId === practiceEntities[0]!.id)).toHaveLength(1)

    // 用户定制过样式后，只有主动另开才安装新面板，两个版本都不挤占个人工作空间。
    await navBrand.click()
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      config.statusPanels![0].styles[0].css = 'h3 { font-size: 22px; }'
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    await page.getByRole('button', { name: '另开新版练习' }).click()
    const updated = page.frameLocator('iframe[title="课程导航 · 新版"]')
    await updated.getByRole('button', { name: '我找到了' }).click()
    await navBrand.click()
    await continueBtn.click()
    await expect(updated.getByRole('heading', { name: '选好聊天用的模型' })).toBeVisible()
    await page.getByRole('navigation').getByRole('button', { name: '操作练习', exact: true }).click()
    await expect(course.getByRole('heading', { name: '看看向导装了哪些模块' })).toBeVisible()
    await expect(course.getByRole('button', { name: '编辑当前状态' })).toBeVisible()
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('操作向导：预填不发送，收到回复才能继续，重新生成沿用当前练习，长回复后切换课程只滚动消息列表', async () => {
  const requests: { messages: { role: string; content: string }[] }[] = []
  let reply = '收到你的消息了。'
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const data of req) chunks.push(data)
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    if (requests.length === 1) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: '模型暂不可用' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const chunk = { id: 'practice', object: 'chat.completion.chunk', model: 'practice', choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
  })
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-practice-model-'))
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('模拟模型未启动')
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'practice', baseUrl: `http://127.0.0.1:${address.port}/v1`, authMode: 'none' }, maxTokens: 1024, temperature: null })
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      config.chatPreferences.autoSessionTitle = false
      config.appearance = { theme: 'dark', background: null }
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    await page.getByRole('button', { name: /开始练习/ }).click()
    const course = page.frameLocator('iframe[title="课程导航"]').last()
    const button = (name: string) => course.getByRole('button', { name, exact: true })
    await button('我找到了').click()
    await button('完成这一步').click()
    await button('填入示例').click()
    const input = page.getByLabel('输入消息', { exact: true })
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('你好，我第一次用 ChatsuPi。')
    await expect(button('完成这一步')).toBeDisabled()
    expect(requests).toHaveLength(0)
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(course.getByText(/这次没有成功/)).toBeVisible()
    await expect(button('完成这一步')).toBeDisabled()
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect(button('下一步：切换版本')).toBeInViewport()
    await button('下一步：切换版本').click()
    expect(requests).toHaveLength(2)
    expect(requests[0].messages[0].content).toContain('发送第一条消息')
    expect(requests[0].messages.at(-1)).toMatchObject({ role: 'user', content: '你好，我第一次用 ChatsuPi。' })
    await expect(button('完成这一步')).toBeDisabled()
    await page.getByRole('button', { name: '重新生成', exact: true }).click()
    await expect(page.getByTestId('reply-versions')).toContainText('2 / 2')
    await expect(button('完成这一步')).toBeEnabled()
    expect(requests).toHaveLength(3)
    expect(requests[2].messages[0].content).toContain('给同一个问题换个回答')
    await page.getByRole('button', { name: '上一个回复版本' }).click()
    await expect(page.getByTestId('reply-versions')).toContainText('1 / 2')
    await button('完成这一步').click()
    await expect(course.getByRole('heading', { name: '不发消息也能生成' })).toBeVisible()
    await expect(course.getByText('入门 4 / 13')).toBeVisible()
    await expect(button('完成这一步')).toBeDisabled()
    await page.getByRole('button', { name: '生成回复', exact: true }).click()
    await button('完成这一步').click()
    await expect(course.getByRole('heading', { name: '续写或停止回复' })).toBeVisible()
    reply = '\n\n这是续写的下一段。'.repeat(20)
    await page.getByRole('button', { name: '续写', exact: true }).click()
    await button('完成这一步').click()
    await expect(course.getByRole('heading', { name: '建一个写作助手' })).toBeVisible()
    await captureWindow(app, test.info().outputPath('practice-long-reply.png'))
    expect(await page.locator('.message-list').evaluate(list => list.scrollTop)).toBeGreaterThan(0)
    expect(await page.locator('.workspace').evaluate(el => [el.scrollTop, el.scrollHeight - el.clientHeight])).toEqual([0, 0])
    await expect(page.locator('.chat-header')).toBeInViewport({ ratio: 1 })
    await expect(button('课程目录')).toBeInViewport({ ratio: 1 })
    await button('课程目录').press('Enter')
    await course.getByRole('button', { name: /管理对话/ }).click()
    await course.getByRole('button', { name: /从这里分叉/ }).click()
    await expect(course.getByRole('heading', { name: '从这里分叉' })).toBeVisible()
    const last = page.getByTestId('chat-message').last()
    await last.getByRole('button', { name: '消息操作', exact: true }).click()
    await last.getByRole('button', { name: '从这里分叉' }).click()
    await expect(page.getByRole('heading', { name: /· 分叉/ })).toBeVisible()
    await button('完成这一步').click()
    await expect(course.getByRole('heading', { name: '入门回顾' })).toBeVisible()
    await expect(course.getByText('入门 7 / 13')).toBeVisible()
    await button('接着练').click()
    await expect(course.getByRole('heading', { name: '建一个写作助手' })).toBeVisible()
    await page.getByRole('navigation').getByRole('button', { name: '对话 1', exact: true }).click()
    await expect(course.getByRole('heading', { name: '从这里分叉' })).toBeVisible()
    await expect(course.getByText('入门 6 / 13')).toBeVisible()
  } finally {
    await app?.close()
    server.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入可跳过，手动添加的 Anthropic 不抢占入口或已存在的练习会话', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-skip-setup-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      config.chatPreferences.downloadTokenizers = false
      config.appearance = { theme: 'dark', background: null }
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
    await page.setViewportSize({ width: 480, height: 640 })
    const guide = page.getByRole('region', { name: '快速上手' })
    await expect(guide.getByRole('button', { name: '自定义兼容接口' })).toBeVisible()
    expect(await page.locator('.home-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await guide.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('first-connect-narrow-dark.png'))
    await openOptionalPractice(page)
    const settings = page.getByRole('dialog', { name: '全局设置' })
    const button = (name: string) => settings.getByRole('button', { name, exact: true })
    await expect(page.getByRole('button', { name: '未选择模型', exact: true })).toBeVisible()
    const before = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(before.global.connections).toEqual([])
    expect(before.sessions[0].modelProfileId).toBe('')
    await page.getByRole('button', { name: '配置模型', exact: true }).click()
    await expect(guide.getByRole('list', { name: '接入进度' })).toBeVisible()
    expect(await page.locator('.home-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await guide.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('practice-setup-narrow.png'))
    await guide.getByRole('button', { name: '返回练习', exact: true }).click()
    await expect(page.getByRole('button', { name: '配置模型', exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await button('API 服务商').press('Enter')
    await button('Anthropic').press('Enter')
    await button('手动添加模型').click()
    await settings.getByLabel('供应商模型 ID', { exact: true }).fill('claude-fable-5')
    const asDefault = settings.getByRole('checkbox', { name: '设为新会话默认模型' })
    await asDefault.uncheck()
    await button('保存全局设置').click()
    await expect(settings).toHaveCount(0)
    await expect(page.getByRole('button', { name: '选择模型', exact: true })).toBeVisible()
    await app.close()
    const restarted = await launchApp(profile)
    app = restarted.app
    const state = await restarted.page.evaluate(() => window.chatsupiChat.load(null))
    expect(state.global.connections.map(c => c.kind)).toEqual(['anthropic'])
    expect(state.global.models.map(m => m.modelId)).toEqual(['claude-fable-5'])
    expect(state.global.defaultModelProfileId).toBe('')
    expect(state.sessions).toContainEqual(expect.objectContaining({ id: before.sessions[0].id, modelProfileId: '' }))
    await restarted.page.getByRole('button', { name: '去配置' }).click()
    const reopened = restarted.page.getByRole('dialog', { name: '全局设置' })
    await expect(reopened.getByRole('button', { name: '本地模型' })).toBeVisible()
    await expect(reopened.getByRole('heading', { name: 'Anthropic' })).toHaveCount(0)
    await expect(reopened.getByLabel('API Key', { exact: true })).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入优先用内置目录，只保存所选模型，不要求设为默认或创建会话', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-catalog-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const guide = page.getByRole('region', { name: '快速上手' })
    const button = (name: string) => guide.getByRole('button', { name, exact: true })
    await button('API 服务商').press('Enter')
    await button('Vertex AI').press('Enter')
    const auth = guide.getByLabel('Vertex AI 鉴权方式')
    await expect(auth).toBeFocused()
    await auth.selectOption('adc')
    await guide.getByLabel('Google Cloud 项目 ID').fill('offline-test')
    await button('保存并获取模型').press('Enter')
    await expect(guide.getByRole('status')).toContainText('内置目录')
    const filter = guide.getByRole('searchbox', { name: '筛选可用模型' })
    await expect(filter).toBeFocused()
    await expect(guide.getByRole('radio', { checked: true })).toHaveCount(0)
    expect((await page.evaluate(() => window.chatsupiChat.load(null))).global.models).toEqual([])
    await filter.fill('gemini')
    const model = guide.getByRole('radio', { name: /gemini/i }).first()
    await model.press('Space')
    await expect(model).toBeChecked()
    await guide.getByRole('checkbox', { name: '设为新会话默认模型' }).uncheck()
    await button('只保存配置').press('Enter')
    await expect(page.getByText('请选择默认模型', { exact: true })).toBeVisible()
    const { global, sessions } = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(global.models.map(item => item.modelId)).toEqual([expect.stringMatching(/gemini/i)])
    expect(global.defaultModelProfileId).toBe('')
    expect(sessions).toEqual([])
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

async function chooseCatalogModel(page: Page) {
  const setup = page.getByRole('region', { name: '快速上手' })
  const button = (name: string) => setup.getByRole('button', { name, exact: true })
  await button('API 服务商').press('Enter')
  await button('Vertex AI').press('Enter')
  await setup.getByLabel('Vertex AI 鉴权方式').selectOption('adc')
  await setup.getByLabel('Google Cloud 项目 ID').fill('offline-test')
  await button('保存并获取模型').press('Enter')
  await setup.getByRole('radio', { name: /gemini/i }).first().press('Space')
  return { setup, button }
}

test('先练习再接入复用三步向导，明确选择后才给原练习设置模型，保留进度和草稿', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-practice-setup-'))
  const { app, page } = await launchApp(profile)
  try {
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      config.chatPreferences.downloadTokenizers = false
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const load = () => page.evaluate(() => window.chatsupiChat.load(null))
    await openOptionalPractice(page)
    const course = page.frameLocator('iframe[title="课程导航"]')
    await course.getByRole('button', { name: '我找到了' }).press('Enter')
    const configure = course.getByRole('button', { name: '配置模型' })
    await expect(configure).toBeVisible()
    const input = page.getByLabel('输入消息', { exact: true })
    await input.fill('回来再发送')
    const [practice] = (await load()).sessions
    await button('ChatsuPi').click()
    await button('去配置').click()
    await expect(page.getByRole('list', { name: '接入进度' })).toBeVisible()
    await button('返回练习').press('Enter')
    await expect(input).toHaveValue('回来再发送')
    await configure.click()
    const { setup, button: action } = await chooseCatalogModel(page)
    await setup.getByRole('checkbox', { name: '设为新会话默认模型' }).uncheck()
    await action('保存并继续').press('Enter')
    await expect(action('使用此模型继续练习')).toBeVisible()
    await setup.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('practice-continue.png'))
    const snapshot = await load()
    expect(snapshot.global.defaultModelProfileId).toBe('')
    expect(snapshot.sessions).toEqual([expect.objectContaining({ id: practice.id, modelProfileId: '' })])
    await action('使用此模型继续练习').press('Enter')
    await expect(course.getByRole('heading', { name: '选好聊天用的模型' })).toBeVisible()
    await expect(course.getByRole('button', { name: '完成这一步' })).toBeEnabled()
    await expect(input).toHaveValue('回来再发送')
    await expect(page.getByTestId('chat-message')).toHaveCount(1)
    expect((await load()).sessions).toEqual([expect.objectContaining({ id: practice.id, modelProfileId: snapshot.global.models[0].id })])
  } finally {
    await app.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('密钥环不可用时阻止保存和登录，复检及快捷键不留下空连接，免密仍可用', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-keyring-'))
  const { app, page } = await launchApp(profile)
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const load = () => page.evaluate(() => window.chatsupiChat.load(null))
    const before = (await load()).global
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await button('API 服务商').click()
    await button('Anthropic').click()
    const key = page.getByLabel('API Key', { exact: true })
    await key.fill('synthetic-keyring-check')
    const save = button('保存并获取模型')
    // 系统支持加密时，模拟填写期间密钥环失效，验证提交前的复检。
    const available = await page.evaluate(() => window.chatsupiChat.credentialStorage()) === null
    const ring = await app.evaluateHandle(({ safeStorage }) => {
      const original = safeStorage.isEncryptionAvailable
      return { lock: () => { safeStorage.isEncryptionAvailable = () => false }, restore: () => { safeStorage.isEncryptionAvailable = original } }
    })
    if (available) {
      await expect(save).toBeEnabled()
      await ring.evaluate(mock => mock.lock())
      await save.press('Enter')
    }
    await expect(button('重新检测')).toBeVisible()
    await expect(save).toBeDisabled()
    await button('重新检测').press('Enter')
    await expect(button('重新检测')).toBeVisible()
    await expect(save).toBeDisabled()
    await expect(key).toHaveValue('synthetic-keyring-check')
    await captureWindow(app, test.info().outputPath('storage-blocked.png'))
    await button('上一步').click()
    await button('ChatGPT 订阅').click()
    await expect(button('重新检测')).toBeVisible()
    await expect(button('保存并登录 ChatGPT')).toBeDisabled()
    await button('上一步').click()
    await button('API 服务商').click()
    await button('Anthropic').click()
    await expect(button('重新检测')).toBeVisible()
    await expect(save).toBeDisabled()
    expect((await load()).global).toEqual(before)
    await button('全局设置').click()
    const settings = page.getByRole('dialog', { name: '全局设置' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
    await page.setViewportSize({ width: 480, height: 640 })
    await settings.getByRole('button', { name: '本地模型' }).click()
    const field = settings.getByLabel('API Key', { exact: true })
    await field.fill('synthetic-blocked-key')
    await expect(settings.getByRole('button', { name: '重新检测' })).toBeVisible()
    await expect(settings.getByRole('button', { name: '保存并获取模型' })).toBeDisabled()
    await field.press('ControlOrMeta+s')
    await captureWindow(app, test.info().outputPath('storage-settings-narrow.png'))
    expect((await load()).global).toEqual(before)
    const endpoint = settings.getByLabel('接口地址', { exact: true })
    await endpoint.fill('http://127.0.0.1:9000/v1')
    await expect(field).toHaveValue('')
    await expect(button('保存并继续')).toBeDisabled()
    const keyless = settings.getByLabel('此接口不需要 API Key')
    await keyless.check()
    await settings.getByRole('button', { name: 'Ollama', exact: true }).click()
    await expect(keyless).toBeChecked()
    await endpoint.fill('http://127.0.0.1:9001/v1')
    await expect(keyless).toBeChecked()
    await expect(settings.getByRole('button', { name: '保存并获取模型' })).toBeEnabled()
    await keyless.press('ControlOrMeta+s')
    await expect(settings.getByText('全局设置已保存')).toBeVisible()
    expect((await load()).global.connections).toEqual([expect.objectContaining({ baseUrl: 'http://127.0.0.1:9001/v1', authMode: 'none' })])
    if (available) {
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
      await ring.evaluate(mock => mock.restore())
      await button('重新检测').press('Enter')
      await expect(save).toBeEnabled()
      await expect(key).toHaveValue('synthetic-keyring-check')
    }
  } finally {
    await app.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入没有基础助手预设时仍可选练习，也可直接回到主页', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-no-assistant-'))
  const { app, page } = await launchApp(profile)
  try {
    await page.evaluate(async () => {
      const { presets } = await window.chatsupiChat.load(null)
      const { id, revision } = presets.find(item => item.id === 'assistant')!
      await window.chatsupiChat.command({ type: 'preset.delete', id, revision })
    })
    await page.reload()
    const { button } = await chooseCatalogModel(page)
    await button('保存并继续').press('Enter')
    await expect(button('创建实体')).toBeVisible()
    await expect(button('开始聊天')).toHaveCount(0)
    await expect(button('操作练习（可选）')).toBeVisible()
    await button('创建实体').click()
    await expect(page.getByRole('dialog', { name: '新建实体' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button('回到主页').press('Enter')
    await expect(page.getByRole('heading', { name: '你的对话，由你组合' })).toBeVisible()
    const { global, sessions } = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(global.defaultModelProfileId).toBe(global.models[0].id)
    expect(sessions).toEqual([])
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入后从起点进入操作练习，不设默认也能用刚保存的模型', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-first-practice-'))
  const { app, page } = await launchApp(profile)
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      config.appearance = { theme: 'dark', background: null }
      config.chatPreferences.downloadTokenizers = false
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 500))
    await page.setViewportSize({ width: 480, height: 500 })
    const { setup, button } = await chooseCatalogModel(page)
    await setup.getByRole('checkbox', { name: '设为新会话默认模型' }).uncheck()
    await button('保存并继续').press('Enter')
    await expect(setup.getByRole('heading', { name: '模型配置已保存' })).toBeFocused()
    const scroll = page.locator('.home-scroll')
    expect(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollTop === 0)).toBe(true)
    await page.keyboard.press('Tab')
    await expect(button('开始聊天')).toBeFocused()
    await expect(button('开始聊天')).toBeInViewport()
    await page.mouse.move(0, 0)
    await expect(setup.getByRole('group', { name: '入门帮助' }).getByRole('button', { name: '操作练习（可选）' })).toBeVisible()
    await captureWindow(app, test.info().outputPath('first-steps-narrow.png'))
    const { global, sessions } = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(sessions).toEqual([])
    expect(global.defaultModelProfileId).toBe('')
    await button('浏览官方资源').click()
    await expect(page.getByRole('dialog', { name: '官方资源' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button('自己创建实体').press('Enter')
    const create = page.getByRole('dialog', { name: '新建实体' })
    await expect(create.getByLabel('首个会话使用模型')).toHaveValue(global.models[0].id)
    await create.getByRole('button', { name: '取消' }).click()
    await button('回到主页').focus()
    await expect(button('回到主页')).toBeInViewport()
    expect(await scroll.evaluate(el => el.scrollHeight <= el.clientHeight || el.scrollTop > 0)).toBe(true)
    await button('操作练习（可选）').press('Enter')
    await expect(page.getByRole('heading', { name: '课程导航' })).toBeVisible()
    const after = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(after.global.defaultModelProfileId).toBe('')
    expect(after.sessions).toEqual([expect.objectContaining({ modelProfileId: global.models[0].id })])
    expect(after.entities.some(item => item.name === '基础助手')).toBe(false)
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('跳过引导后从主页设置接入模型，可选择进入 AI 向导', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-settings-start-'))
  const { app, page } = await launchApp(profile)
  try {
    await page.evaluate(async () => {
      const { global: config } = await window.chatsupiChat.load(null)
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')!
      context.fillStyle = '#141828'
      context.fillRect(0, 0, canvas.width, canvas.height)
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), char => char.charCodeAt(0))
      config.appearance = { theme: 'light', background: await window.chatsupiImages.importImage(bytes) }
      config.chatPreferences.downloadTokenizers = false
      await window.chatsupiChat.command({ type: 'global.save', config })
    })
    await page.reload()
    await page.getByRole('button', { name: '跳过引导' }).click()
    await page.getByRole('button', { name: '尚未配置模型 · 去设置 →' }).click()
    const settings = page.getByRole('dialog', { name: '全局设置' })
    const button = (name: string) => settings.getByRole('button', { name, exact: true })
    await button('本地模型').click()
    await settings.getByRole('checkbox', { name: '此接口不需要 API Key' }).check()
    await button('手动添加模型').click()
    await settings.getByLabel('供应商模型 ID', { exact: true }).fill('offline-test')
    await settings.getByRole('checkbox', { name: '设为新会话默认模型' }).uncheck()
    await button('保存并选择起点').click()
    const steps = page.getByRole('region', { name: '快速上手' })
    await expect(steps.getByRole('heading', { name: '模型配置已保存' })).toBeFocused()
    await expect(steps.getByRole('button').first()).toHaveAccessibleName('开始聊天')
    await steps.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('first-steps-wallpaper.png'))
    await steps.getByRole('button', { name: '和 AI 向导聊聊' }).press('Enter')
    await expect(page.getByRole('region', { name: 'AI 向导指引' })).toBeVisible()
    const { global, guideEntityId, sessions } = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(global.defaultModelProfileId).toBe('')
    expect(sessions).toEqual([expect.objectContaining({ sceneId: guideEntityId, modelProfileId: global.models[0].id })])
    await page.getByRole('button', { name: 'ChatsuPi', exact: true }).click()
    await expect(page.getByRole('heading', { name: '你的对话，由你组合' })).toBeVisible()
    await expect(steps).toHaveCount(0)
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入本地模型不预置连接，首选开始聊天且不自动发送，认证错误可定位并重试', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-first-chat-'))
  let app: ElectronApplication | undefined
  let reject = true, attempts = 0, lists = 0
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      if (++lists === 1) { response.writeHead(403).end(); return }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: lists === 2 ? [] : [{ id: 'local-chat' }] }))
      return
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return }
    attempts++
    if (reject) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'synthetic-private-detail' } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: 'local-chat', choices: [{ index: 0, delta: { role: 'assistant', content: '已收到消息' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('未取得测试端口')
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched
    const load = () => page.evaluate(() => window.chatsupiChat.load(null))
    expect((await load()).global).toMatchObject({ connections: [], models: [], defaultModelProfileId: '' })
    const guide = page.getByRole('region', { name: '快速上手' })
    const button = (name: string) => guide.getByRole('button', { name, exact: true })
    await expect(button('本地模型')).toBeVisible()
    await expect(guide.getByLabel('API Key', { exact: true })).toHaveCount(0)
    await expect(guide.getByRole('button', { name: /练习|创建实体/ })).toHaveCount(0)
    await expect(guide.getByText('接入帮助', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog', { name: '全局设置' })).toHaveCount(0)
    await guide.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('first-connect.png'))
    await button('本地模型').press('Enter')
    await button('Ollama').click()
    const endpoint = guide.getByLabel('接口地址', { exact: true })
    await expect(endpoint).toBeFocused()
    await expect(endpoint).toHaveValue('http://127.0.0.1:11434/v1')
    const url = `http://127.0.0.1:${address.port}/v1`
    await endpoint.fill(url)
    await endpoint.press('Escape')
    await button('本地模型').press('Enter')
    await expect(endpoint).toHaveValue(url)
    const keyless = guide.getByRole('checkbox', { name: '此接口不需要 API Key' })
    await expect(keyless).not.toBeChecked()
    await keyless.check()
    expect(lists).toBe(0)
    await button('保存并获取模型').click()
    await expect(guide.getByRole('alert')).toContainText('HTTP 403')
    await expect(guide.getByRole('radio')).toHaveCount(0)
    await button('重新获取').press('Enter')
    await expect(guide.getByText(/接口没有返回模型/)).toBeVisible()
    await button('手动添加模型').click()
    await expect(guide.getByLabel('供应商模型 ID')).toBeFocused()
    await button('返回模型列表').click()
    await button('重新获取').click()
    await expect(guide.getByText(/接口发现 · 1 个模型/)).toBeVisible()
    expect(lists).toBe(3)
    await expect(button('保存并继续')).toBeDisabled()
    await guide.getByRole('radio', { name: /local-chat/ }).check()
    await expect(guide.getByRole('checkbox', { name: '设为新会话默认模型' })).toBeChecked()
    await button('保存并继续').click()
    await expect(button('开始聊天')).toBeVisible()
    await expect(guide.getByRole('button').first()).toHaveAccessibleName('开始聊天')
    await page.mouse.move(0, 0)
    await guide.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('first-steps.png'))
    const saved = await load()
    expect(saved.sessions).toEqual([])
    expect(saved.entities.some(item => item.name === '基础助手')).toBe(false)
    await button('开始聊天').click()
    const input = page.getByLabel('输入消息', { exact: true })
    await expect(input).toBeFocused()
    const { global, sessions } = await load()
    expect(global.connections.map(c => c.kind)).toEqual(['openai-compatible'])
    expect(global.models.map(m => m.id)).toEqual([global.defaultModelProfileId])
    expect(sessions[0].modelProfileId).toBe(global.defaultModelProfileId)
    expect(attempts).toBe(0)
    await input.fill('你好')
    await input.press('Enter')
    await expect(page.getByTestId('execution-message')).toContainText('HTTP 401')
    await expect(page.getByTestId('execution-message')).not.toContainText('synthetic-private-detail')
    expect(attempts).toBe(1)
    await page.getByRole('button', { name: '检查当前模型连接' }).click()
    const settings = page.getByRole('dialog', { name: '全局设置' })
    await expect(settings.getByRole('heading', { name: '本地模型' })).toBeVisible()
    await page.keyboard.press('Escape')
    reject = false
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect(page.getByTestId('chat-message').last()).toContainText('已收到消息')
    await page.getByRole('button', { name: 'ChatsuPi', exact: true }).click()
    await expect(page.getByRole('heading', { name: '我的工作空间' })).toBeVisible()
    await expect(page.getByText(/尚未配置模型/)).toHaveCount(0)
    await page.getByRole('button', { name: '为「基础助手」新建会话' }).click()
    await expect(page.getByRole('button', { name: '切换模型：local-chat', exact: true })).toBeVisible()
    await app.close()
    const restarted = await launchApp(profile)
    app = restarted.app
    const restored = await restarted.page.evaluate(() => window.chatsupiChat.load(null))
    expect(restored.global.defaultModelProfileId).toBe(global.defaultModelProfileId)
    expect(restored.sessions.map(s => s.modelProfileId)).toEqual([global.defaultModelProfileId, global.defaultModelProfileId])
  } finally {
    await app?.close()
    server.closeAllConnections()
    server.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('首次接入从侧栏向导返回保留草稿，纠正错误地址后只保留新连接', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-correct-'))
  const paths: string[] = []
  const server = createServer((request, response) => {
    paths.push(request.url!)
    if (request.url !== '/v1/models') { response.writeHead(404).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'local-chat' }] }))
  })
  const { app, page } = await launchApp(profile)
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('未取得测试端口')
    const base = `http://127.0.0.1:${address.port}/v1`
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const load = () => page.evaluate(() => window.chatsupiChat.load(null))
    await button('自定义兼容接口').click()
    const field = page.getByLabel('接口地址', { exact: true })
    const auth = page.getByLabel('此接口不需要 API Key')
    await auth.check()
    await field.fill(base)
    await expect(auth).toBeChecked()
    await field.pressSequentially('/chat/completions')
    await expect(auth).toBeChecked()
    await button('AI 向导').click()
    await expect(button('接入聊天模型')).toBeVisible()
    await button('ChatsuPi').click()
    await expect(field).toHaveValue(`${base}/chat/completions`)
    await expect(auth).toBeChecked()
    expect(paths).toEqual([])
    await button('保存并获取模型').click()
    await expect(page.getByRole('alert')).toContainText('HTTP 404')
    const [old] = (await load()).global.connections
    await button('上一步').click()
    await button('更换地址').click()
    await expect(button('使用新地址')).toBeDisabled()
    await page.getByLabel('新接口地址').press('Escape')
    await expect(button('更换地址')).toBeFocused()
    await button('更换地址').press('Enter')
    await page.getByLabel('新接口地址').fill('127.0.0.1:8080/v1')
    await expect(button('使用新地址')).toBeDisabled()
    await page.getByLabel('新接口地址').fill(base)
    await button('使用新地址').press('Enter')
    await expect(auth).not.toBeChecked()
    await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('')
    await expect(button('保存并获取模型')).toBeDisabled()
    expect((await load()).global.connections).toEqual([old])
    await auth.check(); await button('保存并获取模型').click()
    await page.getByRole('radio', { name: /local-chat/ }).check()
    expect(paths).toEqual(['/v1/chat/completions/models', '/v1/models'])
    await button('只保存配置').click()
    await expect(button('已就绪')).toBeVisible()
    const { global } = await load()
    expect(global.connections).toEqual([expect.objectContaining({ baseUrl: base, authMode: 'none' })])
    expect(global.connections[0].id).not.toBe(old.id)
    expect(global.models[0].connectionId).toBe(global.connections[0].id)
  } finally {
    await app.close(); server.closeAllConnections(); server.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('无会话时可更换唯一连接的地址，删除默认模型或整条连接后恢复空配置', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-remove-last-'))
  const { app, page } = await launchApp(profile)
  try {
    const load = () => page.evaluate(() => window.chatsupiChat.load(null))
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'draft', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }, maxTokens: 512, temperature: null })
    const { global: before } = await load()
    const [model] = before.models
    const [connection] = before.connections
    const open = async () => {
      await button('已就绪').click()
      const settings = page.getByRole('dialog', { name: '全局设置' })
      await settings.getByRole('button').filter({ hasText: connection.name }).first().click()
      await button('连接与凭据').click()
    }
    await page.reload(); await open()
    await expect(button('删除连接')).toBeEnabled()
    await button('更换地址').click()
    const url = 'http://127.0.0.1:1234/v1'
    await page.getByLabel('新接口地址').fill(url)
    const dialog = page.getByRole('dialog', { name: '更换接口地址' })
    await dialog.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await captureWindow(app, test.info().outputPath('change-connection-address.png'))
    await button('使用新地址').click()
    await expect(page.getByText(`新地址待保存 · ${url}`, { exact: true })).toBeVisible()
    await page.getByLabel('此接口不需要 API Key').check()
    await button('保存全局设置').click()
    await expect(button('已就绪')).toBeVisible()
    const { global } = await load()
    expect(global.connections).toHaveLength(1)
    expect(global.connections[0].baseUrl).toBe(url)
    expect(global.connections[0].id).not.toBe(connection.id)
    expect(global.models).toEqual([{ ...model, connectionId: global.connections[0].id }])
    expect(global.defaultModelProfileId).toBe(model.id)
    await open()
    await page.getByRole('region', { name: `模型配置 ${model.name}`, exact: true }).getByRole('button', { expanded: false }).click()
    await button('删除模型配置').click()
    await button('保存全局设置').click()
    await expect(page.getByRole('list', { name: '接入进度' })).toBeVisible()
    expect((await load()).global).toMatchObject({ models: [], defaultModelProfileId: '', connections: global.connections })
    await page.evaluate(async config => { await window.chatsupiChat.command({ type: 'global.save', config }) }, { ...global, revision: (await load()).global.revision })
    await page.reload(); await open()
    await button('删除连接').click()
    await expect(page.getByRole('alertdialog')).toContainText('清空新会话默认模型')
    await page.getByRole('alertdialog').getByRole('button', { name: '删除连接' }).click()
    await button('保存全局设置').click()
    await expect(page.getByRole('list', { name: '接入进度' })).toBeVisible()
    await page.reload(); await expect(button('本地模型')).toBeVisible()
    expect((await load()).global).toMatchObject({ models: [], connections: [], defaultModelProfileId: '' })
  } finally {
    await app.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
