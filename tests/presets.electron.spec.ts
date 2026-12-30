import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import type { ChatCommand, FullChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalPreset, PresetLibrary } from '@chatsupi/core/preset-contracts'
import { createDefaultPersona, configureModel, configureRpOpening } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import type { EntityFile, SceneFile } from '@chatsupi/core/exchange'
import { openEntityMenu, openEntityModules, openEntitySettings, pickEntityFile } from './fixtures/entity-actions'

let profile: string, app: ElectronApplication, page: Page
const load = (id: string | null = null): Promise<FullChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const catalogPath = () => join(profile, 'config', 'global', 'presets.json')
const readCatalog = async (): Promise<PresetLibrary> => JSON.parse(await readFile(catalogPath(), 'utf8'))
async function launch(root = profile) {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: root, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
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

test('初始会话：窄窗口从设置新建，顶栏转回普通会话', async () => {
  const state = await start()
  await page.reload()
  await openEntitySettings(page, state.currentEntity!.name)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 620))
  await page.setViewportSize({ width: 480, height: 620 })
  await page.getByRole('button', { name: '设置分类' }).click()
  const tab = page.getByRole('tab', { name: '初始会话' })
  await tab.focus()
  await page.keyboard.press('Enter')
  const add = page.getByRole('button', { name: '新建初始会话', exact: true })
  await expect(add).toBeInViewport()
  await add.click()
  await page.getByLabel('初始会话名称').fill('重逢')
  await page.getByRole('button', { name: '创建并打开' }).click()
  await page.getByRole('button', { name: '更多会话操作' }).click()
  await page.getByRole('button', { name: '管理初始会话' }).click()
  const [saved] = (await load()).initialSessions
  expect(saved.title).toBe('重逢')
  await page.getByRole('button', { name: '起点操作：重逢' }).click()
  const convert = page.getByRole('menuitem', { name: '转为普通会话', exact: true })
  await expect(page.getByRole('menu', { name: '「重逢」的起点操作' })).toHaveCSS('opacity', '1')
  await expect(convert).toBeInViewport({ ratio: 1 })
  await captureWindow(app, test.info().outputPath('starter-menu-480.png'))
  await convert.click()
  await page.getByRole('alertdialog').getByRole('button', { name: '转为普通会话' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const result = await load()
  expect(result.initialSessions).toHaveLength(0)
  expect(result.sessions.map(s => s.id)).toEqual([state.session!.id, saved.sourceId])
})

test('初始会话：场景中用键盘复制起点、调序和删除，主页按同一顺序选择', async () => {
  const state = await start()
  const guest = await command({ type: 'entity.create', name: '访客', presetId: null })
  if (guest.kind !== 'entity') throw new Error('未创建成员')
  const created = await command({ type: 'scene.create', name: '山房', background: '', memberIds: [state.currentEntity!.id, guest.id] })
  if (created.kind !== 'session' || !created.sceneId) throw new Error('未创建场景')
  await command({ type: 'session.initial', sessionId: created.id, version: (await load(created.id)).session!.version })
  await command({ type: 'scene.session', sceneId: created.sceneId, memberIds: [guest.id], title: '独自守夜', asInitial: true })
  await page.reload()
  await page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name: '山房', exact: true }).click()
  await page.getByRole('region', { name: '场景主页' }).getByRole('button', { name: '场景设置' }).click()
  await page.getByRole('tab', { name: '初始会话' }).click()
  const list = page.getByRole('region', { name: '已保存的起点' })
  const action = list.getByRole('button', { name: '起点操作：独自守夜', exact: true })
  await action.press('Enter')
  await expect(page.getByRole('menuitem', { name: '从这里新建会话' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '复制' })).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByLabel('初始会话名称').fill('日出时分')
  await page.getByRole('dialog', { name: '复制初始会话' }).getByRole('button', { name: '保存', exact: true }).click()
  await list.getByRole('button', { name: '上移日出时分' }).click()
  const actions = list.getByRole('button', { name: /^起点操作：/ })
  await expect(actions.nth(1)).toHaveAccessibleName('起点操作：日出时分')
  await captureWindow(app, test.info().outputPath('scene-starters.png'))
  await actions.nth(1).click()
  await expect(page.getByRole('menu', { name: '「日出时分」的起点操作' })).toHaveCSS('opacity', '1')
  await captureWindow(app, test.info().outputPath('scene-starter-actions.png'))
  await page.getByRole('menuitem', { name: '删除起点' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '删除起点' }).click()
  await expect(actions).toHaveCount(2)
  await page.keyboard.press('Escape')
  await page.getByRole('region', { name: '场景主页' }).getByRole('button', { name: '开始新会话' }).click()
  const choices = page.getByRole('region', { name: '从初始会话开始' })
  await expect(choices.getByRole('button')).toHaveCount(2)
  await expect(choices.getByRole('button').nth(1)).toContainText('关联会话：独自守夜')
  await page.keyboard.press('Escape')
})

// 仅在检查模型引用或预览正式输入时配置模型，不发起请求。
const configureDraftModel = () => configureModel(page, {
  provider: { kind: 'openai-compatible', modelId: 'draft', baseUrl: 'http://127.0.0.1:8080/v1', authMode: 'none' }, maxTokens: 512, temperature: null,
})

test('初始会话：单聊和场景分享全部起点，继续聊天不改变导出内容', async () => {
  await configureDraftModel()
  await createDefaultPersona(page)
  await configureRpOpening(page)
  const state = await start('rp'), entity = state.currentEntity!, session = state.session!
  const path = join(profile, '初始会话.json')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    dialog.showMessageBox = async (_window, options?: Electron.MessageBoxOptions) => ({ response: options!.buttons!.indexOf('确认导出'), checkboxChecked: false })
  }, path)
  await command({ type: 'message.insert', sessionId: session.id, version: session.version, text: '开场第一句', role: 'user' })
  await page.reload()
  await openEntitySettings(page, entity.name)
  await page.getByRole('tab', { name: '初始会话' }).click()
  await page.getByLabel('选择来源会话').selectOption(session.id)
  await page.getByRole('button', { name: '转为初始会话', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '转为初始会话' }).click()
  await expect(page.getByRole('button', { name: '更新初始会话' })).toBeVisible()
  await expect(page.getByRole('button', { name: `起点操作：${session.title}` })).toBeVisible()
  await captureWindow(app, test.info().outputPath('entity-starters.png'))
  await page.keyboard.press('Escape')
  const snapshot = (await load()).initialSessions[0]
  const target = { type: 'initial.manage' as const, ownerId: entity.id, id: snapshot.id, revision: snapshot.revision }
  await command({ ...target, action: { kind: 'copy', title: '备选开场' } })
  await command({ type: 'message.insert', sessionId: session.id, version: (await load(session.id)).session!.version, text: '后续私聊', role: 'user' })
  await page.evaluate(entityId => window.chatsupiChat.exportNative({ format: 'chatsupi.entity', entityId }), entity.id)
  const json = await readFile(path, 'utf8'), file: EntityFile = JSON.parse(json)
  for (const secret of ['后续私聊', session.id, session.settings.modelProfileId, session.settings.userPersonaId!, entity.instances[0].instanceId]) expect(json).not.toContain(secret)
  const result = await command({ type: 'entity.import', name: '起点副本', modelProfileId: session.settings.modelProfileId, userPersonaId: state.global.defaultUserPersonaId, file })
  if (result.kind !== 'session') throw new Error('未导入单聊')
  const copy = await load(result.id), copied = copy.session!
  expect(copy.sessions.filter(s => s.entityId === copied.entityId).map(s => s.title)).toEqual([session.title, '备选开场'])
  expect(copy.initialSessions.filter(s => s.ownerId === copied.entityId)).toHaveLength(2)
  expect(copied.messages.map(m => m.text)).toEqual([...session.messages.map(m => m.text), '开场第一句'])
  expect(copied.context.includedInstances).toEqual(copy.currentEntity!.instances.map(i => i.instanceId))
  expect(copy.preview?.ok).toBe(true)
  const created = await command({ type: 'scene.create', name: '山房', background: '', memberIds: [entity.id, copied.entityId] })
  if (created.kind !== 'session' || !created.sceneId) throw new Error('未创建场景')
  const second = await command({ type: 'scene.session', sceneId: created.sceneId, memberIds: [copied.entityId], title: '独自守夜', situation: '月下' })
  if (second.kind !== 'session') throw new Error('未创建会话')
  await command({ type: 'message.insert', sessionId: created.id, version: (await load(created.id)).session!.version, text: '两位好', role: 'assistant', speakerId: entity.id })
  await command({ type: 'session.speaker', sessionId: created.id, version: (await load(created.id)).session!.version, speakerId: copied.entityId })
  for (const { id } of [created, second]) await command({ type: 'session.initial', sessionId: id, version: (await load(id)).session!.version })
  await page.evaluate(sceneId => window.chatsupiChat.exportNative({ format: 'chatsupi.scene', sceneId }), created.sceneId)
  const roomJson = await readFile(path, 'utf8')
  expect(roomJson).not.toContain('开场第一句')
  const imported = await command({ type: 'scene.import', file: JSON.parse(roomJson) })
  if (imported.kind !== 'session') throw new Error('未导入场景')
  const room = await load(imported.id), [a, b] = room.session!.scene!.memberIds
  expect(room.session!.messages[0].speaker?.id).toBe(a)
  expect(room.session!.scene!.nextSpeakerId).toBe(b)
  const rows = room.sessions.filter(s => s.sceneId === imported.sceneId)
  expect(rows).toHaveLength(2)
  expect((await load(rows[1].id)).session!.scene).toMatchObject({ memberIds: [b], situation: '月下' })
  expect(room.initialSessions.filter(i => i.ownerId === imported.sceneId).map(i => i.sourceId)).toEqual(rows.map(s => s.id))
  const scene = room.scenes.find(s => s.id === imported.sceneId)!
  await expect(command({ type: 'scene.save', id: scene.id, revision: scene.revision, name: scene.name, background: scene.background, memberIds: [a] })).rejects.toThrow('初始会话')
  expect((await load(imported.id)).scenes.find(s => s.id === imported.sceneId)?.memberIds).toEqual([a, b])
})

test('官方资源：离线浏览、刷新、取消与校验后分别导入实体和场景', async () => {
  const entity = JSON.stringify({ format: 'chatsupi.entity', version: 1, content: { name: '书店店长', modules: [], images: {} } })
  const scene = JSON.stringify({ format: 'chatsupi.scene', version: 1, content: { name: '读书会', background: '', images: {}, options: {},
    members: ['店长', '读者'].map(name => ({ name, id: randomUUID(), instances: [] })) } })
  const cover = 'data:image/webp;base64,' + await readFile('examples/official/covers/assistant.webp', 'base64')
  const items = [entity, scene].map((body, index) => ({
    name: index ? '读书会' : '书店店长', kind: index ? 'scene' : 'entity', id: index ? 'club' : 'owner',
    features: ['读书'], description: '一起读书', version: '2.0.0', cover, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex'),
  }))
  await app.evaluate((_, data) => {
    let attempt = 0
    globalThis.fetch = async (input, init) => {
      const name = String(input).split('/').pop()
      if (name === 'catalog.json') return Response.json({ version: 1, items: data.items })
      if (name === 'club-2.0.0.chatsupi.scene.json') return new Response(data.scene)
      if (name !== 'owner-2.0.0.chatsupi.entity.json') throw new Error('意外的下载地址')
      attempt++
      if (attempt === 1) return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error())))
      return new Response(attempt === 2 ? '损坏' : data.entity)
    }
  }, { items, scene, entity })
  const main = page.getByRole('dialog', { name: '官方资源' })
  const open = page.getByRole('button', { name: '官方资源', exact: true })
  const action = (name: string) => main.getByRole('article', { name }).getByRole('button', { name: '下载并导入' })
  await open.press('Enter')
  await expect(main).toHaveAttribute('data-theme', 'light')
  await expect(action('福尔摩斯与华生')).toBeVisible()
  await expect.poll(() => main.locator('article img').evaluateAll(imgs => imgs.every(i => (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
  await expect(main).toHaveCSS('opacity', '1')
  await captureWindow(app, test.info().outputPath('official-wide.png'))
  await page.keyboard.press('Escape')
  const background = await page.evaluate(() => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#203844'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  await command({ type: 'global.save', config: { ...(await load()).global, appearance: { background, theme: 'dark' } } })
  await page.reload(); await open.click()
  await expect(main).toHaveAttribute('data-theme', 'dark')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 620))
  await page.setViewportSize({ width: 480, height: 620 })
  await action('福尔摩斯与华生').focus()
  await expect(action('福尔摩斯与华生')).toBeInViewport()
  expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('article')].every(e => e.scrollWidth <= e.clientWidth))).toBe(true)
  await expect(main).toHaveCSS('opacity', '1')
  await captureWindow(app, test.info().outputPath('official-narrow.png'))
  await main.getByRole('button', { name: '刷新目录' }).press('Enter')
  await expect(main).toContainText('v2.0.0')
  await action('书店店长').click()
  await main.getByRole('button', { name: '取消下载' }).click()
  await expect(main.getByRole('status')).toContainText('已取消')
  await action('书店店长').click()
  await expect(main.getByRole('alert')).toContainText('校验失败')
  expect((await load()).entities.some(e => e.name === '书店店长')).toBe(false)
  await captureWindow(app, test.info().outputPath('official-failed.png'))
  await action('书店店长').click()
  await expect(page.getByLabel('实体名称')).toHaveValue('书店店长')
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load()).entities.some(e => e.name === '书店店长')).toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 800))
  await page.setViewportSize({ width: 1240, height: 800 })
  await open.click()
  await action('读书会').click()
  await expect(page.getByRole('alertdialog')).toContainText('读书会')
  await page.keyboard.press('Escape')
  await expect(main).toBeVisible()
  expect((await load()).scenes).toHaveLength(0)
  await action('读书会').click()
  await page.getByRole('button', { name: '确认导入' }).click()
  await expect(main).toHaveCount(0)
  expect((await load()).scenes.find(s => s.name === '读书会')?.memberIds).toHaveLength(2)
})

