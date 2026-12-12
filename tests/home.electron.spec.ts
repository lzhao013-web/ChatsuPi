import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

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

    await expect(page.getByRole('heading', { name: '你的对话，由你组合', exact: true })).toBeVisible()
    const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
    const brandButton = navigation.getByRole('button', { name: 'ChatsuPi', exact: true })
    await expect(brandButton).toHaveAttribute('aria-current', 'page')

    const onboarding = page.getByRole('region', { name: '快速上手', exact: true })
    await expect(onboarding).toBeVisible()

    // 01 连接模型：点击直达全局模型配置页
    await onboarding.getByRole('button', { name: '去配置', exact: true }).click()
    const settingsDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
    await expect(settingsDialog).toBeVisible()
    await expect(settingsDialog.getByRole('button', { name: '模型配置', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Escape')
    await expect(settingsDialog).toHaveCount(0)

    // 02 用户人设：初始默认人设显示称呼，删除后显示“设人设”，重新创建后自动更新称呼
    await onboarding.getByRole('button', { name: '阿遥', exact: true }).click()
    await expect(settingsDialog).toBeVisible()
    await expect(settingsDialog.getByRole('button', { name: '用户人设', exact: true })).toHaveAttribute('aria-current', 'page')
    await settingsDialog.getByRole('button', { name: '删除用户人设', exact: true }).click()
    await page.getByRole('alertdialog', { name: '删除用户人设？', exact: true }).getByRole('button', { name: '删除用户人设', exact: true }).click()
    await settingsDialog.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(settingsDialog).toHaveCount(0)

    await onboarding.getByRole('button', { name: '设人设', exact: true }).click()
    await expect(settingsDialog).toBeVisible()
    await expect(settingsDialog.getByRole('button', { name: '用户人设', exact: true })).toHaveAttribute('aria-current', 'page')
    await settingsDialog.getByRole('button', { name: '添加用户人设', exact: true }).click()
    await settingsDialog.getByLabel('用户称呼', { exact: true }).fill('山野旅人')
    await settingsDialog.getByRole('button', { name: '设为新会话默认', exact: true }).click()
    await settingsDialog.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(settingsDialog).toHaveCount(0)
    await expect(onboarding.getByRole('button', { name: '山野旅人', exact: true })).toBeVisible()

    // 收起快速上手：未配置模型时题头显示温和提醒，重启后保持收起
    await onboarding.getByRole('button', { name: '收起', exact: true }).click()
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
    await expect(page.getByRole('region', { name: '快速上手', exact: true }).getByRole('button', { name: '已就绪', exact: true })).toBeVisible()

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
    const configure = page.getByRole('button', { name: '去配置', exact: true })
    const compact = await configure.evaluate(shape)
    await configure.click()
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
    const field = await settings.getByRole('combobox', { name: '新会话默认模型', exact: true }).evaluate(shape)
    const action = await settings.getByRole('button', { name: '保存全局设置', exact: true }).evaluate(shape)
    expect(compact.height).toBeLessThan(field.height)
    expect(field.height).toBeLessThan(action.height)
    await page.keyboard.press('Escape')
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

test('主页一键开启 ChatsuPi 操作向导练习课并绑定课程导航面板，重复开启复用原会话', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-home-practice-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(profile)
    app = launched.app
    const { page } = launched

    await page.getByRole('region', { name: '快速上手', exact: true }).getByRole('button', { name: '开始练习 →', exact: true }).click()

    await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-message').first()).toContainText('先在下方输入')
    const panelRegion = page.getByRole('region', { name: '初始状态面板', exact: true })
    await expect(panelRegion.getByRole('heading', { name: '课程导航', exact: true })).toBeVisible()
    await expect(panelRegion.frameLocator('iframe[title="课程导航"]').getByText('发送第一条消息').first()).toBeVisible()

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
    const secondState = await page.evaluate(() => window.chatsupiChat.load(null))
    expect(secondState.entities.filter((entity) => entity.name === 'ChatsuPi 操作向导')).toHaveLength(1)
    expect(secondState.sessions.filter((session) => session.entityId === practiceEntities[0]!.id)).toHaveLength(1)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