test('场景分享往返创建独立成员，素材损坏时回滚', async () => {
  await configureDraftModel()
  const state = await start('rp'), entity = state.currentEntity!
  const other = await command({ type: 'entity.create', name: '访客', presetId: null })
  if (other.kind !== 'entity') throw new Error('未创建成员')
  const asset = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  const modelProfileId = state.global.defaultModelProfileId
  const created = await command({ type: 'scene.create', name: '山房', background: '每周选书', memberIds: [entity.id, other.id], options: {
    modelProfileId, history: 'present', appearance: { background: asset, avatar: null, cover: null },
    members: { [other.id]: { name: '馆长', group: '员工', instances: [], modelProfileId, avatar: asset } },
  } })
  if (created.kind !== 'session') throw new Error('未创建场景')
  await command({ type: 'message.insert', sessionId: created.id, version: (await load(created.id)).session!.version, role: 'user', text: '不分享的对话' })
  await page.reload()
  const path = join(profile, '山房.chatsupi.scene.json')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
  await page.locator('.entity-row').filter({ has: page.getByRole('button', { name: '山房', exact: true }) }).hover()
  await page.getByRole('button', { name: '场景操作：山房' }).click()
  await page.getByRole('menuitem', { name: '导出场景' }).click()
  let json = '', file!: SceneFile
  await expect(async () => {
    json = await readFile(path, 'utf8')
    file = JSON.parse(json)
  }).toPass()
  expect(json).not.toContain('不分享的对话')
  expect(json).not.toContain(modelProfileId)
  expect(Object.keys(file.content.images)).toEqual([asset])
  const before = await load()
  file.content.images[asset] = 'broken'
  await expect(command({ type: 'scene.import', file })).rejects.toThrow('PNG')
  const after = await load()
  expect(after.scenes).toEqual(before.scenes)
  expect(after.entities).toEqual(before.entities)
  expect(after.sessions).toEqual(before.sessions)
  await page.getByRole('button', { name: '更多新建与导入方式', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '导入场景', exact: true }).click()
  await (await chooser).setFiles(path)
  await expect(page.getByRole('alertdialog')).toContainText('馆长')
  await page.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByRole('dialog', { name: '新建多人会话' })).toHaveCount(0)
  const result = await load(), copy = result.scenes.find(s => s.id !== created.sceneId)!
  expect(copy).toMatchObject({ name: '山房', background: '每周选书', options: { history: 'present' } })
  const [a, b] = copy.memberIds
  for (const id of [a, b]) expect(result.entityLibrary[id].sceneId).toBe(copy.id)
  expect(result.entities.find(e => e.id === a)!.instances[0].instanceId).not.toBe(entity.instances[0].instanceId)
  const background = copy.options!.appearance!.background
  expect(background).toBeTruthy(); expect(background).not.toBe(asset)
  expect(copy.options!.members![b]).toEqual({ name: '馆长', group: '员工', instances: [], avatar: background })
  const session = result.sessions.find(s => s.sceneId === copy.id)!
  expect((await load(session.id)).session!.messages).toEqual([])
})

function bookModule(...bookIds: string[]) {
  return { instanceId: randomUUID(), moduleId: 'world-books', configVersion: 1, name: '资料', enabled: true, config: { bookIds, scanDepth: 5 } }
}

test('配套资源随实体和场景跨库导入，参考录音需选择，冲突副本不影响本机绑定', async () => {
  await configureDraftModel()
  const sender = await start(), entity = sender.currentEntity!
  const book = { id: randomUUID(), name: '风土志', entries: [] }
  const style = { id: randomUUID(), name: '航海日志', html: '<panel-field ref="day"></panel-field>' }
  const group = { id: randomUUID(), fields: [{ id: 'day', label: '天数', kind: 'number' as const, min: 0, max: 99, initial: 1, model: false }],
    styles: [style, { ...style, id: randomUUID(), name: '未选样式' }] }
  const preset = { id: randomUUID(), name: '插画', service: 'openai' as const, model: 'gpt-image-1' }
  const reference = await page.evaluate(() => {
    const wav = new Uint8Array(46), data = new DataView(wav.buffer)
    wav.set(new TextEncoder().encode('RIFF')); wav.set(new TextEncoder().encode('WAVEfmt '), 8); wav.set(new TextEncoder().encode('data'), 36)
    for (const [offset, value] of [[4, 38], [16, 16], [24, 44100], [28, 88200], [40, 2]]) data.setUint32(offset, value, true)
    for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) data.setUint16(offset, value, true)
    return window.chatsupiSpeech.importReference('示例.wav', wav.buffer)
  })
  const voice = { id: randomUUID(), name: '船长', note: '', transcript: '私有逐字稿', reference }
  const cloud = { id: randomUUID(), name: '船员', note: '', transcript: '', reference: null, remote: { provider: 'openai' as const, voiceId: 'alloy' } }
  const speech = { id: randomUUID(), name: '船长配音', provider: 'local' as const, baseUrl: 'http://127.0.0.1:9000', model: 'drama3' }
  const processingModel = { ...sender.global.models[0], id: randomUUID(), name: '摘要模型' }
  await command({ type: 'global.save', config: { ...sender.global, models: [...sender.global.models, processingModel], worldBooks: [book], statusPanels: [group], voiceLibrary: [voice, cloud],
    speechPresets: [speech, { ...speech, id: randomUUID(), name: '未选语音' }],
    imagePresets: [{ ...preset, draftModelProfileId: sender.global.defaultModelProfileId }, { ...preset, id: randomUUID(), name: '未选预设' }] } })
  const panel = { moduleId: 'status-panel', configVersion: 2, name: '日志', enabled: true, instanceId: randomUUID(), config: { styleId: style.id, initialValues: { day: 7 } } }
  const processor = sender.modules.find(m => m.moduleId === 'processing-flow')!
  const step = { ...processor.fields.find(f => f.kind === 'processor')!.templates.before[0].step, model: processingModel.id, contentInputs: [{ source: { $instance: panel.instanceId }, key: `${group.id}:day` }] }
  const instances = [bookModule(book.id), panel,
    { moduleId: 'illustration', configVersion: 1, name: '插画', enabled: false, instanceId: randomUUID(), config: { presetId: preset.id, model: '', ratio: '', permanent: '', extras: [] } },
    { moduleId: 'character-speech', configVersion: 2, name: '语音', enabled: true, instanceId: randomUUID(), config: { presetId: speech.id, voiceId: voice.id, primaryAliases: '', speakers: [{ id: randomUUID(), name: '船员', aliases: '', voiceId: cloud.id }] } },
    { moduleId: 'visual-link', configVersion: 1, name: '画面', enabled: true, instanceId: randomUUID(), config: { design: { scenes: [], rules: [{ name: '启航', when: [{ ref: { source: { $instance: panel.instanceId }, key: `${group.id}:day` }, op: 'eq', value: 7 }], set: { effect: 'rain' } }] } } },
    { moduleId: processor.moduleId, configVersion: processor.configVersion, name: '摘要', enabled: true, instanceId: randomUUID(), config: { flow: { before: [{ id: randomUUID(), name: '摘要', enabled: true, step }], after: [] } } },
  ]
  await command({ type: 'entity.save', ...entity, instances, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const scene = await command({ type: 'scene.create', name: '出航', background: '', memberIds: [entity.id], options: {
    instances: [{ ...panel, instanceId: randomUUID(), config: { ...panel.config, memberFields: ['day'] } },
      { ...panel, name: '公共日志', instanceId: randomUUID(), config: { ...panel.config, initialValues: { day: 4 } } }],
  } })
  if (scene.kind !== 'session' || !scene.sceneId) throw new Error('未创建场景')
  const path = join(profile, '出航.json')
  const exportFile = async (include: boolean, sceneId?: string, entityId = entity.id) => {
    await app.evaluate(({ dialog }, { path, include }) => {
      dialog.showMessageBox = async (_window, options?: Electron.MessageBoxOptions) => ({ response: options!.buttons!.indexOf(include ? '一并导出' : '不含私有音色'), checkboxChecked: false })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    }, { path, include })
    await page.evaluate(({ entityId, sceneId }) => window.chatsupiChat.exportNative(sceneId ? { format: 'chatsupi.scene', sceneId } : { format: 'chatsupi.entity', entityId }), { entityId, sceneId })
    return readFile(path, 'utf8')
  }
  const redacted = await exportFile(false)
  expect(JSON.parse(redacted).content.worldBooks).toEqual([book])
  expect(redacted).not.toContain(voice.transcript); expect(redacted).not.toContain(reference.id)
  const sceneFile: SceneFile = JSON.parse(await exportFile(true, scene.sceneId))
  const json = await exportFile(true), file: EntityFile = JSON.parse(json)
  expect(json).not.toContain(sender.global.defaultModelProfileId); expect(json).not.toContain('未选')
  expect(file.content.speechPresets).toEqual([speech]); expect(sceneFile.content.speechPresets).toEqual([speech])
  expect(file.content.imagePresets).toEqual([preset]); expect(file.content.voiceLibrary).toEqual([voice, cloud])
  expect(sceneFile.content.statusPanels).toEqual([{ ...group, styles: [style] }])
  const original = (await load()).global
  await command({ type: 'entity.import', file, modelProfileId: original.defaultModelProfileId, userPersonaId: null, name: '本机副本' })
  expect((await load()).global).toEqual(original)
  await app.close(); await launch(join(profile, 'recipient'))
  const local = { ...group, fields: [{ ...group.fields[0], label: '本机进度' }] }
  await command({ type: 'global.save', config: { ...(await load()).global, statusPanels: [local], speechPresets: [{ ...speech, name: '本机配音' }], voiceLibrary: [{ ...cloud, name: '本机音色' }] } })
  const before = (await load()).global
  const input = { type: 'entity.import' as const, file, modelProfileId: before.defaultModelProfileId, userPersonaId: null, name: '航海' }
  const broken = structuredClone(file)
  broken.content.recordings![reference.id] = 'YWJj'
  await expect(command({ ...input, file: broken })).rejects.toThrow('WAV')
  const damaged = structuredClone(file), asset = randomUUID()
  damaged.content.images[asset] = 'broken'; damaged.content.imageLibrary = [{ id: asset, name: '无效' }]
  await expect(command({ ...input, file: damaged })).rejects.toThrow('PNG')
  expect((await load()).global).toEqual(before)
  await page.reload()
  await page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name: '新建实体', exact: true }).click()
  await page.getByRole('radio', { name: /从文件导入/ }).click()
  await pickEntityFile(app, page, path)
  const dialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  await expect(dialog).toContainText('1 个状态面板'); await expect(dialog).toContainText('1 段参考录音')
  await captureWindow(app, test.info().outputPath('entity-resources.png'))
  await dialog.getByRole('button', { name: '创建实体与会话' }).click(); await expect(dialog).toHaveCount(0)
  const state = await load(), global = state.global
  const copy = state.entities.find(e => e.name === entity.name)!
  expect(global.revision).toBe(before.revision + 1); expect(global.statusPanels![0]).toEqual(local)
  expect(global.worldBooks).toEqual([book]); expect(global.imagePresets).toEqual([preset]); expect(global.voiceLibrary).toHaveLength(3)
  expect(copy.instances[1].config.styleId).toBe(global.statusPanels![1].styles[0].id)
  expect(global.speechPresets![0].name).toBe('本机配音')
  expect(global.speechPresets![1].id).not.toBe(speech.id)
  expect(global.defaultSpeechPresetId).toBeUndefined()
  expect(copy.instances[3].config).toMatchObject({ presetId: global.speechPresets![1].id, voiceId: voice.id, speakers: [{ voiceId: global.voiceLibrary!.find(v => v.name === cloud.name)!.id }] })
  expect(copy.instances[5].config.flow).toMatchObject({ before: [{ step: { model: null, contentInputs: [{ source: { $instance: copy.instances[1].instanceId }, key: `${global.statusPanels![1].id}:day` }] } }] })
  expect((await load(state.sessions.find(s => s.entityId === copy.id)!.id)).visuals?.look.effect).toBe('rain')
  const imported = await command({ type: 'scene.import', file: sceneFile })
  if (imported.kind !== 'session') throw new Error('场景导入失败')
  const after = await load(imported.id)
  expect(after.global).toEqual(global)
  expect(after.scenes.find(s => s.id === imported.sceneId)?.options?.instances).toMatchObject([
    { config: { ...copy.instances[1].config, memberFields: ['day'] } },
    { config: { styleId: copy.instances[1].config.styleId, initialValues: { day: 4 } } },
  ])
  expect(after.statusPanels?.map(p => [p.values.day, p.hasMemberFields])).toEqual([[7, true], [4, false], [7, undefined]])
  await app.close(); await launch(join(profile, 'recipient'))
  expect(JSON.parse(await exportFile(true, undefined, copy.id)).content.recordings).toEqual(file.content.recordings)
})

test('旧文件缺资源只提示并跳过，保留可用选书、说话人和其余处理材料', async () => {
  const state = await load(), book = { id: randomUUID(), name: '港口', entries: [] }
  const fallback = { id: randomUUID(), name: '本机默认', provider: 'openai' as const, model: 'tts-1' }
  await command({ type: 'global.save', config: { ...state.global, worldBooks: [book], speechPresets: [fallback], defaultSpeechPresetId: fallback.id } })
  const before = (await load()).global
  const template = (moduleId: string, config: Record<string, unknown>) => {
    const mod = state.modules.find(m => m.moduleId === moduleId)!
    return { moduleId, name: mod.name, configVersion: mod.configVersion, enabled: true, templateId: randomUUID(), config: { ...mod.defaultConfig, ...config } }
  }
  const panel = template('status-panel', { styleId: randomUUID() })
  const process = { ...template('processing-flow', {}), moduleId: 'before-generation' }
  const remaining = { source: 'entity', key: 'name' }
  process.config = { step: { ...state.modules.find(m => m.moduleId === 'processing-flow')!.fields.find(f => f.kind === 'processor')!.templates.before[0].step, contentInputs: [remaining, { source: { $instance: panel.templateId }, key: `${randomUUID()}:day` }] } }
  const file: EntityFile = { format: 'chatsupi.entity', version: 1, content: { name: '旧实体', images: {}, modules: [
    template('world-books', { bookIds: [book.id, randomUUID()] }), panel, template('illustration', { presetId: randomUUID(), permanent: '油画' }),
    template('character-speech', { presetId: randomUUID(), voiceId: randomUUID(), speakers: [{ id: randomUUID(), name: '店长', aliases: '', voiceId: randomUUID() }] }), process,
  ] } }
  await page.reload()
  await page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name: '新建实体', exact: true }).click()
  await page.getByRole('radio', { name: /从文件导入/ }).click()
  await writeFile(join(profile, '旧实体.json'), JSON.stringify(file))
  await pickEntityFile(app, page, join(profile, '旧实体.json'))
  const dialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('缺少 1 本世界书、1 个状态面板、1 个绘图预设、1 个语音预设、2 个音色')
  await expect(dialog.getByRole('alert')).toContainText('跳过缺失的面板资料')
  await dialog.getByRole('button', { name: '创建实体与会话' }).click(); await expect(dialog).toHaveCount(0)
  const items = (await load()).entities.find(item => item.name === '旧实体')!.instances
  expect(items.map(i => i.config)).toMatchObject([{ bookIds: [book.id] }, { styleId: null }, { presetId: '', permanent: '油画' },
    { presetId: null, voiceId: null, speakers: [{ name: '店长', voiceId: null }] }, { flow: { before: [{ step: { contentInputs: [remaining] } }] } }])
  const { templateId: instanceId, ...panelModule } = panel
  const oldScene: SceneFile = { format: 'chatsupi.scene', version: 1, content: { name: '旧场景', images: {}, background: '',
    members: [{ id: randomUUID(), name: '甲', instances: [] }], options: { memberFields: ['day'], instances: [{ ...panelModule, instanceId }] },
  } }
  const imported = await command({ type: 'scene.import', file: oldScene })
  if (imported.kind !== 'session') throw new Error('场景导入失败')
  const after = await load(imported.id)
  expect(after.global).toEqual(before)
  const scene = after.scenes.find(s => s.id === imported.sceneId)!
  expect(scene.options?.memberFields).toBeUndefined()
  expect(scene.options?.instances?.[0].config.styleId).toBeNull()
  const styleId = randomUUID()
  const example: EntityFile = { format: 'chatsupi.entity', version: 1, content: {
    name: '测试成员', images: {}, modules: [template('status-panel', { styleId })],
    statusPanels: [{ id: randomUUID(), fields: [{ id: 'day', label: '天数', kind: 'number', min: 0, max: 99, initial: 1, model: false }],
      styles: [{ id: styleId, name: '随附样式', html: '<panel-field ref="day"></panel-field>', css: '' }] }],
  } }
  const add = await command({ type: 'entity.scene', name: '主持人', sceneId: scene.id, revision: scene.revision, source: { file: example } })
  if (add.kind !== 'entity') throw new Error('未导入场景专属实体')
  const bundled = await load(), style = bundled.global.statusPanels![0].styles[0]
  expect(style.name).toBe('随附样式')
  expect(bundled.entities.find(e => e.id === add.id)?.instances.at(-1)?.config.styleId).toBe(style.id)
})

test('批量导出只带各自选用的工作流，拒绝分享填有凭据的节点', async () => {
  const state = await start(), owner = state.currentEntity!
  const second = await command({ type: 'entity.create', name: '不绘图', presetId: null })
  if (second.kind !== 'entity') throw new Error('未创建实体')
  const preset = { id: randomUUID(), name: '画布', service: 'comfy' as const, port: 8188, outputNode: '2', workflow: JSON.stringify({
    1: { class_type: 'Prompt', inputs: { text: '原始提示词' } }, 2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  }), bindings: [{ nodeId: '1', field: 'text', role: 'prompt' as const }] }
  await command({ type: 'global.save', config: { ...state.global, imagePresets: [preset] } })
  const mod = state.modules.find(m => m.moduleId === 'illustration')!
  await command({ type: 'entity.save', ...owner, instances: [{ instanceId: randomUUID(), moduleId: mod.moduleId, configVersion: mod.configVersion,
    name: mod.name, enabled: true, config: { ...mod.defaultConfig, presetId: preset.id } }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, profile)
  const batch = () => page.evaluate(entityIds => window.chatsupiChat.exportNative({ format: 'chatsupi.entities', entityIds }), [owner.id, second.id])
  await batch()
  const folder = join(profile, (await readdir(profile)).find(f => f.startsWith('ChatsuPi-实体-'))!)
  const files = await Promise.all((await readdir(folder)).sort().map(async file => JSON.parse(await readFile(join(folder, file), 'utf8'))))
  expect(files.map(file => file.content.imagePresets)).toEqual([[preset], undefined])
  const graph = JSON.parse(preset.workflow)
  graph[1].inputs.api_key = '不可导出'
  await command({ type: 'global.save', config: { ...(await load()).global, imagePresets: [{ ...preset, workflow: JSON.stringify(graph) }] } })
  await expect(batch()).rejects.toThrow('凭据字段')
  expect((await readdir(profile)).filter(f => f.startsWith('ChatsuPi-实体-'))).toHaveLength(1)
})

test('实体分享仅携带模板引用的随机源，空库导入后立即展开开场白', async () => {
  const sender = await start('rp'), entity = sender.currentEntity!
  const weather = { id: randomUUID(), name: '天气', entries: [{ text: '晴天', weight: 5 }, { text: '雨天', weight: 0 }] }
  const unused = { ...weather, id: randomUUID(), name: '未用词库' }
  await command({ type: 'global.save', config: { ...sender.global, randomSources: [weather, unused] } })
  Object.assign(entity.instances[0].config, {
    opening: '{{random.weighted::1::{{random.from::天气}}::0::{{random.from::通用词库}}}}',
    description: '{{// {{random.from::未用词库}} }}',
  })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const path = join(profile, '随机开场.json')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
  await page.evaluate(entityId => window.chatsupiChat.exportNative({ format: 'chatsupi.entity', entityId }), entity.id)
  const file: EntityFile = JSON.parse(await readFile(path, 'utf8'))
  expect(file.content.randomSources).toEqual([weather])
  await app.close(); await launch(join(profile, 'receiver'))
  const { global } = await load()
  const imported = await command({ type: 'entity.import', file, name: '天气预报', modelProfileId: global.defaultModelProfileId, userPersonaId: null })
  if (imported.kind !== 'session') throw new Error('未创建会话')
  const result = await load(imported.id)
  expect(result.global.randomSources).toEqual([weather])
  expect(result.session!.messages[0].text).toBe('晴天')
})

test('场景分享只携带选中的世界书，跨书库导入保留本机修改并恢复共享选书', async () => {
  const sender = await start(), entity = sender.currentEntity!
  const books = ['港口', '原实体资料', '灯塔', '未分享'].map(name => ({ id: randomUUID(), name, entries: [{
    id: randomUUID(), name, content: `${name}的正文`, enabled: true, constant: true, keys: [], secondaryKeys: [], logic: 'and-any' as const,
    caseSensitive: false, wholeWords: false, scanDepth: null, order: 10, position: 'before-character' as const, depth: 0, template: false,
  }] }))
  const [shared, original, personal] = books
  const weather = { id: randomUUID(), name: '天气', entries: [{ text: '海雾', weight: 2 }] }
  Object.assign(shared.entries[0], { template: true, content: '港口的正文：{{random.from::天气}}' })
  await command({ type: 'global.save', config: { ...sender.global, worldBooks: books, randomSources: [weather] } })
  await command({ type: 'entity.save', ...entity, instances: [{ ...bookModule(original.id), enabled: false }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const scene = await command({ type: 'scene.create', name: '巡夜', background: '', memberIds: [entity.id], options: {
    instances: [bookModule(shared.id)], members: { [entity.id]: { name: '守塔人', instances: [bookModule(personal.id, shared.id)] } },
  } })
  if (scene.kind !== 'session' || !scene.sceneId) throw new Error('未创建场景')
  const path = join(profile, '巡夜.chatsupi.scene.json')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
  await page.evaluate(sceneId => window.chatsupiChat.exportNative({ format: 'chatsupi.scene', sceneId }), scene.sceneId)
  const file: SceneFile = JSON.parse(await readFile(path, 'utf8'))
  expect(file.content.worldBooks).toHaveLength(3)
  expect(file.content.worldBooks).toEqual(expect.arrayContaining([shared, original, personal]))

  await app.close(); await launch(join(profile, 'receiver'))
  const local = { ...shared, entries: [{ ...shared.entries[0], content: '本机改写' }] }
  expect(file.content.randomSources).toEqual([weather])
  const localWeather = { ...weather, entries: [{ text: '本机晴天', weight: 1 }] }
  await command({ type: 'global.save', config: { ...(await load()).global, worldBooks: [local, original], randomSources: [localWeather] } })
  const before = await load(), broken = structuredClone(file), image = randomUUID()
  broken.content.images[image] = 'broken'
  broken.content.members[0].profile!.avatar = image
  await expect(command({ type: 'scene.import', file: broken })).rejects.toThrow('PNG')
  expect((await load()).global).toEqual(before.global)
  await page.reload()
  await page.getByRole('button', { name: '更多新建与导入方式', exact: true }).click()
  await page.getByRole('menuitem', { name: '新建多人会话', exact: true }).click()
  await page.getByLabel('场景 JSON 文件').setInputFiles(path)
  await expect(page.getByRole('alertdialog')).toContainText('3 本世界书')
  await captureWindow(app, test.info().outputPath('scene-books.png'))
  await page.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByRole('dialog', { name: '新建多人会话' })).toHaveCount(0)
  const state = await load(), copy = state.scenes.find(s => s.name === '巡夜')!, [id] = copy.memberIds
  const library = state.global.worldBooks!
  expect(state.global.revision).toBe(before.global.revision + 1)
  expect(library).toHaveLength(4)
  expect(library).toEqual(expect.arrayContaining([local, original, personal]))
  const imported = library.find(b => b.id !== local.id && b.name === shared.name)!
  const [kept, added] = state.global.randomSources!
  expect(kept).toEqual(localWeather)
  expect(added.id).not.toBe(kept.id); expect(added.name).not.toBe(kept.name)
  expect(added.entries).toEqual(weather.entries)
  expect(imported.entries).toEqual([{ ...shared.entries[0], content: `港口的正文：{{random.from::${added.name}}}` }])
  expect(copy.options!.instances![0].config.bookIds).toEqual([imported.id])
  expect(copy.options!.members![id].instances![0].config.bookIds).toEqual([personal.id, imported.id])
  expect(state.entities.find(e => e.id === id)!.instances[0]).toMatchObject({ enabled: false, config: { bookIds: [original.id] } })
  const session = state.sessions.find(s => s.sceneId === copy.id)!
  const view = (await load(session.id)).preview
  expect(view?.ok && JSON.stringify(view.value.messages)).toContain('港口的正文：海雾')
  const preview = JSON.stringify(view)
  await command({ type: 'scene.import', file })
  expect((await load()).global).toEqual(state.global)
  expect(preview).toContain('灯塔的正文'); expect(preview).toContain('港口的正文'); expect(preview).not.toContain('本机改写')
  await expect(command({ type: 'global.save', config: { ...state.global, worldBooks: library.filter(b => b.id !== imported.id) } })).rejects.toThrow('正在引用的世界书')
})

test('旧场景缺书时列出受影响的装配，取消无副作用，确认只跳过缺失项', async () => {
  const book = { id: randomUUID(), name: '本机资料', entries: [] }
  await command({ type: 'global.save', config: { ...(await load()).global, worldBooks: [book] } })
  const before = await load(), missing = randomUUID(), other = randomUUID()
  const file: SceneFile = { format: 'chatsupi.scene', version: 1, content: {
    name: '灯塔', background: '海上起雾了。', images: {}, options: { instances: [bookModule(missing, book.id)] },
    members: [{ id: randomUUID(), name: '馆员', instances: [bookModule(other)], profile: { name: '守塔人', instances: [bookModule(book.id, missing)] } }],
  } }
  await expect(command({ type: 'scene.import', file })).rejects.toThrow('缺少')
  await expect(command({ type: 'scene.import', file, confirmedMissingBookIds: [missing] })).rejects.toThrow('重新确认')
  await page.reload()
  await page.getByRole('button', { name: '更多新建与导入方式', exact: true }).click()
  await page.getByRole('menuitem', { name: '新建多人会话', exact: true }).click()
  const selectFile = () => page.getByLabel('场景 JSON 文件').setInputFiles({ name: '灯塔.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
  await selectFile()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('缺少 2 本世界书')
  await expect(dialog).toContainText('场景装配')
  await expect(dialog).toContainText('「守塔人」的原实体')
  await expect(dialog).toContainText('「守塔人」的独立装配')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect((await load()).scenes).toEqual(before.scenes)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await selectFile()
  const skip = dialog.getByRole('button', { name: '跳过缺失的世界书并导入' })
  await expect(skip).toBeInViewport({ ratio: 1 })
  await captureWindow(app, test.info().outputPath('scene-missing-books.png'))
  await skip.click()
  await expect(page.getByRole('dialog', { name: '新建多人会话' })).toHaveCount(0)
  const state = await load(), scene = state.scenes.find(s => s.name === '灯塔')!, [id] = scene.memberIds
  expect(state.global).toEqual(before.global)
  expect(scene.options!.instances![0].config).toEqual({ bookIds: [book.id], scanDepth: 5 })
  expect(scene.options!.members![id].instances![0].config.bookIds).toEqual([book.id])
  expect(state.entities.find(e => e.id === id)!.instances[0].config.bookIds).toEqual([])
})

test('原生导出往返保留共享角色正文与预设装配，导入创建独立副本', async () => {
  const state = await load(), preset = state.presets.find((p) => p.id === 'rp')!
  const character = { name: '澄', description: '档案员', personality: '沉静', background: '灯塔', opening: '在吗？', alternateOpenings: ['早上好。'] }
  const profileId = randomUUID()
  await command({ type: 'character-profile.add', profile: { id: profileId, config: character } })
  preset.modules[0].config = { profileId }; preset.modules[1].enabled = false; await save(preset)
  await page.reload(); await page.getByRole('button', { name: '预设库', exact: true }).click()
  const file = join(profile, 'native-preset.json'), roleFile = join(profile, 'native-character.json')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath, canceled: false }) }, file)
  await page.getByRole('button', { name: '导出预设：1v1 RP', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已导出' })).toBeVisible()
  const exported = JSON.parse(await readFile(file, 'utf8'))
  expect(exported.content.modules).toEqual(preset.modules.map((m, i) => i === 0 ? { ...m, config: character } : m))
  expect(exported.content).not.toHaveProperty('id'); expect(exported.content).not.toHaveProperty('revision')
  await page.getByLabel('导入原生预设 JSON 文件').setInputFiles(file)
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('button', { name: '编辑预设：1v1 RP', exact: true })).toHaveCount(2)
  const imported = (await load()).presets.at(-1)!
  expect(imported.id).not.toBe(preset.id); expect(imported.modules[0].templateId).not.toBe(preset.modules[0].templateId)
  expect(imported.modules[0].config).toEqual(character)
  await page.getByRole('button', { name: '编辑预设：1v1 RP', exact: true }).last().click()
  await page.getByRole('button', { name: '配置角色设定', exact: true }).click()
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath, canceled: false }) }, roleFile)
  await page.getByRole('button', { name: '导出角色设定', exact: true }).click()
  await expect.poll(async () => (await readdir(profile)).includes('native-character.json')).toBe(true)
  expect(JSON.parse(await readFile(roleFile, 'utf8')).content).toEqual(character)
  await page.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '角色设定库', exact: true }).click()
  const input = page.getByLabel('导入角色设定 JSON 文件')
  await input.setInputFiles(file); await expect(page.getByRole('alert')).toContainText('无法导入角色设定')
  await input.setInputFiles(roleFile); await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect.poll(async () => (await load()).global.characterProfiles?.map((p) => p.config)).toEqual([character, character])
})

test('实体文件从新建入口预览、取消与同名导入，还原图片而不复制聊天', async () => {
  await createDefaultPersona(page)
  const state = await start('rp'), entity = state.currentEntity!, session = state.session!
  const character = { name: '岚', description: '向导', personality: '开朗', background: '', opening: '你好，{{user}}。' }
  const profileId = randomUUID()
  await command({ type: 'character-profile.add', profile: { id: profileId, config: character } })
  await command({ type: 'message.insert', sessionId: session.id, version: session.version, role: 'user', text: '仅留在原会话的消息' })
  const asset = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#224466'; ctx.fillRect(0, 0, 8, 8)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  const instances = entity.instances
  instances[0].config = { profileId }; instances[2].enabled = false
  const ref = { source: { $instance: instances[0].instanceId }, key: 'name' }
  instances.push({ instanceId: randomUUID(), moduleId: 'visual-link', configVersion: 1, enabled: true, name: '海岛气氛', config: {
    design: { scenes: [], rules: [{ name: '迎接', when: [{ ref, op: 'eq', value: '岚' }], set: { portrait: { $image: asset }, motion: 'float' } }] },
  } })
  const style = { readingLayout: 'continuous', typography: { readingWidth: 'compact' }, palette: { accent: '#224466' },
    portraitLayout: { mode: 'pinned', side: 'right', width: 28, opacity: 85 } } as const
  await command({ type: 'entity.save', id: entity.id, revision: entity.revision, name: '海岛向导', instances, replyDisplayMode: 'compact',
    appearance: { ...style, avatar: asset, portrait: asset, cover: null }, imageLibrary: [{ id: asset, name: '海岛参考图', group: '海岛', tags: ['晴天'], uses: ['visual'] }], confirmedRemovedIds: [], confirmedSessionIds: [session.id] })
  await page.reload()
  const path = join(profile, '向导.json')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
  await (await openEntityMenu(page, '海岛向导')).getByRole('menuitem', { name: '导出实体' }).click()
  await expect.poll(async () => (await readdir(profile)).includes('向导.json')).toBe(true)
  const json = await readFile(path, 'utf8'), exported: EntityFile = JSON.parse(json)
  expect(json).not.toContain('仅留在原会话的消息'); expect(json).not.toContain(profileId)
  expect(exported.content.modules[0].config).toEqual(character)
  expect(Object.keys(exported.content.images)).toEqual([asset])
  const dialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  const openImport = async () => {
    await page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name: '新建实体', exact: true }).click()
    await dialog.getByRole('radio', { name: /从文件导入/ }).click()
  }
  const submit = dialog.getByRole('button', { name: '创建实体与会话' })
  await openImport()
  await writeFile(join(profile, '损坏.json'), '{')
  await pickEntityFile(app, page, join(profile, '损坏.json'))
  await expect(dialog.getByRole('alert')).toContainText('有效的 UTF-8 JSON'); await expect(submit).toBeDisabled()
  await pickEntityFile(app, page, path); await expect(dialog.getByLabel('实体名称')).toHaveValue('海岛向导')
  await expect(dialog).toContainText('5 个初始模块 · 1 张图片素材')
  await captureWindow(app, test.info().outputPath('import-entity-preview.png'))
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
  const assetDir = join(profile, 'data', 'assets', 'images')
  expect(await readdir(assetDir)).toEqual([asset + '.png']); expect((await load()).entities.map(item => item.id)).toEqual([state.guideEntityId, entity.id])
  await openImport()
  const bad = structuredClone(exported), badId = randomUUID()
  bad.content.images[badId] = 'invalid'; bad.content.imageLibrary!.push({ id: badId, name: '损坏素材' })
  await writeFile(join(profile, '损坏素材.json'), JSON.stringify(bad))
  await pickEntityFile(app, page, join(profile, '损坏素材.json')); await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('PNG 素材')
  expect(await readdir(assetDir)).toEqual([asset + '.png']); expect((await load()).sessions).toHaveLength(1)
  await pickEntityFile(app, page, path); await submit.click(); await expect(dialog).toHaveCount(0)
  const catalog = await load(), copy = catalog.entities.find(item => item.name === '海岛向导' && item.id !== entity.id)!
  expect(catalog.entities.map(item => item.name)).toEqual(['ChatsuPi 向导', '海岛向导', '海岛向导']); expect(catalog.sessions).toHaveLength(2)
  expect(copy.replyDisplayMode).toBe('compact'); expect(copy.instances.map(item => item.enabled)).toEqual(instances.map(item => item.enabled))
  expect(copy.instances.every(item => !instances.some(old => old.instanceId === item.instanceId))).toBe(true)
  expect(copy.instances[0].config).toEqual(character); expect(copy.appearance?.avatar).not.toBe(asset)
  expect(copy.appearance).toMatchObject(style)
  expect(copy.appearance?.portrait).toBe(copy.appearance?.avatar); expect(copy.imageLibrary).toEqual([{ name: '海岛参考图', id: copy.appearance?.avatar, group: '海岛', tags: ['晴天'], uses: ['visual'] }])
  expect(await readFile(join(assetDir, copy.appearance!.avatar! + '.png'))).toEqual(await readFile(join(assetDir, asset + '.png')))
  const current = await load(catalog.sessions.find(item => item.entityId === copy.id)!.id)
  expect(current.visuals?.look).toEqual({ portrait: { $image: copy.appearance?.avatar }, motion: 'float' })
  expect(current.session!.messages).toHaveLength(1); expect(current.session!.settings.workspaceDirectory).toBeNull()
  expect(current.executions).toEqual([]); expect(current.toolGrants).toEqual([])
})

test('首次使用没有预填人设，默认 RP 可直接创建空会话', async () => {
  const initial = await load()
  expect(initial.global.personas).toEqual([])
  expect(initial.global.defaultUserPersonaId).toBeNull()
  await page.getByRole('button', { name: '跳过引导', exact: true }).press('Enter')
  await page.getByRole('button', { name: '1v1 角色扮演', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  await dialog.getByLabel('实体名称', { exact: true }).fill('自建角色')
  await expect(dialog.getByLabel('首个会话用户人设')).toHaveValue('')
  await dialog.getByRole('button', { name: '创建实体与会话' }).press('Enter')
  await expect(dialog).toHaveCount(0)
  const state = await load((await load()).sessions[0].id)
  expect(state.currentEntity!.name).toBe('自建角色')
  expect(state.session!.settings.userPersonaId).toBeNull()
  expect(state.session!.messages).toEqual([])
  expect(state.preview?.ok).toBe(true)
})

test('新建实体可直接选择预装的个人助理，长期偏好与会话待办分别装配', async () => {
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  await dialog.getByRole('searchbox', { name: '筛选预设' }).fill('个人助理')
  await dialog.getByRole('radio', { name: /个人助理/ }).press('Enter')
  await dialog.getByLabel('实体名称', { exact: true }).fill('计划助手')
  await dialog.getByRole('button', { name: '创建实体与会话' }).press('Enter')
  await expect(dialog).toHaveCount(0)
  const state = await load((await load()).sessions[0].id)
  expect(state.memoryBooks).toMatchObject([{ name: '长期偏好', scope: 'entity', entries: [] }, { name: '本次待办', scope: 'session', entries: [] }])
  expect(state.preview?.ok && state.preview.value.messages[0].content).toMatch(/本地日期是 \d{4}-\d{2}-\d{2}/u)
  expect(state.toolGrants).toEqual([])
})

test('预设库初始化一次，删除全部后重启不补回，仍能创建空白实体', async () => {
  const initial = await load()
  expect(initial.presets.map(item => item.name)).toEqual(['基础助手', '1v1 RP', '个人助理', '工作助手', '写作助手', '长期陪伴', '互动叙事', '跑团主持'])
  expect((await readCatalog()).presets).toEqual(initial.presets)
  for (const preset of initial.presets) await command({ type: 'preset.delete', id: preset.id, revision: preset.revision })
  await app.close(); await launch()
  expect((await load()).presets).toEqual([])
  const state = await start()
  expect(state.currentEntity!.instances).toEqual([]); expect(state.session!.messages).toEqual([])
  expect(state.toolGrants).toEqual([]); expect(state.executions).toEqual([])
  expect((await readCatalog()).presets).toEqual([])
})
test('酒馆预设先预览再保存，从新建实体的逻辑输入检查角色、位置和停用内容', async () => {
  const original = await readCatalog()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await expect(page.getByRole('button', { name: '导入酒馆预设', exact: true })).toBeVisible()
  const input = page.getByLabel('酒馆预设 JSON 文件', { exact: true })
  await input.setInputFiles({ name: '错误.json', mimeType: 'application/json', buffer: Buffer.from('{') })
  await expect(page.getByRole('alert')).toContainText('不是有效的 JSON')
  const fixture = resolve('tests/fixtures/sillytavern-preset.json')
  await input.setInputFiles(fixture)
  const review = page.getByRole('region', { name: '导入预览', exact: true })
  await expect(review).toContainText('脚本已保存在来源 JSON，不执行 JavaScript')
  await review.getByText(/提示词明细：/).click()
  await expect(review.getByText(/不支持按生成动作触发/)).toBeVisible()
  expect(await readCatalog()).toEqual(original)
  await page.getByRole('button', { name: '返回预设列表', exact: true }).click()
  expect(await readCatalog()).toEqual(original)

  await input.setInputFiles(fixture)
  await page.getByRole('textbox', { name: '预设名称', exact: true }).fill('写作预设导入')
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
  await page.getByRole('button', { name: '配置角色设定', exact: true }).click()
  await page.getByRole('textbox', { name: '角色名称', exact: true }).fill('小乔')
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('button', { name: '编辑预设：写作预设导入', exact: true })).toBeVisible()
  const library = await readCatalog()
  const imported = library.presets.find((item) => item.name === '写作预设导入')!
  expect(library.presets.slice(0, -1)).toEqual(original.presets)
  expect(imported.importSource?.text).toBe(await readFile(fixture, 'utf8'))
  expect(JSON.stringify(imported.modules)).not.toMatch(/测试脚本/)
  expect(imported.modules.find((item) => item.moduleId === 'regex-processing')?.config.rules).toEqual([expect.objectContaining({ name: '擦除正文', pattern: '.+', enabled: true })])
  expect(JSON.stringify(imported.modules)).toContain('扩展文本')
  await createDefaultPersona(page)
  await configureDraftModel()
  const state = await start(imported.id)
  const session = state.session!
  const persona = state.global.personas.find((item) => item.id === session.settings.userPersonaId)!
  const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), {
    type: 'send' as const, sessionId: session.id, version: session.version, text: '用户的本轮输入',
  })
  if (!preview.ok) throw new Error(preview.error)
  expect(preview.messages).toEqual([
    { role: 'system', content: expect.stringContaining(`用简体中文写 小乔 和 ${persona.name} 的对话。`) },
    { role: 'user', content: expect.stringContaining('场景提示。') },
    { role: 'user', content: expect.stringContaining('保留用户原话。') },
    { role: 'user', content: '用户的本轮输入' },
    { role: 'assistant', content: expect.stringContaining('接着写这一幕。') },
  ])
  expect(preview.messages[0].content.indexOf('只写当前场景。')).toBeLessThan(preview.messages[0].content.indexOf('用简体中文写'))
  expect(JSON.stringify(preview.messages)).not.toMatch(/保持旧样式|这里原本是历史内系统消息|只在续写时添加|从未排入|\{\{roll/)
  expect(preview.messages[0].content).toMatch(/掷出 \d+。/)
  expect(state.executions).toEqual([])
  expect(state.toolGrants).toEqual([])
})

test('通用用途转换保留来源、多角色调度和包装，保存复制重启后仍可检查', async () => {
  const text = JSON.stringify({ prompts: [
    { identifier: 'body', name: '普通正文', content: 'TOKEN_CONTEXT' },
    { identifier: 'one', name: '第一条', role: 'system', content: '系统 %TOOL_NAME%' },
    { identifier: 'two', name: '第二条', role: 'user', content: '请求' },
    { identifier: 'three', name: '第三条', role: 'assistant', content: '确认' },
    { identifier: 'four', name: '第四条', role: 'user', content: '执行' },
    { identifier: 'desc', name: '说明', content: '工具 %TOOL_NAME%' },
    { identifier: 'param', name: '参数', content: '字段说明' },
    { identifier: 'prefix', name: '开头', content: '<归档>' }, { identifier: 'suffix', name: '结尾', content: '</归档>' },
    { identifier: 'off', name: '停用调度', role: 'user', content: 'OFF_DISPATCH', enabled: false },
    { identifier: 'slot', name: '空槽位', marker: true },
  ], custom_field: { retained: true }, extensions: { tavern_helper: { scripts: [{ content: 'throw new Error("NEVER_EXECUTE")' }] } } })
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByLabel('酒馆预设 JSON 文件', { exact: true }).setInputFiles({ name: '通用用途.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  const review = page.getByRole('region', { name: '导入预览', exact: true })
  await review.getByText(/提示词明细：/).click()
  for (const name of ['第一条', '第二条', '第三条', '第四条', '停用调度']) await review.getByRole('combobox', { name: `用途：${name}`, exact: true }).selectOption('dispatch')
  for (const [name, value] of [['说明', 'tool-description'], ['参数', 'parameter-description'], ['开头', 'context-prefix'], ['结尾', 'context-suffix']]) {
    await review.getByRole('combobox', { name: `用途：${name}`, exact: true }).selectOption(value)
  }
  await review.getByRole('button', { name: '按用途重新转换', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '重新转换', exact: true }).click()
  await expect(review).toContainText('已装配工具正文传输')
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
  await page.getByRole('button', { name: '配置工具正文传输（实验）', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '消息角色 #3', exact: true })).toHaveValue('assistant')
  await expect(page.getByRole('checkbox', { name: '启用消息 #5', exact: true })).not.toBeChecked()
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  const imported = (await readCatalog()).presets.find((item) => item.name === '通用用途')!
  expect(imported.importSource?.text).toBe(text)
  expect(imported.modules.map((item) => item.moduleId)).toEqual(['context-text', 'output-carrier'])
  const copied = await command({ type: 'preset.copy', id: imported.id, revision: imported.revision, name: '通用用途副本' })
  if (copied.kind !== 'preset') throw new Error('没有副本')
  expect((await readCatalog()).presets.find((item) => item.id === copied.id)?.importSource).toEqual(imported.importSource)
  await configureDraftModel()
  const state = await start(imported.id)
  expect(JSON.stringify(state.currentEntity!)).not.toContain('NEVER_EXECUTE')
  const session = state.session!
  const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), { type: 'send' as const, sessionId: session.id, version: session.version, text: '当前输入' })
  if (!preview.ok) throw new Error(preview.error)
  expect(preview.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user'])
  expect(JSON.stringify(preview.messages)).not.toMatch(/TOKEN_CONTEXT|OFF_DISPATCH|NEVER_EXECUTE/)
  const tool = preview.sources.find((source) => source.toolDefinition)!
  expect(tool.content).toContain('<归档>')
  expect(tool.content).toContain('</归档>')
  expect(tool.content).toContain('TOKEN_CONTEXT')
  expect(tool.content).toContain('当前输入')
  await app.close(); await launch()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '编辑预设：通用用途', exact: true }).click()
  await page.getByRole('tab', { name: '基本信息', exact: true }).click()
  await page.getByText('查看原始 JSON', { exact: true }).click()
  await expect(page.getByRole('region', { name: '预设来源', exact: true })).toContainText('NEVER_EXECUTE')
  await page.getByRole('button', { name: '从来源重新转换', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '重新转换', exact: true }).click()
  await page.getByText(/提示词明细：/).click()
  await expect(page.getByRole('combobox', { name: '用途：第三条', exact: true })).toHaveValue('dispatch')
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
  const { global, entities } = await load()
  await expect(command({ type: 'entity.start', name: '过期创建', preset: { id: preset.id, revision: preset.revision }, modelProfileId: global.defaultModelProfileId, userPersonaId: global.defaultUserPersonaId })).rejects.toThrow('预设已更新')
  expect((await load()).entities).toEqual(entities)
  const current = (await load()).presets.find((item) => item.id === 'rp')!
  await expect(save({ ...current, modules: [...current.modules, { ...current.modules[0], templateId: randomUUID() }] })).rejects.toThrow('不允许重复')
  await expect(save({ ...current, modules: [{ ...current.modules[0], configVersion: 999 }] })).rejects.toThrow('版本不兼容')
  await expect(page.evaluate(() => window.chatsupiChat.command({ type: 'preset.save', id: null, revision: 0, content: { name: '非法', description: '', modules: [], workspaceDirectory: '/private' } } as never))).rejects.toThrow('命令参数不合法')
  expect((await readCatalog()).presets.find((item) => item.id === current.id)).toEqual(current)
})
test('实体与首会话原子创建，失效人设或开场白不留下实体、会话或配置文件', async () => {
  await configureRpOpening(page)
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
test('只有备选开场白引用用户称呼时，创建前提示选择人设', async () => {
  await createDefaultPersona(page)
  const state = await load(), preset = state.presets.find((item) => item.id === 'rp')!
  const character = preset.modules.find((item) => item.moduleId === 'character')!
  character.config = { ...character.config, opening: '你好。', alternateOpenings: ['{{user}}，晚安。'] }
  await save(preset)
  await page.reload()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="rp"]').click()
  const persona = page.getByLabel('首个会话用户人设', { exact: true })
  const create = page.getByRole('button', { name: '创建实体与会话', exact: true })
  await persona.selectOption('')
  await expect(page.getByText('此预设的开场白需要用户称呼。请选择一份填写了称呼的用户人设。')).toBeVisible()
  await expect(create).toBeDisabled()
  await persona.selectOption(state.global.defaultUserPersonaId!)
  await expect(create).toBeEnabled()
  await create.click()
  await expect(page.getByTestId('chat-message').first()).toContainText('你好。')
})

test('已保存实体另存只复制实体配置，不携带会话覆盖、目录或身份选择', async () => {
  const state = await start('assistant'), session = state.session!, entity = state.currentEntity!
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
  await expect(page.getByRole('tab', { name: '基本信息', selected: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '预设名称' })).toBeFocused()
  await page.getByRole('textbox', { name: '预设名称' }).fill('研究预设')
  await page.getByRole('textbox', { name: '预设说明' }).fill('两份资料和 Web')
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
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
  const returnModules = page.getByRole('button', { name: '返回模块列表' })
  await expect(page.getByRole('heading', { name: '配置：文本资料' })).toBeFocused()
  await expect(page.getByRole('region', { name: '模块目录' })).toHaveCount(0)
  await page.getByLabel('正文').fill('资料 A')
  await addModule.click()
  await expect(page.getByRole('region', { name: '模块装配' })).toHaveCount(0)
  await picker.getByRole('button', { name: '返回模块装配' }).click()
  await expect(addModule).toBeFocused()
  await expect(page.getByRole('textbox', { name: '正文' })).toHaveValue('资料 A')
  await addModule.click()
  await page.keyboard.press('Escape')
  await expect(addModule).toBeFocused()
  await addModule.click()
  await page.getByRole('button', { name: '添加文本资料' }).click()
  await expect(page.getByRole('heading', { name: '配置：文本资料 #2' })).toBeFocused()
  const switcher = page.getByRole('combobox', { name: '切换模块' })
  await switcher.selectOption({ label: '文本资料 #1' })
  await expect(page.getByLabel('正文')).toHaveValue('资料 A')
  await returnModules.click()
  await expect(page.getByRole('button', { name: '配置文本资料 #1', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '配置文本资料 #2', exact: true })).toBeVisible()
  const aSwitch = page.getByRole('switch', { name: '默认启用：文本资料 #1', exact: true })
  const bSwitch = page.getByRole('switch', { name: '默认启用：文本资料 #2', exact: true })
  const a = page.getByTestId('module-instance').nth(0), b = page.getByTestId('module-instance').nth(1)
  await aSwitch.press('Space')
  await expect(aSwitch).toBeFocused()
  await expect(aSwitch).not.toBeChecked()
  await expect(a).toContainText('已停用')
  await expect(bSwitch).toBeChecked()
  await aSwitch.press('Space')
  await expect(aSwitch).toBeChecked()
  await expect(a).not.toContainText('已停用')
  await b.getByRole('button', { name: '配置文本资料 #2', exact: true }).click()
  await page.getByRole('button', { name: '修改实例名称', exact: true }).click()
  await page.getByLabel('实例名称').fill('第二份资料'); await page.getByLabel('正文').fill('资料 B')
  await returnModules.click()
  await expect(b.getByRole('button', { name: '配置第二份资料' })).toBeFocused()
  await b.getByRole('switch', { name: '默认启用：第二份资料', exact: true }).click()
  await expect(b).toContainText('已停用')
  await expect(b.getByRole('switch')).not.toBeChecked()
  await b.getByRole('button', { name: '配置第二份资料' }).click()
  await expect(page.getByRole('region', { name: '配置：第二份资料' })).toContainText('默认停用')
  await expect(page.getByLabel('正文')).toHaveValue('资料 B')
  await returnModules.click()
  await captureWindow(app, test.info().outputPath('preset-module-list.png'))
  await expect(page.getByRole('button', { name: '上移实例' })).toHaveCount(0)
  await page.getByRole('button', { name: '调整顺序' }).click()
  await b.getByRole('button', { name: '上移实例' }).click()
  await page.getByRole('button', { name: '完成调序' }).click()
  await addModule.click()
  const tools = picker.getByRole('button', { name: '工具', exact: true })
  await tools.click()
  await expect(tools).toHaveAttribute('aria-pressed', 'true')
  await captureWindow(app, test.info().outputPath('preset-module-picker.png'))
  await expect(page.getByTestId('module-catalog-item').locator('summary')).toHaveText(['ChatsuPi 配置工具', '场景成员与会话管理', '文件工具', '命令行', 'Web 工具', '对话插画'])
  await search.fill('静态网页')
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
  expect(preset.modules.map((item) => item.enabled)).toEqual([false, true, true])
  expect(preset.modules.slice(0, 2).map((item) => item.config.text)).toEqual(['资料 B', '资料 A'])
  expect(preset.modules[2].config.provider).toBe('exa')
  await captureWindow(app, test.info().outputPath('preset-library.png'))
  await page.getByRole('dialog', { name: '管理全局预设' }).press('Escape')
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator(`[role="radio"][data-preset-id="${preset.id}"]`).click(); await page.getByLabel('实体名称').fill('我的研究实体')
  await page.getByLabel('首个会话用户人设').selectOption('')
  await page.getByRole('button', { name: '创建实体与会话' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await load(), current = await load(state.sessions[0].id)
  expect(current.session!.settings.userPersonaId).toBeNull(); expect(current.tools).toHaveLength(2); expect(current.toolGrants).toHaveLength(0)
  expect(current.currentEntity!.instances[0].name).toBe('第二份资料')
})
test('界面复制预设和实体另存可用，不依赖原生输入弹窗', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByTestId('preset-item').first().getByRole('button', { name: /^复制预设：/ }).click()
  await expect(page.getByTestId('preset-item')).toHaveCount(9)
  await page.getByRole('dialog', { name: '管理全局预设' }).press('Escape')
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="assistant"]').click()
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openEntitySettings(page)
  const settings = page.getByRole('dialog', { name: '新实体 · 实体设置', exact: true })
  const basic = settings.getByRole('tab', { name: '基本信息', exact: true })
  const saveAs = settings.getByRole('button', { name: '另存为预设', exact: true })
  await basic.click()
  await saveAs.click()
  const copy = page.getByRole('dialog', { name: '另存为预设：新实体', exact: true })
  await expect(copy).toContainText('不包含头像')
  const draftName = copy.getByLabel('另存预设名称', { exact: true })
  await draftName.fill('稍后另存')
  await copy.getByRole('button', { name: '返回实体设置', exact: true }).click()
  const discard = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await discard.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(draftName).toHaveValue('稍后另存')
  await page.keyboard.press('Escape')
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(basic).toHaveAttribute('aria-selected', 'true')
  await expect(saveAs).toBeFocused()
  await saveAs.click()
  await page.getByLabel('另存预设名称', { exact: true }).fill('界面另存')
  await page.getByLabel('预设说明（可选）', { exact: true }).fill('从实体另存的说明')
  await page.getByRole('button', { name: '确认另存预设', exact: true }).click()
  await expect(settings.getByRole('status')).toContainText('已另存为全局预设')
  await expect(basic).toHaveAttribute('aria-selected', 'true')
  expect((await load()).presets.find((item) => item.name === '界面另存')?.description).toBe('从实体另存的说明')
})

test('实体设置共用模块列表和详情、独立模块选择器、基本信息切换与窄窗口无溢出', async () => {
  await start('rp')
  await page.reload()
  await openEntitySettings(page, '预设验收实体')
  const dialog = page.getByRole('dialog', { name: '预设验收实体 · 实体设置', exact: true })
  const modules = dialog.getByRole('tab', { name: '模块装配', exact: true })
  const basic = dialog.getByRole('tab', { name: /^基本信息/ })
  const saveEntity = dialog.getByRole('button', { name: '保存实体', exact: true })
  await expect(basic).toHaveAttribute('aria-selected', 'true')
  await modules.click()
  await expect(modules).toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
  await expect(dialog.getByRole('tabpanel', { name: '模块装配', exact: true })).toBeVisible()
  await expect(dialog.getByLabel('角色背景', { exact: true })).toBeHidden()
  await expect(dialog.getByLabel('身份与人设')).toBeHidden()
  const returnModules = dialog.getByRole('button', { name: '返回模块列表' })
  const character = dialog.getByRole('button', { name: '配置角色设定', exact: true })
  await expect(dialog).toHaveCSS('opacity', '1')
  await captureWindow(app, test.info().outputPath('entity-module-list.png'))
  await character.click()
  await expect(character).toBeHidden()
  await expect(dialog.getByLabel('身份与人设')).toBeInViewport()
  await captureWindow(app, test.info().outputPath('entity-role.png'))
  await expect(dialog.getByRole('region', { name: '模块目录', exact: true })).toHaveCount(0)
  const addModule = dialog.getByRole('button', { name: '添加模块', exact: true })
  await addModule.click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块', exact: true })
  await expect(search).toBeFocused()
  await picker.getByRole('button', { name: '工具', exact: true }).click()
  await expect(picker.getByTestId('module-catalog-item').locator('summary')).toHaveText(['ChatsuPi 配置工具', '场景成员与会话管理', '文件工具', '命令行', 'Web 工具', '对话插画'])
  await picker.getByRole('button', { name: '添加文件工具', exact: true }).click()
  await expect(page.getByRole('heading', { name: '配置：文件工具', exact: true })).toBeFocused()
  await returnModules.click()
  await expect(page.getByRole('button', { name: '另存为预设', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('status')).toContainText('已有会话需手动纳入新增模块')
  await page.getByRole('button', { name: '调整顺序', exact: true }).click()
  await page.getByTestId('module-instance').last().getByRole('button', { name: '上移实例', exact: true }).click()
  await page.getByRole('button', { name: '完成调序', exact: true }).click()
  const fileToolsSwitch = dialog.getByRole('switch', { name: '默认启用：文件工具', exact: true })
  await fileToolsSwitch.click()
  await expect(fileToolsSwitch).not.toBeChecked()
  await character.click()
  await dialog.locator('summary').filter({ hasText: /^开场白/ }).click()
  const opening = page.getByRole('textbox', { name: '开场白（可留空）', exact: true })
  await opening.fill('{{unknown}}')
  await returnModules.click()
  await expect(page.getByTestId('module-instance').first()).toContainText('模板有问题')
  await character.click()
  await expect(opening).toHaveValue('{{unknown}}')
  await opening.fill('你好，今天想聊些什么？')
  await modules.press('ArrowLeft')
  const appearance = dialog.getByRole('tab', { name: '外观', exact: true })
  await expect(appearance).toBeFocused()
  await appearance.press('ArrowLeft')
  await expect(basic).toBeFocused()
  const basicPanel = dialog.getByRole('tabpanel', { name: /^基本信息/ })
  const nameBox = basicPanel.getByRole('textbox', { name: '实体名称', exact: true })
  await expect(basicPanel).toBeVisible()
  await expect(dialog.getByRole('button', { name: '返回模块', exact: true })).toHaveCount(0)
  await nameBox.fill('   ')
  await basic.press('ArrowDown')
  await appearance.press('ArrowDown')
  await expect(modules).toBeFocused()
  await expect(opening).toHaveValue('你好，今天想聊些什么？')
  await saveEntity.click()
  await expect(basic).toHaveAttribute('aria-selected', 'true')
  await expect(basic).toHaveAccessibleName('基本信息 请检查')
  await expect(nameBox).toBeFocused()
  await expect(nameBox).toHaveAccessibleDescription('请输入实体名称。')
  await expect(nameBox).toHaveAttribute('aria-invalid', 'true')
  expect((await load()).entities.some((entity) => entity.name === '预设验收实体')).toBe(true)
  await nameBox.fill('更新后的实体')
  await expect(nameBox).not.toHaveAttribute('aria-invalid')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(480)
  for (const label of ['基本信息', '模块装配']) {
    await dialog.getByRole('button', { name: '设置分类' }).click()
    await dialog.getByRole('tab', { name: label }).click()
    await expect(saveEntity).toBeInViewport({ ratio: 1 })
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await captureWindow(app, test.info().outputPath(`entity-${label}-480.png`))
  }
  await returnModules.click()
  await expect(character).toBeFocused()
  await expect(fileToolsSwitch).not.toBeChecked()
  await captureWindow(app, test.info().outputPath('entity-module-list-480.png'))
  await saveEntity.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const saved = (await load()).entities.find((item) => item.name === '更新后的实体')!
  expect(saved.instances.find((item) => item.moduleId === 'file-tools')?.enabled).toBe(false)
})

test('预设库支持按模块搜索、空搜索态与确认删除，新建实体支持预设卡片、人设提示与全局快捷管理', async () => {
  await configureRpOpening(page)
  await page.reload()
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
  await expect(library.getByTestId('preset-item')).toHaveCount(8)
  await expect(library.getByRole('button', { name: '列表视图' })).toHaveAttribute('aria-pressed', 'true')
  await library.getByRole('button', { name: '卡片视图' }).click()
  const boxes = await Promise.all([0, 1].map((index) => library.getByTestId('preset-item').nth(index).boundingBox()))
  expect(boxes[0] && boxes[1] ? Math.abs(boxes[0].height - boxes[1].height) : Infinity).toBeLessThanOrEqual(1)
  const assistantCard = library.getByTestId('preset-item').filter({ hasText: '基础助手' })
  await assistantCard.getByRole('button', { name: '删除预设：基础助手', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除预设？' }).press('Escape')
  await expect(library.getByTestId('preset-item')).toHaveCount(8)
  await assistantCard.getByRole('button', { name: '复制预设：基础助手', exact: true }).click()
  await expect(library.getByTestId('preset-item')).toHaveCount(9)
  await library.getByTestId('preset-item').filter({ hasText: '基础助手 副本' }).getByRole('button', { name: '删除预设：基础助手 副本', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除预设？', exact: true }).getByRole('button', { name: '删除预设', exact: true }).click()
  await expect(library.getByTestId('preset-item')).toHaveCount(8)
  await library.press('Escape')
  await expect(library).toHaveCount(0)

  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  const createDialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  const nameInput = createDialog.getByLabel('实体名称', { exact: true })
  await expect(nameInput).toBeFocused()
  await nameInput.fill('旅行伙伴')
  const blankCard = createDialog.locator('[role="radio"][data-preset-id=""]')
  await blankCard.focus()
  await page.keyboard.press('ArrowRight')
  await expect(createDialog.getByRole('radio', { name: /从文件导入/ })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(createDialog.locator('[role="radio"][data-preset-id="assistant"]')).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(createDialog.locator('[role="radio"][data-preset-id="rp"]')).toHaveAttribute('aria-checked', 'true')
  await expect(createDialog.getByTestId('create-preset-preview')).toContainText('4 个初始模块')
  const personaSelect = createDialog.getByLabel('首个会话用户人设', { exact: true })
  const createButton = createDialog.getByRole('button', { name: '创建实体与会话', exact: true })
  await personaSelect.selectOption('')
  await expect(createButton).toBeDisabled({ timeout: 2000 })
  await expect(personaSelect).toHaveAccessibleDescription('此预设的开场白需要用户称呼。请选择一份填写了称呼的用户人设。')
  await createDialog.getByRole('button', { name: '去选择用户人设', exact: true }).click()
  await expect(personaSelect).toBeFocused()
  await nameInput.press('Enter')
  await expect(createDialog).toBeVisible()
  expect((await load()).entities.some((entity) => entity.name === '旅行伙伴')).toBe(false)
  await blankCard.click()
  await expect(createButton).toBeEnabled()
  await createDialog.locator('[role="radio"][data-preset-id="rp"]').click()
  await expect(createButton).toBeDisabled()
  await createDialog.getByRole('button', { name: '管理人设', exact: true }).click()
  const globalDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await globalDialog.getByRole('button', { name: '返回新建实体', exact: true }).click()
  await expect(nameInput).toHaveValue('旅行伙伴')
  await createDialog.getByRole('button', { name: '管理人设', exact: true }).click()
  await globalDialog.getByRole('button', { name: '添加用户人设', exact: true }).click()
  await globalDialog.getByLabel('用户称呼', { exact: true }).fill('阿明')
  await globalDialog.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(createDialog).toBeVisible()
  await expect(nameInput).toHaveValue('旅行伙伴')
  await expect(createDialog.locator('[role="radio"][data-preset-id="rp"]')).toHaveAttribute('aria-checked', 'true')
  const addedPersona = (await load()).global.personas.find((item) => item.name === '阿明')!
  await personaSelect.selectOption(addedPersona.id)
  await expect(createButton).toBeEnabled()
  await expect(personaSelect).not.toHaveAttribute('aria-describedby')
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
    const textRef = state.modules.find((m) => m.moduleId === 'context-text')!
    const fileTools = state.modules.find((m) => m.moduleId === 'file-tools')!
    const heavyModules: GlobalPreset['modules'] = Array.from({ length: 13 }, (_, index) => ({
      templateId: crypto.randomUUID(),
      moduleId: textRef.moduleId,
      name: `资料模块 ${index + 1}`,
      configVersion: textRef.configVersion,
      enabled: index % 4 !== 0,
      config: { ...textRef.starts!.find((start) => start.name === '文本资料')!.config, text: `内容 ${index + 1}` },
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
  const entitySearch = nav.getByRole('searchbox', { name: '筛选实体或会话', exact: true })
  await expect(entitySearch).toBeVisible()
  await entitySearch.fill('目标实体')
  await expect(nav.locator('.entity-group')).toHaveCount(1)
  await expect(nav.getByRole('button', { name: '多模块目标实体', exact: true })).toBeVisible()
  await entitySearch.fill('完全匹配不到的实体')
  await expect(nav.getByText('没有匹配的实体或会话。', { exact: false })).toBeVisible()
  await nav.getByRole('button', { name: '清空筛选', exact: true }).click()
  await expect(nav.locator('.entity-group')).toHaveCount(10)

  // 2. 预设库多预设与多模块：卡片截断、含工具筛选、切换列表视图
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  const library = page.getByRole('dialog', { name: '管理全局预设', exact: true })
  const heavyCard = library.getByTestId('preset-item').filter({ hasText: '大型多模块预设' })
  await expect(heavyCard).toContainText('+10 个')
  await library.getByRole('button', { name: '含工具', exact: true }).click()
  await expect(heavyCard).toBeVisible()
  await expect(library.getByTestId('preset-item').filter({ hasText: '工作助手' })).toHaveCount(1)
  await expect(library.getByTestId('preset-item').filter({ hasText: '基础助手' })).toHaveCount(0)
  await library.getByRole('button', { name: '全部', exact: true }).click()
  await library.getByRole('button', { name: '列表视图', exact: true }).click()
  await expect(library.locator('.preset-library-list')).toBeVisible()
  await expect(library.getByTestId('preset-item')).toHaveCount(24)
  await captureWindow(app, test.info().outputPath('preset-library-list-view.png'))
  await library.press('Escape')

  // 3. 新建实体双栏：无外层滚动打架、选 14 模块预设不挤出名称/模型表单、支持展开收起与筛选提示
  await nav.getByRole('button', { name: '新建实体', exact: true }).click()
  const createDialog = page.getByRole('dialog', { name: '新建实体', exact: true })
  const presetFilter = createDialog.getByRole('searchbox', { name: '筛选预设', exact: true })
  await expect(presetFilter).toBeVisible()
  await createDialog.getByRole('radio', { name: /大型多模块预设/ }).click()
  const preview = createDialog.getByTestId('create-preset-preview')
  await expect(preview).toContainText('14 个初始模块')
  const moduleSummary = preview.locator('summary')
  await expect(preview).not.toHaveAttribute('open')
  await expect(createDialog.getByLabel('实体名称', { exact: true })).toBeInViewport()
  await expect(createDialog.getByLabel('首个会话使用模型', { exact: true })).toBeInViewport()
  await captureWindow(app, test.info().outputPath('create-entity-many-presets.png'))
  await moduleSummary.press('Enter')
  await expect(preview).toHaveAttribute('open')
  await expect(preview.locator('.preset-module-tag')).toHaveCount(14)
  await moduleSummary.press('Enter')
  await expect(preview).not.toHaveAttribute('open')
  await presetFilter.fill('批量预设 15')
  await expect(createDialog).toContainText('当前已选：大型多模块预设（已筛选隐藏）')
  await createDialog.getByRole('button', { name: '显示全部', exact: true }).click()
  await createDialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(createDialog).toHaveCount(0)

  // 4. 模块详情返回后保留列表的筛选条件、滚动位置和键盘焦点。
  await openEntityModules(page, '多模块目标实体')
  const moduleFilter = page.getByRole('searchbox', { name: '筛选已装配模块', exact: true })
  await expect(moduleFilter).toBeVisible()
  const assembly = page.getByRole('region', { name: '模块装配', exact: true })
  const last = assembly.getByRole('button', { name: '配置资料模块 13', exact: true })
  await last.scrollIntoViewIfNeeded()
  const position = await assembly.evaluate(el => el.scrollTop)
  expect(position).toBeGreaterThan(0)
  await last.press('Enter')
  await expect(page.getByRole('textbox', { name: '正文', exact: true })).toHaveValue('内容 13')
  const back = page.getByRole('button', { name: '返回模块列表' })
  await back.press('Enter')
  await expect(last).toBeFocused()
  expect(await assembly.evaluate(el => el.scrollTop)).toBe(position)
  await moduleFilter.fill('资料模块 13')
  await last.click()
  await back.click()
  await expect(moduleFilter).toHaveValue('资料模块 13')
  await expect(page.getByTestId('module-instance')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '调整顺序', exact: true })).toBeDisabled()
  await moduleFilter.fill('')
  await expect(page.getByTestId('module-instance')).toHaveCount(14)
  await expect(page.getByRole('button', { name: '调整顺序', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
})

test('v7 升级初始化预设库与内置向导，旧实体、会话、配置和覆盖原样保留', async () => {
  const state = await start('rp'), session = state.session!, entity = state.currentEntity!
  await command({ type: 'variable.save', sessionId: session.id, version: session.version, instanceId: entity.instances[0].instanceId, name: 'char', value: '保留覆盖' })
  const before = await load(session.id)
  await app.close(); database('v7'); await rm(catalogPath()); await launch()
  const after = await load(session.id)
  expect(after.entities.filter(item => item.id !== after.guideEntityId)).toEqual(before.entities)
  expect(after.entities.find(item => item.id === after.guideEntityId)?.name).toBe('ChatsuPi 向导')
  expect(after.sessions).toEqual(before.sessions); expect(after.session).toEqual(before.session); expect(after.global).toEqual(before.global)
  expect(after.presets.map(item => item.id)).toEqual(before.presets.map(item => item.id))
})
test('配置发布中断后重启恢复预设，不重复初始化示例', async () => {
  const library = await readCatalog(); library.presets = []; library.revision++
  await app.close()
  await writeFile(join(profile, 'pending-presets.json'), JSON.stringify(library))
  database('publish'); await launch()
  expect((await load()).presets).toEqual([]); expect(await readCatalog()).toEqual(library)
})
test('RP 预设分开提示开场白的创建条件和字段错误，正常预览按需展开', async () => {
  await configureRpOpening(page)
  await page.reload()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByTestId('preset-item').filter({ hasText: '1v1 RP' }).click()
  await expect(page.getByRole('heading', { name: '编辑全局预设：1v1 RP' })).toBeVisible()
  const character = page.getByRole('button', { name: '配置角色设定', exact: true })
  await expect(character).toHaveAccessibleDescription('创建时需要用户人设')
  await character.click()
  const opening = page.getByRole('textbox', { name: '开场白（可留空）', exact: true })
  await expect(opening).toHaveAccessibleDescription('创建时需要选择带名称的用户人设。 当前没有可用于预览的全局默认人设。')
  await opening.fill('{{user}}，{{unknown}}，早上好。')
  await expect(opening).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByTestId('template-error')).toContainText('未知模板变量 {{unknown}}')
  await page.getByRole('button', { name: '返回模块列表' }).click()
  await expect(character).toHaveAccessibleDescription(/模板有问题/)
  await character.click()
  const validOpening = String.raw`{{char}}对\{{user}}说：“早上好。”` + '\n故事开始了。'.repeat(200)
  await opening.fill(validOpening)
  await expect(page.getByTestId('template-error')).toHaveCount(0)
  await expect(opening).not.toHaveAttribute('aria-describedby')
  const preview = page.getByTestId('template-preview').last()
  await expect(preview).toBeHidden()
  await page.getByText('模板预览', { exact: true }).click()
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('测试角色对{{user}}说：“早上好。”')
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('button', { name: '添加文本资料', exact: true }).click()
  await page.getByRole('textbox', { name: '正文', exact: true }).fill('补充背景')
  await page.getByRole('button', { name: '返回模块列表' }).click()
  await page.getByRole('button', { name: '调整顺序' }).click()
  await page.getByTestId('module-instance').last().getByRole('button', { name: '上移实例' }).click()
  await page.getByRole('button', { name: '完成调序' }).click()
  await captureWindow(app, test.info().outputPath('preset-rp-editor.png'))
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  const saved = (await load()).presets.find((preset) => preset.id === 'rp')!
  expect(saved.modules[0].config.opening).toBe(validOpening)
  expect(saved.modules.at(-2)?.config.text).toBe('补充背景')
})

test('预设编辑标签支持键盘和来回切换，名称为空时定位到字段', async () => {
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '编辑预设：1v1 RP', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^编辑全局预设：/ })
  const modules = editor.getByRole('tab', { name: '模块装配', exact: true })
  const basic = editor.getByRole('tab', { name: '基本信息', exact: true })
  const name = editor.getByRole('textbox', { name: '预设名称', exact: true })
  const description = editor.getByRole('textbox', { name: '预设说明', exact: true })
  const instance = editor.getByRole('textbox', { name: '实例名称', exact: true })
  const savePreset = editor.getByRole('button', { name: '保存预设', exact: true })
  await expect(editor.getByRole('tab')).toHaveText(['基本信息', '模块装配'])
  await expect(modules).toHaveAttribute('aria-selected', 'true')
  await editor.getByRole('button', { name: '配置用户人设', exact: true }).click()
  await captureWindow(app, test.info().outputPath('preset-tabs-modules.png'))
  const rename = editor.getByRole('button', { name: '修改实例名称', exact: true })
  await rename.press('Enter')
  await instance.fill('临时改名')
  await instance.press('Escape')
  await expect(rename).toBeFocused()
  await expect(rename).toHaveText('用户人设')
  await rename.press('Enter')
  await instance.fill('备用人设')
  await instance.press('Enter')
  await expect(rename).toBeFocused()
  await modules.press('ArrowLeft')
  await expect(basic).toBeFocused()
  await expect(editor.getByRole('tabpanel', { name: '基本信息', exact: true })).toBeVisible()
  await expect(editor.getByRole('button', { name: '添加模块', exact: true })).toHaveCount(0)
  await expect(editor.getByRole('button', { name: '返回预设列表', exact: true })).toBeVisible()
  await expect(editor.getByRole('button', { name: '返回模块', exact: true })).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('preset-tabs-basic.png'))
  await name.fill('   ')
  await description.fill('修改后的预设说明')
  await basic.press('End')
  await expect(modules).toBeFocused()
  await expect(rename).toHaveText('备用人设')
  await savePreset.click()
  await expect(basic).toHaveAttribute('aria-selected', 'true')
  await expect(basic).toContainText('缺少名称')
  await expect(basic).toHaveAccessibleDescription('请输入预设名称。')
  await expect(name).toBeFocused()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(description).toHaveValue('修改后的预设说明')
  await expect((await load()).presets.find((preset) => preset.id === 'rp')?.name).toBe('1v1 RP')
  await modules.click()
  await expect(basic).toHaveAccessibleDescription('请输入预设名称。')
  await modules.press('Home')
  await expect(basic).toBeFocused()
  await name.fill('调整后的 RP')
  await expect(basic).not.toContainText('缺少名称')
  await expect(name).not.toHaveAttribute('aria-invalid')
  await savePreset.click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  const saved = (await load()).presets.find((preset) => preset.id === 'rp')!
  expect(saved).toMatchObject({ name: '调整后的 RP', description: '修改后的预设说明' })
  expect(saved.modules.map((item) => item.name)).toContain('备用人设')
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
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  const results = picker.getByRole('region', { name: '模块搜索结果', exact: true })
  const tools = picker.getByRole('button', { name: '工具', exact: true })
  const search = picker.getByRole('searchbox', { name: '搜索模块' })
  const last = results.getByTestId('module-catalog-item').last().getByRole('button', { name: /^添加/ })
  await expect(last).not.toBeInViewport()
  await results.press('End')
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(search).toBeInViewport({ ratio: 1 })
  await expect(tools).toBeInViewport({ ratio: 1 })
  await expect(picker.getByRole('button', { name: '返回模块装配' })).toBeInViewport({ ratio: 1 })
  await tools.click()
  await expect(results.getByTestId('module-catalog-item').first().getByRole('button', { name: /^添加/ })).toBeInViewport({ ratio: 1 })
  await search.fill('文件工具')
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
  await page.getByRole('textbox', { name: '预设名称', exact: true }).fill('A'.repeat(120))
  await expect(page.getByRole('tab', { name: '基本信息', exact: true })).toBeInViewport({ ratio: 1 })
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
  const addModule = page.getByRole('button', { name: '添加模块', exact: true })
  await addModule.click()
  await page.getByRole('button', { name: '添加通用指令' }).click()
  await page.getByRole('button', { name: '修改实例名称', exact: true }).click()
  await page.getByLabel('实例名称').fill('B'.repeat(120))
  await page.getByLabel('正文').fill('长指令正文。\n'.repeat(200))
  await expect(addModule).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: '返回预设列表', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: '保存预设', exact: true })).toBeInViewport({ ratio: 1 })
  const editor = page.getByRole('dialog', { name: /^新建全局预设：/ })
  const overflow = await editor.evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('preset-editor-narrow.png'))
  await page.getByRole('button', { name: '返回模块列表' }).click()
  await expect(page.getByRole('switch', { name: `默认启用：${'B'.repeat(120)}`, exact: true })).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  const library = page.getByRole('dialog', { name: '管理全局预设', exact: true })
  await expect(library).toBeVisible()
  expect(await library.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  expect(await library.getByRole('region', { name: '预设列表', exact: true }).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await captureWindow(app, test.info().outputPath('preset-narrow.png'))
})

test('初始化后文件意外缺失明确报错，不静默重建模板', async () => {
  const original = await readFile(catalogPath(), 'utf8')
  await rm(catalogPath())
  await expect(load()).rejects.toThrow('预设库缺失')
  await writeFile(catalogPath(), '{malformed')
  await expect(load()).rejects.toThrow()
  await writeFile(catalogPath(), original)
  expect((await load()).presets).toEqual(JSON.parse(original).presets)
})

test('上下文文本从历史内指令起步，可在同一实例切换角色、深度和字面模式', async () => {
  await start('assistant'); await page.reload(); await openEntityModules(page, '预设验收实体')
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索模块' }).fill('历史内指令')
  const row = page.getByTestId('module-catalog-item')
  await expect(row).toHaveCount(1); await expect(row).toContainText('上下文文本')
  await captureWindow(app, test.info().outputPath('context-text-starts.png'))
  await row.getByRole('button', { name: '添加历史内指令' }).click()
  const role = page.getByRole('combobox', { name: '消息角色', exact: true }), position = page.getByRole('combobox', { name: '历史位置', exact: true })
  const depth = page.getByLabel('历史深度', { exact: true }), expand = page.getByLabel('展开模板', { exact: true })
  await expect(role).toBeHidden()
  await expect(page.getByLabel('正文', { exact: true })).toBeInViewport()
  const context = page.locator('summary').filter({ hasText: '上下文设置' })
  await expect(context).toContainText('用户 · 历史之后 · 展开模板')
  await context.press('Enter')
  await expect(role).toHaveValue('user'); await expect(position).toHaveValue('end'); await expect(expand).toBeChecked()
  await role.selectOption('assistant'); await position.selectOption('depth'); await depth.fill('2')
  await role.selectOption('system'); await expect(position).toBeHidden(); await expect(depth).toBeHidden()
  await role.selectOption('assistant'); await expect(depth).toHaveValue('2')
  const body = page.getByRole('textbox', { name: '正文', exact: true })
  await body.fill('{{不支持::参数}}')
  await expect(page.getByTestId('template-error')).toBeVisible()
  await body.fill('{{unknown}}')
  const macro = page.getByText('在会话右上角「更多 → 自定义宏」中填写：unknown。')
  await expect(macro).toBeVisible()
  await expand.uncheck()
  await expect(macro).toBeHidden()
  await expect(context).toContainText('助手 · 按历史深度 · 2 · 普通文本')
  await captureWindow(app, test.info().outputPath('context-text-form.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  const entity = (await load()).entities.find(item => item.name === '预设验收实体')!
  expect(entity.instances).toHaveLength(3)
  expect(entity.instances[2]).toMatchObject({ moduleId: 'context-text', config: { text: '{{unknown}}', role: 'assistant', position: 'depth', depth: 2, template: false } })
  const created = await command({ type: 'session.create', entityId: entity.id, title: '字面深度提示' })
  if (created.kind !== 'session') throw new Error('未创建会话')
  const preview = (await load(created.id)).preview
  expect(preview?.ok && preview.value.messages).toContainEqual({ role: 'assistant', content: '[历史内注入：历史内指令 · 正文]\n{{unknown}}\n[/历史内注入]' })
})

test('数据表：窄屏粘贴先核对字段，保留带前导零的编号，试用按全部记录计数', async () => {
  await start(); await page.reload()
  await openEntityModules(page, '预设验收实体')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 620))
  await page.setViewportSize({ width: 480, height: 620 })
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索模块' }).fill('数据表')
  await page.getByRole('button', { name: '添加空白数据表' }).click()
  await page.locator('summary').filter({hasText:'从表格粘贴'}).press('Enter')
  await page.getByLabel('带表头的样例').fill('编号\t数量\n001\t2\n002\t5')
  await page.getByRole('button', { name: '识别字段' }).press('Enter')
  await expect(page.getByText('编号（文本）、数量（整数）')).toBeVisible()
  await page.getByRole('button', { name: '使用字段和 2 条初始记录' }).press('Enter')
  await page.locator('summary').filter({hasText:'本机试用'}).press('Enter')
  await page.getByRole('button',{name:'查看结果',exact:true}).press('Enter')
  const count = page.getByText('记录数：2',{exact:true})
  await count.scrollIntoViewIfNeeded(); await expect(count).toBeInViewport()
  await expect(page.getByText(/编号：001 · 数量：2/)).toBeVisible()
  await captureWindow(app,test.info().outputPath('table-sample.png'))
})

test('数据表：成员面板按实例选择场景记录，预览与窄屏会话只显示所选列', async () => {
  const state = await load(), styleId = randomUUID(), name = '委托公示'
  const html = '<panel-content slot="jobs" type="rows" label="在办委托"><panel-value></panel-value></panel-content>'
  await command({ type: 'global.save', config: { ...state.global, appearance: { theme: 'light', background: null },
    statusPanels: [{ id: randomUUID(), fields: [], styles: [{ id: styleId, name, html }] }] } })
  const host = await command({ type: 'entity.create', name: '经办人', presetId: null })
  if (host.kind !== 'entity') throw new Error('未创建经办人')
  const make = (moduleId: string, name: string, config: Record<string, unknown>) => ({ instanceId: randomUUID(), name, moduleId, enabled: true,
    configVersion: state.modules.find(m => m.moduleId === moduleId)!.configVersion, config })
  const entity = (await load()).entities.find(e => e.id === host.id)!
  await command({ type: 'entity.save', ...entity, instances: [make('status-panel', name, { styleId, update: { mode: 'tool' } })], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const columns = ['唯一委托编号', '受理营业区域', '任务公开简报', '截止经营日', '实际交接地点', '内部单价']
  const fields = columns.map((name, i) => ({ name, id: `c${i}`, kind: 'text' }))
  const initial = ['巡查', '护送'].map((c2, i) => ({ c0: '1-' + i, c1: '码头', c2, c3: '第 7 天', c4: '办公室', c5: '机密报价' }))
  const table = make('data-table', '公共委托簿', { scope: 'scene', fields, initial, actions: [], views: [
    { id: 'brief', name: '面板摘要', kind: 'rows', fields: fields.slice(0, 5).map(f => f.id), order: 'c0', where: [], limit: 1, publish: true, model: false },
    { id: 'restricted', name: '未向经办人开放', kind: 'rows', fields: ['c5'], where: [], members: [], publish: true, model: false },
  ] })
  await command({ type: 'scene.create', name: '委托中心', background: '', memberIds: [host.id], options: { instances: [table] } })
  await page.reload()
  await page.getByRole('button', { name: '委托中心', exact: true }).click()
  await page.getByRole('region', { name: '场景主页' }).getByRole('button', { name: /经办人/ }).click()
  await page.getByRole('button', { name: '单独配置成员模块' }).click()
  await page.getByRole('button', { name: '配置委托公示', exact: true }).click()
  const picker = page.getByRole('combobox', { name: /在办委托 · 记录表格/ })
  await expect(picker.locator('option')).toHaveText(['未绑定', '场景 · 公共委托簿 · 面板摘要'])
  await picker.selectOption({ label: '场景 · 公共委托簿 · 面板摘要' })
  await page.getByText('预览绑定结果', { exact: true }).press('Enter')
  const preview = page.frameLocator('iframe[title="实体内容预览"]').getByRole('table')
  await expect(preview).toContainText('巡查')
  await expect(preview).not.toContainText('机密报价')
  await preview.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('scene-table-preview.png'))
  await page.getByRole('button', { name: '保存场景', exact: true }).press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const scene = (await load()).scenes.find(s => s.name === '委托中心')!
  await command({ type: 'scene.session', sceneId: scene.id, title: '核对委托' })
  await page.reload(); await openSession(page, '核对委托')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 620))
  await page.setViewportSize({ width: 480, height: 620 })
  const frame = page.frameLocator('iframe.status-style-frame')
  const grid = frame.getByRole('region', { name: '在办委托' })
  await expect(grid).toContainText('显示前 1 条，共 2 条')
  await expect(grid).not.toContainText('机密报价')
  await expect.poll(() => grid.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
  await grid.focus(); await grid.press('ArrowRight')
  await expect.poll(() => grid.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
  expect(await frame.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('scene-table-narrow.png'))
})

test('数据表：从模板配置到会话记录，窄屏键盘保存和归档不改初始值', async () => {
  const state = await start()
  const theme = async (theme: 'dark' | 'light') => {
    const background = theme === 'dark' ? await page.evaluate(() => {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#203844'; ctx.fillRect(0, 0, canvas.width, canvas.height)
      return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
    }) : null
    await command({ type: 'global.save', config: { ...(await load()).global, appearance: { theme, background } } })
    await page.reload()
  }
  await theme('light')
  await openEntityModules(page, '预设验收实体')
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索模块' }).fill('数据表')
  await page.getByRole('button', { name: '添加物品与背包' }).click()
  const fold = (name: string) => page.locator('summary').filter({ hasText: name }).first()
  await fold('初始记录').press('Enter')
  await page.getByRole('button', { name: '添加初始记录' }).click()
  await page.getByLabel('物品（必填）').fill('药水')
  await page.getByLabel('数量（必填）').fill('5')
  await captureWindow(app, test.info().outputPath('table-settings.png'))
  await fold('本机试用').press('Enter')
  await page.getByLabel('试用操作').selectOption({ label: '消耗物品' })
  await page.getByRole('button', {name:'试用并查看结果'}).press('Enter')
  await expect(page.getByText('库存总数：4',{exact:true})).toBeVisible()
  await fold('本机试用').press('Enter')
  await fold('操作与写入').press('Enter')
  await fold('消耗物品').press('Enter')
  await expect(page.getByRole('combobox', { name: '生效方式' })).toHaveValue('direct')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  const result = await command({ type: 'session.create', entityId: state.currentEntity!.id, title: '背包记录' })
  if (result.kind !== 'session') throw new Error('未创建会话')
  await theme('dark')
  await openSession(page, '背包记录')
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await fold('数据表').press('Enter')
  await page.getByRole('button', { name: '管理记录', exact: true }).press('Enter')
  const editor = page.getByRole('dialog', { name: '物品与背包', exact: true })
  await expect(editor).toHaveAttribute('data-theme', 'dark')
  const qty = editor.getByLabel('数量（必填）')
  await expect(qty).toHaveValue('5')
  await expect(editor).toHaveCSS('opacity','1')
  await captureWindow(app, test.info().outputPath('table-records.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 620))
  await page.setViewportSize({ width: 480, height: 620 })
  await qty.fill('-1'); await expect(editor.getByRole('alert')).toContainText('不能小于')
  await expect(editor.getByRole('button', { name: '保存记录' })).toBeDisabled()
  await qty.fill('3'); await qty.press('Control+s')
  await expect(editor.getByRole('status')).toHaveText('记录已保存。')
  await expect(qty).toHaveValue('3')
  await expect.poll(() => editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await qty.focus()
  await qty.scrollIntoViewIfNeeded()
  await expect(qty).toBeInViewport()
  await captureWindow(app, test.info().outputPath('table-narrow.png'))
  await editor.getByRole('button', { name: '归档记录' }).press('Enter')
  await expect(editor.getByRole('status')).toContainText('已归档')
  await editor.getByLabel('已归档', { exact: true }).check()
  await expect(qty).toHaveValue('3')
  await page.keyboard.press('Escape'); await expect(editor).toHaveCount(0)
  expect((await load(result.id)).currentEntity!.instances[0].config.initial).toEqual([{ name: '药水', quantity: 5 }])
})

test('读取旧静态文本只转换配置，保存后原实例、模板与会话覆盖保持关联', async () => {
  const library = await readCatalog(), preset = library.presets[0]
  preset.modules.forEach((item, index) => { item.moduleId = index ? 'text-reference' : 'instructions'; item.config = { text: index ? '{{unknown}}' : '规则' } })
  preset.modules.push({ ...preset.modules[0], templateId: randomUUID(), moduleId: 'history-instruction', name: '提醒', config: { text: '结语', role: 'assistant', position: 'depth', depth: 0 } })
  await writeFile(catalogPath(), JSON.stringify(library))
  const state = await start(preset.id), entity = state.currentEntity!, session = state.session!, entry = session.context.entries[1]
  const messages = state.preview?.ok && state.preview.value.messages
  expect(messages).toEqual([{ role: 'system', content: '规则' }, { role: 'user', content: '[历史内注入：参考资料 · 资料正文]\n{{unknown}}\n[/历史内注入]' }, { role: 'assistant', content: '[历史内注入：提醒 · 指令正文]\n结语\n[/历史内注入]' }])
  await command({ type: 'entry.save', sessionId: session.id, version: session.version, entryId: entry.id, override: '', enabled: false, mode: { kind: 'system' }, template: true })
  const before = (await load(session.id)).session!.context
  await app.close()
  const path = join(profile, 'config', 'entities', `${entity.id}.json`)
  const old = { ...entity, instances: entity.instances.map((item, i) => ({ ...item, moduleId: preset.modules[i].moduleId, config: preset.modules[i].config })) }
  await writeFile(path, JSON.stringify(old)); await launch()
  const loaded = await load(session.id), migrated = loaded.presets.find((item) => item.id === preset.id)!
  expect(await readCatalog()).toEqual(library); expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(old)
  expect(loaded.currentEntity).toEqual(entity); expect(loaded.session!.context).toEqual(before)
  expect(migrated.modules.map((item) => item.templateId)).toEqual(preset.modules.map((item) => item.templateId))
  await save(migrated); await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect(JSON.parse(await readFile(path, 'utf8')).instances).toEqual(entity.instances)
  expect((await readCatalog()).presets[0].modules).toEqual(migrated.modules)
  expect((await load(session.id)).session!.context).toEqual(before)
})
