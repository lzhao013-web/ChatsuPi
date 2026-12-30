import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import { statusPanelSchema, type StatusChanges, type StatusPanel } from '@chatsupi/core/status-panel'
import { configureModel } from './fixtures/global-config'
import { openEntityModules } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'
import { captureWindow } from './fixtures/capture-window'
import { audio } from './fixtures/speech-audio'

interface ModelRequest { model: string; messages: { role: string; content: string }[]; tools?: { function: { name: string; parameters: { properties: Record<string, unknown> } } }[]; response_format?: { type: string } }
let app: ElectronApplication, page: Page, profile: string, sessionId: string, entityId: string
let server: ReturnType<typeof createServer>
let requests: ModelRequest[], changes: (StatusChanges[number] | { field: string; delta: number })[]
let drafts: unknown[]
let placements: unknown[] | undefined, mainUpdate = false, holdAfterUpdate = false
let declaredActions: unknown[] | undefined, updates: unknown[] | undefined
let reply: string, thinking: string, finalized: string | undefined
let holdSettlement = false, holdDesign = false, holdMain = false
let settlementError: string | undefined
let release: (() => void) | undefined
const load = () => inspectChat(page, sessionId)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const target = async () => ({ sessionId, version: (await load()).session!.version })
const packet = (delta: object, finish_reason: string) => `data: ${JSON.stringify({ id: 'status', object: 'chat.completion.chunk', model: 'status-model', choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason }] })}\n\ndata: [DONE]\n\n`
const current = async () => (await load()).statusPanel?.current?.state
const settle = () => expect.poll(current).toBe('applied')
const sample: StatusPanel = {
  fields: [
    { id: 'hp', kind: 'number', label: '体力', min: 0, max: 100, initial: 72, model: true },
    { id: 'objective', kind: 'text', label: '任务', initial: '在灰港码头与向导会合', model: true },
    { id: 'scene', kind: 'choice', label: '场景', choices: ['日常', '战斗'], initial: '日常', model: true },
  ],
  html: `<header>港口仪表</header>
<section class="harbor-log">
  <details><summary>装备与随身物品</summary><p>木箱与行囊</p></details>
  <p class="alert-flag" data-when='{"field":"scene","op":"eq","value":"战斗"}'>战斗警戒</p>
  <panel-field view="meter" ref="hp"></panel-field><panel-field ref="objective"></panel-field>
  <panel-actions source="fixed"></panel-actions><panel-actions source="reply"></panel-actions>
</section>`,
}
async function openLibrary() {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置' })
  await settings.getByRole('button', { name: '状态面板库', exact: true }).click()
  return settings
}
async function chooseStyle(name: string) {
  await openEntityModules(page, '面板实体')
  const settings = page.getByRole('dialog', { name: '实体设置' })
  await settings.getByRole('button', { name: '配置状态面板', exact: true }).click()
  await settings.getByLabel('使用状态面板').selectOption({ label: name })
  await settings.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(settings).not.toBeVisible()
}

async function openInitialStatus(name: string) {
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByText('模块参与', { exact: true }).click()
  await page.getByText(`初始状态 · ${name}`, { exact: true }).click()
  return page.getByRole('complementary', { name: '会话上下文' })
}

async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [resolve('apps/desktop')], env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}

test.beforeEach(async () => {
  mainUpdate = false; holdAfterUpdate = false; holdMain = false; placements = undefined; updates = undefined; settlementError = undefined
  requests = []; changes = []; drafts = []; declaredActions = undefined; reply = '她赶到了栈桥。'; thinking = ''; finalized = undefined; holdSettlement = false; holdDesign = false; release = undefined
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-status-panel-'))
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body: ModelRequest = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(body)
    const tools = body.tools?.map((item) => item.function.name)
    const designing = body.messages.some((message) => message.role === 'system' && message.content.includes('状态面板设计器'))
    const updating = tools?.includes('update_panel') && (mainUpdate || body.messages.some(message => message.role === 'system' && message.content.includes('只调用一次 update_panel')))
    if ((designing && holdDesign) || (updating && holdSettlement) || (holdAfterUpdate && body.messages.at(-1)?.role === 'tool')) {
      await new Promise<void>((done) => { release = done; response.once('close', done) })
    }
    if (response.destroyed) return
    if (updating && settlementError) {
      response.writeHead(429, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: settlementError, type: 'rate_limit_error' } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (holdMain && !updating) {
      response.write(`data: ${JSON.stringify({ id: 'status', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: thinking }, finish_reason: null }] })}\n\n`)
      await new Promise<void>(done => { release = done; response.once('close', done) })
      if (response.destroyed) return
      if (holdMain) { response.destroy(); return }
    }
    if (updating) {
      const actions = declaredActions
      declaredActions = undefined
      const fields = !!body.tools?.find(tool => tool.function.name === 'update_panel')?.function.parameters.properties.changes
      response.end(packet({ ...(mainUpdate && { content: reply, reasoning_content: thinking || undefined }), tool_calls: [{ index: 0, id: 'panel-result', type: 'function', function: {
        name: 'update_panel', arguments: JSON.stringify({ ...(fields && { changes }), actions, placements, updates, ...(mainUpdate && { end_turn: !holdAfterUpdate }) }),
      } }] }, 'tool_calls'))
    } else if (designing) {
      response.end(packet({ content: JSON.stringify(drafts.shift()) }, 'stop'))
    } else if (finalized && body.messages.some((message) => message.role === 'system' && message.content.includes('按既定结果完成定稿'))) {
      response.end(packet({ content: JSON.stringify({ 定稿: finalized }) }, 'stop'))
    } else response.end(packet({ content: reply, ...(thinking ? { reasoning_content: thinking } : {}) }, 'stop'))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('模型测试端口不可用')
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'status-model', baseUrl: `http://127.0.0.1:${address.port}/v1`, authMode: 'none' }, maxTokens: 2048, temperature: null })
  const created = await command({ type: 'entity.create', name: '面板实体', presetId: null })
  if (created.kind !== 'entity') throw new Error('未创建实体')
  entityId = created.id
  const initial = await page.evaluate(() => window.chatsupiChat.load(null))
  const entity = initial.entities.find(({ id }) => id === entityId)!
  const module = initial.modules.find(({ moduleId }) => moduleId === 'status-panel')!
  const styleId = randomUUID()
  await command({ type: 'global.save', config: { ...initial.global, statusPanels: [{ id: randomUUID(), fields: sample.fields, styles: [{ id: styleId, html: sample.html, name: '港口面板' }] }] } })
  const character = initial.modules.find(({ moduleId }) => moduleId === 'character')!
  const rules = initial.modules.find(({ moduleId }) => moduleId === 'context-text')!
  entity.instances.push(
    { instanceId: randomUUID(), moduleId: module.moduleId, name: module.name, enabled: true, configVersion: module.configVersion, config: { styleId } },
    { instanceId: randomUUID(), moduleId: character.moduleId, name: character.name, enabled: true, configVersion: character.configVersion, config: { ...character.defaultConfig, name: '馆长', description: '专选角色描述 CHARACTER_MATERIAL', opening: 'OPENING_NOT_FOR_DESIGN' } },
    { instanceId: randomUUID(), moduleId: rules.moduleId, name: rules.name, enabled: true, configVersion: rules.configVersion, config: { ...rules.defaultConfig, text: 'OTHER_MODULE_NOT_FOR_DESIGN' } },
  )
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const createdSession = await command({ type: 'session.create', title: '面板会话', entityId })
  if (createdSession.kind !== 'session') throw new Error('未创建会话')
  sessionId = createdSession.id
  await page.reload(); await openSession(page, '面板会话')
})

test.afterEach(async () => {
  release?.(); await app?.close(); server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('实体保存拒绝越界的面板初始值，不改写修订号或会话预览', async () => {
  const before = await load(), entity = before.currentEntity!
  const panel = entity.instances.find(item => item.moduleId === 'status-panel')!
  const save = (hp: number) => command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [],
    instances: entity.instances.map(item => item === panel ? { ...panel, config: { ...panel.config, initialValues: { hp } } } : item) })
  await expect(save(101)).rejects.toThrow(/初始值：「体力」（hp）.*0 到 100.*101/)
  const rejected = await load()
  expect(rejected.currentEntity).toEqual(entity)
  expect(rejected.preview?.ok).toBe(true)
  expect(rejected.statusPanel?.values.hp).toBe(72)
  await save(100)
  expect((await load()).statusPanel?.values.hp).toBe(100)
})

test('多面板：同款独立装配，一次调用更新两块，切换只改变会话末尾的展示', async () => {
  const state = await load(), entity = state.currentEntity!
  const first = entity.instances.find(item => item.moduleId === 'status-panel')!
  first.name = '旅人属性'; first.config.update = { mode: 'tool' }
  const second = { ...first, name: '随行伙伴', instanceId: randomUUID(), config: { ...first.config, initialValues: { hp: 35 } } }
  entity.instances.push(second)
  state.global.chatPreferences.autoSessionTitle = false
  state.global.statusPanels![0].modelActions = ['chat.send']
  await command({ type: 'global.save', config: state.global })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'module.include', ...await target(), instanceId: second.instanceId })
  await page.reload(); await openSession(page, '面板会话')
  const dock = page.locator('#session-status')
  const picker = dock.getByRole('button', { name: /切换状态面板/ })
  const menu = dock.getByRole('menu', { name: '切换状态面板' })
  await expect(picker).toHaveText(first.name)
  const meter = dock.frameLocator('iframe').getByRole('meter', { name: '体力' })
  await picker.click()
  await expect(dock.getByRole('button', { name: '展开状态面板' })).toHaveAttribute('aria-expanded', 'false')
  await menu.getByRole('menuitemradio', { name: second.name }).click()
  await expect(meter).toHaveAttribute('aria-valuenow', '35')
  await expect(picker).toBeFocused()
  await picker.press('ArrowDown')
  await expect(menu.getByRole('menuitemradio', { name: second.name, checked: true })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu.getByRole('menuitemradio', { name: first.name })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(picker).toHaveText(first.name)
  await expect(meter).toHaveAttribute('aria-valuenow', '72')
  expect(requests).toHaveLength(0)
  mainUpdate = true
  updates = [{ panelId: first.instanceId, changes: [{ field: 'hp', delta: -4 }] }, { panelId: second.instanceId, changes: [{ field: 'hp', delta: 5 }] }]
  await command({ type: 'generate', ...await target() })
  await settle()
  const saved = await load()
  expect(saved.statusPanels?.map(p => p.values.hp)).toEqual([68, 40])
  expect(requests).toHaveLength(1)
  expect(requests[0].tools?.map(item => item.function.name)).toEqual(['update_panel'])
  expect(JSON.stringify(requests[0].messages)).toContain(first.instanceId)
  expect(JSON.stringify(requests[0].messages)).toContain(second.instanceId)
  await expect(page.locator('.message-column iframe.status-style-frame')).toHaveCount(1)
  await expect(meter).toHaveAttribute('aria-valuenow', '68')
  await picker.click()
  await menu.getByRole('menuitemradio', { name: second.name }).click()
  await expect(meter).toHaveAttribute('aria-valuenow', '40')
  await captureWindow(app, test.info().outputPath('multiple-panels.png'))
  const messageId = saved.statusPanels![0].current!.messageId
  const history = page.locator(`[data-message-id="${messageId}"]`)
  await history.getByRole('button', { name: /状态变化.*2 项/ }).click()
  await expect(history.getByRole('button', { name: '变化明细', exact: true })).toBeVisible()
  await expect(history.locator('.status-snapshot')).toHaveText([/旅人属性.*72.*68/, /随行伙伴.*35.*40/])
  await history.getByRole('button', { name: '随行伙伴快照' }).click()
  await expect(history.frameLocator('iframe').getByRole('meter')).toHaveAttribute('aria-valuenow', '40')
  await expect(history.frameLocator('iframe').getByRole('button', { name: '编辑当前状态' })).toHaveCount(0)
  const fork = await command({ type: 'session.fork', ...await target(), messageId })
  if (fork.kind !== 'session') throw new Error('未创建分叉')
  expect((await inspectChat(page, fork.id)).statusPanels?.map(p => p.values.hp)).toEqual([68, 40])
})

test('多面板：窄窗菜单可滚动，同名面板切换会话后仍显示当前选择', async () => {
  const state = await load(), entity = state.currentEntity!
  const first = entity.instances.find(i => i.instanceId === state.statusPanel!.instanceId)!
  const more = Array.from({ length: 12 }, (_, i) => ({ ...first, instanceId: randomUUID(), config: { ...first.config, initialValues: { hp: i + 1 } } }))
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, ...more], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'session.create', entityId, title: '多人行囊' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 690))
  await page.reload(); await openSession(page, '多人行囊')
  const dock = page.locator('#session-status'), picker = dock.getByRole('button', { name: /切换状态面板/ })
  const menu = dock.getByRole('menu', { name: '切换状态面板' })
  await expect(dock.getByText('1/13', { exact: true })).toBeVisible()
  await picker.press('Enter')
  await expect(menu.getByRole('menuitemradio', { name: '港口面板', exact: true })).toBeFocused()
  await page.keyboard.press('End')
  const end = menu.getByRole('menuitemradio', { name: '港口面板 #13' })
  await expect(end).toBeFocused()
  await expect(end).toBeInViewport({ ratio: 0.98 })
  expect(await menu.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await end.press('Enter')
  await expect(picker).toHaveText('港口面板 #13')
  await expect(dock.getByText('13/13', { exact: true })).toBeVisible()
  await expect(dock.frameLocator('iframe').getByRole('meter')).toHaveAttribute('aria-valuenow', '12')
  expect(await dock.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await openSession(page, '面板会话')
  await expect(picker).toHaveCount(0)
  await expect(dock.getByRole('button', { name: '展开状态面板' })).not.toContainText('1/1')
  await openSession(page, '多人行囊')
  await expect(picker).toHaveText('港口面板 #13')
  await expect(dock.getByText('13/13', { exact: true })).toBeVisible()
  await picker.press('Space')
  await expect(end).toHaveAttribute('aria-checked', 'true')
  await expect(end).toBeInViewport({ ratio: 0.98 })
  await end.press('Escape')
  await expect(picker).toBeFocused()
  expect(requests).toHaveLength(0)
})

test('多面板：升级旧结算后保留原回复版本，追加另一块面板不覆盖旧值', async () => {
  changes = [{ field: 'hp', value: 42 }]
  await command({ type: 'generate', ...await target() })
  await settle()
  const before = (await load()).statusPanel!
  await app.close()
  const db = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    db.exec(`ALTER TABLE status_turns RENAME TO turns;
      CREATE TABLE status_turns (run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE, data_json TEXT NOT NULL);
      INSERT INTO status_turns SELECT run_id, json_remove(data_json,'$.label') FROM turns;
      DROP TABLE turns; DROP TABLE drawing_jobs; ALTER TABLE scenes DROP COLUMN pinned_at;
      DROP TABLE data_changes; DROP TABLE data_rows; DROP TABLE data_tables;
      ALTER TABLE scene_status DROP COLUMN writers_json; PRAGMA user_version = 36`)
  } finally { db.close() }
  await launch()
  const restored = await load(), entity = restored.currentEntity!
  expect(restored.statusPanel?.current).toEqual(before.current)
  const first = entity.instances.find(i => i.instanceId === before.instanceId)!
  const second = { ...first, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, second], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'module.include', ...await target(), instanceId: second.instanceId })
  changes = [{ field: 'hp', delta: 1 }]
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanels?.map(p => p.values.hp)).toEqual([43, 73])
  expect((await load()).statusPanels?.map(p => p.turns.length)).toEqual([2, 1])
})

test('多面板：外部结算分别保存，重试失败的面板不重复结算另一块', async () => {
  const state = await load(), entity = state.currentEntity!
  const first = entity.instances.find(item => item.moduleId === 'status-panel')!
  const second = { ...first, instanceId: randomUUID(), name: '伙伴', config: { ...first.config, initialValues: { hp: 5 } } }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, second], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'module.include', ...await target(), instanceId: second.instanceId })
  changes = [{ field: 'hp', delta: -10 }]
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanels?.map(p => p.current?.state)).toEqual(['applied', 'failed'])
  const saved = await load()
  expect(saved.statusPanels?.map(p => p.values.hp)).toEqual([62, 5])
  expect(requests).toHaveLength(3)
  await page.reload(); await openSession(page, '面板会话')
  const dock = page.locator('#session-status')
  await dock.getByRole('button', { name: /切换状态面板/ }).click()
  await dock.getByRole('menuitemradio', { name: /伙伴.*未结算/ }).press('Escape')
  await dock.getByRole('alert').getByRole('button', { name: '伙伴 未结算' }).click()
  await expect(dock.getByRole('alert')).toContainText('状态未结算')
  changes = [{ field: 'hp', value: 3 }]
  await dock.getByRole('button', { name: '只重试结算' }).click()
  await expect.poll(async () => (await load()).statusPanels?.map(p => p.values.hp)).toEqual([62, 3])
  expect(requests).toHaveLength(4)
  expect(requests.slice(1).map(r => JSON.parse(r.messages.at(-1)!.content).panel)).toEqual(['港口面板', '伙伴', '伙伴'])
  expect((await load()).session?.messages).toEqual(saved.session?.messages)
  await command({ type: 'global.save', config: { ...saved.global, runBudget: { requests: 2 } } })
  changes = [{ field: 'hp', delta: 1 }]
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanels?.[1].current?.issue).toContain('预算不足')
  expect(requests).toHaveLength(6)
  await dock.getByRole('button', { name: '跳过，保留原状态' }).click()
  await expect.poll(async () => (await load()).statusPanels?.map(p => [p.current?.state, p.values.hp])).toEqual([['applied', 63], ['skipped', 3]])
  await expect(dock.getByText('已跳过本轮结算')).toBeVisible()
})

test('多面板：场景和成员同时启用，跨成员更新不改写前一轮的变化', async () => {
  const state = await load(), entity = state.currentEntity!
  const first = entity.instances.find(item => item.moduleId === 'status-panel')!
  first.config.update = { mode: 'tool' }
  state.global.chatPreferences.autoSessionTitle = false
  state.global.appearance = { background: null, ...state.global.appearance, theme: 'system' }
  await command({ type: 'global.save', config: state.global })
  const personal = { ...first, name: '个人行囊', instanceId: randomUUID(), config: { ...first.config, initialValues: { hp: 37 } } }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, personal], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const other = await command({ type: 'entity.create', name: '同行者', presetId: null })
  if (other.kind !== 'entity') throw new Error('未创建成员')
  const shared = { ...first, name: '队伍进度', instanceId: randomUUID(), config: { ...first.config, update: { mode: 'tool' } } }
  const scoped = { ...shared, instanceId: randomUUID(), name: '成员属性', config: { ...shared.config, memberFields: ['hp'] } }
  const result = await command({ type: 'scene.create', memberIds: [entityId, other.id], name: '远行', background: '', options: { instances: [shared, scoped] } })
  if (result.kind !== 'session') throw new Error('没有场景会话')
  sessionId = result.id
  const scene = await load()
  expect(scene.memberViews![entityId].panels).toHaveLength(4)
  expect(scene.memberViews![other.id].panels).toHaveLength(2)
  await page.reload(); await openSession(page, scene.session!.title)
  const dock = page.locator('#session-status')
  const picker = dock.getByRole('button', { name: /切换状态面板/ })
  const menu = dock.getByRole('menu', { name: '切换状态面板' })
  const sharedPanels = menu.getByRole('group', { name: '场景' })
  const members = sharedPanels.getByRole('menuitem', { name: '成员属性' })
  const perspectives = dock.getByRole('menu', { name: /成员视角/ })
  await picker.click()
  await menu.getByRole('group', { name: entity.name }).getByRole('menuitemradio', { name: '个人行囊' }).click()
  await expect(picker).toHaveText(`${entity.name} · 个人行囊`)
  await expect(dock.getByText('4/4', { exact: true })).toBeVisible()
  await expect(dock.frameLocator('iframe').getByRole('meter')).toHaveAttribute('aria-valuenow', '37')
  expect((await load()).session!.scene?.nextSpeakerId).toBe(entityId)
  expect(requests).toHaveLength(0)
  await picker.click()
  await expect(sharedPanels.getByRole('menuitemradio', { name: '队伍进度' })).toHaveCount(1)
  await members.press('ArrowRight')
  await perspectives.getByRole('menuitemradio', { name: '同行者' }).press('Escape')
  await expect(members).toBeFocused()
  await expect(picker).toHaveText(`${entity.name} · 个人行囊`)
  await members.click()
  await perspectives.getByRole('menuitemradio', { name: '同行者' }).click()
  await expect(picker).toHaveText('场景 · 成员属性（同行者视角）')
  await expect(dock.getByText('2/4', { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('scene-panels.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 690))
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(dock.frameLocator('iframe').locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => dock.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await picker.click()
  await expect(menu).toBeInViewport({ ratio: 0.98 })
  await expect(menu).toHaveCSS('opacity', '1')
  await captureWindow(app, test.info().outputPath('scene-panels-narrow.png'))
  await members.press('Escape')
  await expect(picker).toBeFocused()
  mainUpdate = true
  for (const value of [5, 12]) {
    updates = [shared, scoped].map(item => ({ panelId: item.instanceId, changes: [{ field: 'hp', value }] }))
    await command({ type: 'generate', ...await target() })
    await expect.poll(async () => (await load()).active.length).toBe(0)
  }
  const views = (await load()).memberViews!
  expect(requests).toHaveLength(2)
  expect(views[entityId].panels.map(p => p.values.hp)).toEqual([12, 5, 72, 37])
  expect(views[other.id].panels.map(p => p.values.hp)).toEqual([12, 12])
  const firstReply = page.locator(`[data-message-id="${views[entityId].panels[0].current!.messageId}"]`)
  await firstReply.getByRole('button', { name: /状态变化/ }).click()
  await expect(firstReply.locator('.status-snapshot').first()).toHaveText(/队伍进度.*72.*改为 5/)
  await expect(dock.locator('iframe')).toHaveCount(1)
  const meter = dock.frameLocator('iframe').getByRole('meter')
  await expect(meter).toHaveAttribute('aria-valuenow', '12')
  await picker.click()
  await members.click()
  await expect(perspectives.getByRole('menuitemradio', { name: '同行者', checked: true })).toBeFocused()
  await perspectives.getByRole('menuitemradio', { name: entity.name }).click()
  await expect(meter).toHaveAttribute('aria-valuenow', '5')
  await picker.click()
  await sharedPanels.getByRole('menuitemradio', { name: '队伍进度' }).click()
  await expect(picker).toHaveText('场景 · 队伍进度')
  await expect(meter).toHaveAttribute('aria-valuenow', '12')
})

test('初始状态留在上下文，第一轮使用手动设定并将状态显示在会话末尾', async () => {
  const chat = page.getByRole('region', { name: '当前会话' })
  await expect(chat.getByText('OPENING_NOT_FOR_DESIGN', { exact: true })).toBeVisible()
  await expect(chat.getByRole('button', { name: /切换状态面板/ })).toHaveCount(0)
  await expect(chat.getByRole('button', { name: '展开状态面板' })).toHaveAttribute('aria-expanded', 'false')
  const opening = (await load()).session!.messages[0]
  await command({ type: 'message.delete', ...await target(), messageId: opening.id })
  await page.reload(); await openSession(page, '面板会话')
  await expect(chat.getByRole('heading', { name: '开始这一段对话' })).toBeVisible()
  await expect(chat.getByRole('button', { name: /切换状态面板/ })).toHaveCount(0)
  await expect(chat.getByRole('button', { name: '展开状态面板' })).toHaveAttribute('aria-expanded', 'false')
  await captureWindow(app, test.info().outputPath('initial-chat.png'))
  const context = await openInitialStatus('港口面板')
  await expect(context.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '72')
  await context.getByRole('button', { name: '编辑当前状态' }).click()
  await context.getByRole('spinbutton', { name: '体力', exact: true }).fill('65')
  await context.getByRole('button', { name: '保存状态' }).click()
  await expect(context.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '65')
  await captureWindow(app, test.info().outputPath('initial-context.png'))
  await context.getByRole('button', { name: '关闭上下文' }).click()
  changes = [{ field: 'hp', delta: -5 }]
  await chat.getByRole('textbox', { name: '输入消息' }).fill('跑到码头，消耗 5 点体力。')
  await chat.getByRole('button', { name: '发送', exact: true }).click()
  await settle()
  const response = chat.getByTestId('chat-message').filter({ hasText: reply })
  await expect(response.getByRole('button', { name: /状态变化/ })).toBeVisible()
  await expect(chat.locator('#session-status').frameLocator('iframe').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '60')
  expect(requests[0].messages[0].content).toContain('"value":65')
})

test('深色卡片下的最近动作和编辑表单跟随应用主题，混合字段顶端对齐', async () => {
  const { global } = await load()
  const group = global.statusPanels![0]
  group.styles[0].css = `[data-layout-root] { --status-canvas: #0b1525; --status-ink: #edf5ff; --status-muted: #abc0d8; color: var(--status-ink); }
    header, .harbor-log { background: var(--status-canvas); }`
  group.actions = [{ id: 'rest', label: '短休', effect: { kind: 'status.change', changes: [{ field: 'hp', delta: 2 }] } }]
  await command({ type: 'global.save', config: { ...global, appearance: { background: null, theme: 'system' } } })
  await page.reload(); await openSession(page, '面板会话')
  const frame = page.getByRole('region', { name: '初始状态面板' }).frameLocator('iframe')
  await frame.getByRole('button', { name: '短休' }).click()
  const controls = frame.locator('[data-kind="controls"]')
  const edit = controls.getByRole('button', { name: '编辑当前状态' })
  for (const [colorScheme, canvas, ink, muted] of [
    ['light', 'rgb(255, 254, 252)', 'rgb(48, 45, 40)', 'rgb(112, 105, 95)'],
    ['dark', 'rgb(34, 30, 26)', 'rgb(231, 223, 211)', 'rgb(177, 166, 151)'],
  ] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(frame.locator('html')).toHaveAttribute('data-theme', colorScheme)
    await expect(frame.locator('header')).toHaveCSS('background-color', 'rgb(11, 21, 37)')
    await expect(controls.getByText('最近动作 · 短休')).toHaveCSS('color', muted)
    await expect(edit).toHaveCSS('color', ink)
    await expect(controls).toHaveCSS('background-color', canvas)
    await captureWindow(app, test.info().outputPath(`status-controls-${colorScheme}.png`))
    await edit.click()
    const labels = controls.locator('label')
    await expect(labels).toHaveCount(3)
    await expect(labels.first()).toHaveCSS('color', ink)
    await expect(controls.getByRole('textbox')).toHaveCSS('background-color', canvas)
    expect(await labels.evaluateAll(nodes => new Set(nodes.map(n => n.getBoundingClientRect().top)).size)).toBe(1)
    await captureWindow(app, test.info().outputPath(`status-editor-${colorScheme}.png`))
    await controls.getByRole('button', { name: '取消' }).click()
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 700))
  await edit.click()
  await expect(controls.getByRole('combobox')).toBeVisible()
  await expect.poll(() => controls.evaluate(node => node.clientWidth < 500 && node.scrollWidth <= node.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('status-editor-narrow.png'))
})

test('长对话从会话末尾展开状态面板，回到底部时顶栏保持可见', async () => {
  const opening = (await load()).session!.messages[0]
  await command({ type: 'message.save', ...await target(), messageId: opening.id, role: 'assistant', enabled: true,
    text: '雾气笼罩码头，远处传来汽笛声。\n\n'.repeat(30) })
  await page.reload(); await openSession(page, '面板会话')
  const toolbar = page.getByRole('group', { name: '会话操作' })
  const initial = page.getByRole('region', { name: '初始状态面板' })
  await initial.getByRole('button', { name: '展开状态面板' }).click()
  await expect(toolbar.getByRole('button', { name: /状态面板/ })).toHaveCount(0)
  const edit = initial.frameLocator('iframe').getByRole('button', { name: '编辑当前状态' })
  await expect(edit).toBeVisible()
  await page.locator('.message-list').evaluate(list => { list.scrollTop = 0 })
  await page.getByRole('button', { name: '回到底部' }).click()
  await expect(edit).toBeInViewport({ ratio: 1 })
  await expect(toolbar).toBeInViewport({ ratio: 1 })
})

test('绑定实体公开内容：同款面板跟随所属成员，正文覆盖与回复快照独立', async () => {
  const state = await load(), entity = state.currentEntity!, group = structuredClone(state.global.statusPanels![0])
  group.id = randomUUID(); group.styles[0].id = randomUUID(); group.styles[0].name = '公开资料面板'; state.global.statusPanels!.push(group)
  const img = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  group.styles[0].css = '[data-slot="portrait"] img { width: 40px }'
  group.styles[0].html = `<panel-content slot="owner" type="text" label="所属实体"></panel-content>
<panel-content slot="brief" type="text" label="项目说明"></panel-content>
<panel-content slot="portrait" type="image" label="成员立绘"></panel-content>`
  group.fields = []; state.global.chatPreferences.autoSessionTitle = false
  await command({ type: 'global.save', config: state.global })
  await command({ type: 'entity.save', ...entity, appearance: { avatar: null, cover: null, portrait: img }, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSession(page, '面板会话'); await openEntityModules(page, entity.name)
  const settings = page.getByRole('dialog', { name: '实体设置' })
  await settings.getByRole('button', { name: '配置状态面板', exact: true }).click()
  await settings.getByLabel('使用状态面板').selectOption({ label: '公开资料面板' })
  await settings.getByLabel('所属实体 · 文本').selectOption({ label: '实体名称' })
  await settings.getByLabel('项目说明 · 文本').selectOption({ label: '上下文文本 · 正文' })
  await settings.getByLabel('成员立绘 · 图片').selectOption({ label: '实体立绘' })
  await settings.getByText('预览绑定结果').click()
  const frame = settings.frameLocator('iframe[title="实体内容预览"]')
  await expect(frame.getByText('OTHER_MODULE_NOT_FOR_DESIGN')).toBeVisible()
  await expect.poll(() => frame.getByRole('img', { name: '成员立绘' }).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await settings.getByRole('button', { name: '保存实体', exact: true }).click(); await expect(settings).not.toBeVisible()
  const saved = (await load()).currentEntity!
  const preset = await command({ type: 'preset.from-entity', entityId, entityRevision: saved.revision, name: '带资料绑定', description: '' })
  if (preset.kind !== 'preset') throw new Error('未保存预设')
  const second = await command({ type: 'entity.create', name: '审稿同事', presetId: preset.id })
  if (second.kind !== 'entity') throw new Error('未创建第二个实体')
  const other = (await load()).entities.find(e => e.id === second.id)!
  other.instances.find(i => i.moduleId === 'context-text')!.config.text = '乙的资料'
  await command({ type: 'entity.save', ...other, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const scene = await command({ type: 'scene.create', memberIds: [entityId, other.id], name: '同款不同内容', background: '' })
  if (scene.kind !== 'session') throw new Error('未创建多人会话')
  const members = (await inspectChat(page, scene.id)).memberViews!
  expect(members[other.id].panel?.content).toMatchObject({ owner: { value: '审稿同事' }, brief: { value: '乙的资料' }, portrait: { issue: '尚未设置实体立绘' } })
  expect(members[entityId].panel?.content).toMatchObject({ owner: { value: entity.name }, brief: { value: 'OTHER_MODULE_NOT_FOR_DESIGN' }, portrait: { value: img } })
  const entry = (await load()).session!.context.entries.find(e => e.source.kind === 'module' && e.source.instanceId === saved.instances.find(i => i.moduleId === 'context-text')!.instanceId)!
  if (!('override' in entry)) throw new Error('缺少资料来源')
  await command({ type: 'entry.save', ...await target(), entryId: entry.id, mode: entry.mode, enabled: true, override: '甲的会话覆盖' })
  await command({ type: 'send', ...await target(), text: '开始复核' }); await settle()
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests)).not.toContain(img)
  expect(requests[0].messages.filter(m => m.content.includes('甲的会话覆盖'))).toHaveLength(1)
  await command({ type: 'entry.save', ...await target(), entryId: entry.id, mode: entry.mode, enabled: true, override: '' })
  expect((await load()).statusPanel).toMatchObject({ content: { brief: { value: '' } }, current: { content: { brief: { value: '甲的会话覆盖' } } } })
  expect((await inspectChat(page, scene.id)).memberViews![entityId].panel?.content?.brief).toMatchObject({ value: 'OTHER_MODULE_NOT_FOR_DESIGN' })
})

test('会话内容目录按现场状态、所选世界书和记忆目录读值，不展开按需正文', async () => {
  const state = await load(), entity = state.currentEntity!, panel = state.statusPanel!, books = [
    { id: randomUUID(), name: '通用手册', entries: [] }, { id: randomUUID(), name: '本场手册', entries: [] },
  ]
  const group = state.global.statusPanels![0]
  group.styles[0].html = `<panel-content slot="amount" type="number" label="当前数值"></panel-content>
<panel-content slot="books" type="list" label="选用手册"></panel-content>
<panel-content slot="notes" type="text" label="本场笔记"></panel-content>`
  await command({ type: 'global.save', config: { ...state.global, worldBooks: books } })
  const install = (moduleId: string, config: Record<string, unknown>) => {
    const mod = state.modules.find(m => m.moduleId === moduleId)!, instanceId = randomUUID()
    entity.instances.push({ instanceId, moduleId, name: mod.name, enabled: true, configVersion: mod.configVersion, config: { ...mod.defaultConfig, ...config } })
    return instanceId
  }
  const memory = install('memory', { initial: [{ key: 'todo', title: '目录条目', summary: '允许公开的摘要', content: '不应展示的按需全文', enabled: true, mode: 'on-demand' }] })
  const library = install('world-books', { bookIds: [books[0].id] })
  entity.instances.find(i => i.instanceId === panel.instanceId)!.config.contentBindings = {
    amount: { source: { $instance: panel.instanceId }, key: `${group.id}:hp` }, notes: { source: { $instance: memory }, key: 'notes' }, books: { source: { $instance: library }, key: 'books' },
  }
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  for (const instanceId of [library, memory]) await command({ type: 'module.include', ...await target(), instanceId })
  await command({ type: 'module.select-resources', ...await target(), instanceId: library, resourceIds: [books[1].id] })
  await command({ type: 'status.edit', ...await target(), groupId: group.id, instanceId: panel.instanceId, changes: [{ field: 'hp', value: 17 }] })
  const content = (await load()).statusPanel!.content!
  expect(content).toMatchObject({ amount: { kind: 'number', value: 17 }, books: { kind: 'list', value: ['本场手册'] }, notes: { kind: 'text', value: expect.stringContaining('允许公开的摘要') } })
  expect(JSON.stringify(content)).not.toContain('不应展示的按需全文')
  expect(requests).toEqual([])
})

test('分叉将切点的结算与手动修正折成新会话初始状态', async () => {
  changes = [{ field: 'hp', delta: -18 }]
  await command({ type: 'send', ...await target(), text: '第一回合' })
  await settle()
  const first = (await load()).statusPanel!
  await command({ type: 'status.edit', ...await target(), instanceId: first.instanceId, groupId: first.groupId, changes: [{ field: 'objective', value: '切点的修正' }] })
  changes = [{ field: 'hp', delta: -20 }, { field: 'objective', value: '后来才知道的任务' }]
  await command({ type: 'send', ...await target(), text: '第二回合' })
  await expect.poll(async () => (await load()).statusPanel?.values.hp).toBe(34)
  const fork = await command({ type: 'session.fork', ...await target(), messageId: first.current!.messageId })
  if (fork.kind !== 'session') throw new Error('未创建分叉')
  const branch = await inspectChat(page, fork.id)
  expect(branch.statusPanel).toMatchObject({ values: { hp: 54, objective: '切点的修正' }, current: null, turns: [] })
  expect((await load()).statusPanel?.values).toMatchObject({ hp: 34, objective: '后来才知道的任务' })
  const requestIndex = requests.length
  changes = []
  await command({ type: 'send', sessionId: fork.id, version: branch.session!.version, text: '从这里继续' })
  await expect.poll(async () => (await inspectChat(page, fork.id)).statusPanel?.current?.state).toBe('applied')
  expect(requests[requestIndex].messages[0].content).toContain('"value":54')
  expect(requests[requestIndex].messages[0].content).toContain('切点的修正')
})

test('面板更新方式同时切换状态、选项和投递，外部调用使用指定模型', async () => {
  const { global } = await load()
  const profile = { ...global.models.find(model => model.id === global.defaultModelProfileId)!, id: randomUUID(), name: '单独结算', modelId: 'panel-only' }
  global.models.push(profile)
  const panel = global.statusPanels![0]
  panel.modelActions = ['chat.send']
  panel.styles[0].html += '<panel-resources slot="note" type="text" label="便笺"></panel-resources>'
  await command({ type: 'global.save', config: global })
  for (const mode of ['tool', 'external'] as const) {
    await page.reload(); await openSession(page, '面板会话')
    await openEntityModules(page, '面板实体')
    const settings = page.getByRole('dialog', { name: '实体设置' })
    await settings.getByRole('button', { name: '配置状态面板', exact: true }).click()
    await settings.getByLabel('面板更新方式').selectOption(mode)
    if (mode === 'external') await settings.getByLabel('结算模型').selectOption(profile.id)
    else await expect(settings.getByLabel('结算模型')).toHaveCount(0)
    await settings.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(settings).not.toBeVisible()
    mainUpdate = mode === 'tool'
    changes = [{ field: 'hp', delta: -2 }]
    placements = [{ slot: 'note', content: { kind: 'text', value: mode } }]
    declaredActions = [{ id: 'rest', label: '休息', effect: { kind: 'chat.send', text: '我想休息' } }]
    const result = await command({ type: 'send', ...await target(), text: '消耗两点体力。' })
    if (result.kind !== 'run') throw new Error('未启动')
    await expect.poll(async () => (await load()).statusPanel?.current).toMatchObject({ state: 'applied', runId: result.id })
    const state = await load()
    expect(state.statusPanel?.values.hp).toBe(mainUpdate ? 70 : 68)
    expect(state.statusPanel?.replyActions?.[0].label).toBe('休息')
    expect(state.replyResources?.filter(resource => resource.versionKey === result.id)).toMatchObject([{ placement: { slot: 'note' }, content: { value: mode } }])
    expect(state.session!.messages.at(-1)?.text).toBe(reply)
    expect(requests.map(request => request.model)).toEqual(mainUpdate ? ['status-model'] : ['status-model', 'status-model', 'panel-only'])
  }
  expect(requests[1].tools ?? []).toEqual([])
  expect(JSON.parse(requests[2].messages.at(-1)!.content)).toMatchObject({ initial: { hp: 70 }, slots: [{ slot: 'note' }] })
  const saved = (await load()).global
  await command({ type: 'global.save', config: { ...saved, models: saved.models.filter(model => model.id !== profile.id) } })
  await expect(command({ type: 'generate', ...await target() })).rejects.toThrow('结算模型已不存在')
  expect(requests).toHaveLength(3)
})

test('正文优先只有状态变化时直接展开明细，仍可切换当轮快照', async () => {
  const { session } = await load()
  await command({ type: 'session.settings', sessionId, version: session!.version, settings: { ...session!.settings, replyDisplayMode: 'body-first' } })
  changes = [{ field: 'hp', delta: -4 }]
  await command({ type: 'send', ...await target(), text: '到了港口，消耗 4 点体力。' })
  await settle()
  const row = page.locator(`[data-message-id="${(await load()).statusPanel!.current!.messageId}"]`)
  await row.getByRole('button', { name: '状态变化', exact: true }).press('Space')
  await expect(row.getByRole('button', { name: '变化明细 · 1 项', exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: /本轮详情/ })).toHaveCount(0)
  await expect(row.locator('.status-change-list')).toContainText('68')
  await row.getByRole('button', { name: '港口面板快照' }).press('Enter')
  await expect(row.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '68')
})

test('正文优先在同一条回复播放语音、查看插画并集中展开本轮记录', async () => {
  const { currentEntity, global } = await load()
  const panel = currentEntity!.instances.find(item => item.moduleId === 'status-panel')!
  panel.config.update = { mode: 'tool' }
  await command({ type: 'entity.save', ...currentEntity!, replyDisplayMode: 'body-first', confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, theme: 'light', background: null } } })
  mainUpdate = true; thinking = '核对灯塔的位置。'
  reply = '她站在栈桥尽头，朝岸边挥了挥手。\n\n“听见了吗？我录下了潮水的声音。”'
  changes = [{ field: 'hp', delta: -4 }, { field: 'objective', value: '核对潮位和灯塔的记录。\n'.repeat(24).trimEnd() }]
  await command({ type: 'send', ...await target(), text: '到港口了吗？' })
  await settle()
  const { messageId, runId } = (await load()).statusPanel!.current!
  const asset = await page.evaluate(data => window.chatsupiImages.importImage(Uint8Array.from(data)), [...await readFile('apps/desktop/src/renderer/public/app-icon.png')])
  await app.close()
  const db = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    const image = { id: randomUUID(), label: '灯塔插画', messageId, versionKey: runId, owner: { entityId, instanceId: panel.instanceId }, content: { kind: 'image', value: asset } }
    db.prepare('INSERT INTO reply_resources VALUES(?,?,?,?,?)').run(sessionId, image.id, JSON.stringify(image), 'illustration',
      JSON.stringify({ model: '灯塔画室', service: '画室', source: 'tool', prompt: '港口雨景', references: [] }))
    db.prepare('INSERT INTO speech_clips(id,session_id,message_id,version_key,source_text,spoken_text,wav) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), sessionId, messageId, runId, reply, '听见了吗？', audio(50, 44_100 * 12))
  } finally { db.close() }
  await launch(); await openSession(page, '面板会话')
  const row = page.locator(`[data-message-id="${messageId}"]`)
  const details = row.getByRole('button', { name: '本轮详情' }), play = row.getByRole('button', { name: '播放语音' })
  const image = row.getByRole('button', { name: '查看大图：灯塔插画' })
  const status = row.getByRole('button', { name: /状态变化/ })
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(status).toBeHidden()
  await expect(row.getByText('灯塔画室', { exact: false })).toBeHidden()
  await play.scrollIntoViewIfNeeded()
  await expect(play).toHaveText('0:12')
  await captureWindow(app, test.info().outputPath('body-first-light.png'))
  await details.press('Tab')
  await expect(play).toBeFocused()
  await play.press('Enter')
  await row.getByRole('button', { name: '暂停语音' }).press('Space')
  await row.getByRole('button', { name: '更多播放控件' }).click()
  await expect(row.locator('audio')).toBeVisible()
  await row.getByRole('button', { name: '收起播放控件' }).click()
  await image.press('Enter'); await expect(page.getByRole('dialog', { name: '灯塔插画' })).toBeVisible()
  await page.keyboard.press('Escape')
  const background = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#192537'; ctx.fillRect(0, 0, 300, 150)
    ctx.fillStyle = '#566581'; ctx.fillRect(0, 0, 80, 150)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  const config = (await load()).global
  await command({ type: 'global.save', config: { ...config, appearance: { ...config.appearance, theme: 'dark', background } } })
  await page.reload(); await openSession(page, '面板会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(500, 720))
  await expect(page.locator('.workspace-body')).toHaveAttribute('data-theme', 'dark')
  await page.locator('#session-status').getByRole('button', { name: '收起状态面板' }).click()
  await details.press('Enter')
  await expect(row.getByTestId('tool-call')).toBeVisible()
  await expect(row.getByRole('button', { name: '思考内容' })).toBeVisible()
  await row.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('body-first-dark-details.png'))
  await row.getByRole('button', { name: '角色绘图参数' }).press('Enter')
  await expect(row.getByText('港口雨景')).toBeVisible()
  await row.getByRole('button', { name: '本次朗读的台词' }).press('Space')
  await expect(row.getByRole('button', { name: '下载语音' })).toBeVisible()
  await status.press('Space')
  const diff = row.locator('.thinking-text:visible')
  await expect(diff).toContainText('68')
  await diff.press('End')
  await expect.poll(() => diff.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await captureWindow(app, test.info().outputPath('body-first-dark-expanded.png'))
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await details.press('Enter'); await row.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('body-first-dark.png'))
})

test('替换中的消息和当前面板只显示本次尝试，失败恢复旧版，重试提交后显示本版结算', async () => {
  const { global } = await load()
  global.statusPanels![0].styles[0].html += '<panel-resources type="image" sources="reply" label="当轮插画"></panel-resources>'
  const asset = await page.evaluate(data => window.chatsupiImages.importImage(Uint8Array.from(data)), [...await readFile('apps/desktop/src/renderer/public/app-icon.png')])
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, theme: 'light', background: null } } })
  reply = 'A：退潮前的灯塔。'
  changes = [{ field: 'hp', value: 900 }]
  await command({ type: 'send', ...await target(), text: '查看港口。' })
  await expect.poll(current).toBe('failed')
  const { messageId, runId } = (await load()).statusPanel!.current!
  await command({ type: 'status.skip', ...await target(), runId })
  await command({ type: 'message.save', ...await target(), messageId, text: 'A 的手动编辑', enabled: true, role: 'assistant' })
  const owner = { entityId, instanceId: (await load()).statusPanel!.instanceId }
  await app.close()
  const db = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    const image = { id: randomUUID(), label: 'A 的插画', messageId, versionKey: runId, owner, content: { kind: 'image', value: asset } }
    const note = { ...image, id: randomUUID(), label: 'A 的附文', content: { kind: 'text', value: '原版注释' } }
    const publish = db.prepare('INSERT INTO reply_resources VALUES(?,?,?,?,?)')
    publish.run(sessionId, image.id, JSON.stringify(image), 'illustration', JSON.stringify({ model: '灯塔画室', source: 'tool', prompt: '港口', references: [] }))
    publish.run(sessionId, note.id, JSON.stringify(note), null, null)
    db.prepare('INSERT INTO speech_clips(id,session_id,message_id,version_key,source_text,spoken_text,wav) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), sessionId, messageId, runId, reply, 'A 的台词', Buffer.alloc(44))
  } finally { db.close() }
  await launch(); await openSession(page, '面板会话')
  const row = page.locator(`[data-message-id="${messageId}"]`), dock = page.locator('#session-status')
  const panel = dock.frameLocator('iframe'), picture = panel.locator('img')
  const original = [row.getByText('A 的手动编辑'), row.getByText('角色绘图 · 灯塔画室'), row.getByTestId('speech-attachment'),
    row.getByText('查看A 的附文'), row.getByRole('button', { name: /状态变化/ }), dock.getByText('已跳过本轮结算'), picture]
  for (const item of original) await expect(item).toBeVisible()
  const attempt = row.getByRole('button', { name: '思考中' })
  thinking = 'B 在核对潮位'; holdMain = true
  await row.getByRole('button', { name: '重新生成', exact: true }).press('Enter')
  await attempt.press('Enter')
  await expect(row.getByText(thinking)).toBeVisible()
  for (const item of original) await expect(item).toHaveCount(0)
  await expect(panel.getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '72')
  await expect(page.getByRole('button', { name: '停止生成' })).toBeEnabled()
  expect((await load()).session!.messages.at(-1)).toMatchObject({ runId, text: 'A 的手动编辑' })
  await captureWindow(app, test.info().outputPath('attempt-light.png'))
  release!()
  await expect.poll(async () => (await load()).executions.at(-1)?.status).toBe('failed')
  for (const item of original) await expect(item).toBeVisible()
  const config = (await load()).global
  const background = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#102030'; ctx.fillRect(0, 0, 300, 150)
    ctx.fillStyle = '#506080'; ctx.fillRect(0, 0, 80, 150)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  await command({ type: 'global.save', config: { ...config, appearance: { ...config.appearance, theme: 'dark', background } } })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(500, 640))
  changes = [{ field: 'hp', value: 68 }]; thinking = 'C 查看航线'; reply = 'C：已经涨潮。'; holdSettlement = true
  await page.getByRole('button', { name: '重试', exact: true }).press('Enter')
  await expect(attempt).toHaveAttribute('aria-expanded', 'false')
  await attempt.press('Enter'); await expect(row.getByText(thinking)).toBeVisible()
  await expect(page.locator('.workspace-body')).toHaveAttribute('data-theme', 'dark')
  for (const item of original) await expect(item).toHaveCount(0)
  await row.scrollIntoViewIfNeeded()
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('retry-dark.png'))
  holdMain = false; release!()
  await expect(dock.getByRole('button', { name: '停止处理' })).toBeVisible()
  await expect(row.getByText(reply, { exact: true })).toBeVisible()
  await expect(row.getByTestId('reply-versions')).toContainText('2 / 2')
  const previous = row.getByRole('button', { name: '上一个回复版本' })
  await expect(previous).toBeDisabled()
  await expect(picture).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('settling-dark.png'))
  holdSettlement = false; release!(); await settle()
  const count = requests.length
  await previous.press('Enter')
  for (const item of original) await expect(item).toBeVisible()
  expect(requests).toHaveLength(count)
  await app.close(); await launch(); await openSession(page, '面板会话')
  await expect(page.locator(`[data-message-id="${messageId}"]`).getByTestId('reply-versions')).toContainText('1 / 2')
  expect((await load()).session!.messages.at(-1)?.runId).toBe(runId)
})

test('工具更新在正文完成前不生效，停止后从断点续跑只入账一次', async () => {
  const { global, currentEntity } = await load()
  global.statusPanels![0].styles[0].html += '<panel-resources slot="note" type="text" label="便笺"></panel-resources>'
  await command({ type: 'global.save', config: global })
  currentEntity!.instances.find(item => item.moduleId === 'status-panel')!.config.update = { mode: 'tool' }
  await command({ type: 'entity.save', ...currentEntity!, confirmedRemovedIds: [], confirmedSessionIds: [] })
  changes = [{ field: 'hp', delta: -2 }]
  placements = [{ slot: 'note', content: { kind: 'text', value: '已抵达' } }]
  mainUpdate = holdAfterUpdate = true
  const first = await command({ type: 'send', ...await target(), text: '消耗两点体力。' })
  if (first.kind !== 'run') throw new Error('未启动')
  await expect.poll(() => !!release).toBe(true)
  const pending = await load()
  expect(pending.toolCalls.at(-1)?.status).toBe('succeeded')
  expect(pending.statusPanel?.values.hp).toBe(72)
  expect(pending.replyResources).toHaveLength(0)
  await command({ type: 'stop', sessionId, runId: first.id })
  await expect.poll(async () => (await load()).active).toHaveLength(0)
  mainUpdate = holdAfterUpdate = false
  const resumed = await command({ type: 'resume', ...await target(), runId: first.id })
  if (resumed.kind !== 'run') throw new Error('未续跑')
  await expect.poll(async () => (await load()).statusPanel?.current?.runId).toBe(resumed.id)
  const saved = await load()
  expect(saved.statusPanel?.values.hp).toBe(70)
  expect(saved.replyResources).toMatchObject([{ versionKey: resumed.id, placement: { slot: 'note' } }])
  expect(requests).toHaveLength(3)
})

test('持续场景：重新生成和切换版本不重复结算，冲突时不覆盖其他会话的修改', async () => {
  const direct = await load()
  const panel = direct.currentEntity!.instances.find(i => i.moduleId === 'status-panel')!
  const instance = { ...panel, name: '港口进度', instanceId: randomUUID() }
  const first = await command({ type: 'scene.create', name: '港口', background: '', memberIds: [entityId], options: { instances: [instance] } })
  if (first.kind !== 'session') throw new Error('未创建场景')
  sessionId = first.id
  const sibling = await command({ type: 'scene.session', sceneId: (await load()).session!.scene!.id })
  if (sibling.kind !== 'session') throw new Error('未创建会话')
  changes = [{ field: 'hp', delta: -10 }]
  await command({ type: 'send', ...await target(), text: '扣除 10 点体力。' })
  await expect.poll(async () => (await load()).active).toHaveLength(0)
  const original = (await load()).statusPanel!.current!
  expect((await inspectChat(page, sibling.id)).statusPanels?.map(p => p.values.hp)).toEqual([62, 72])
  // 模拟从没有字段写入标记的 v41 库升级，保留旧回复及仍在共享的场景值。
  await app.close()
  const legacy = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    legacy.exec(`DROP TABLE data_changes; DROP TABLE data_rows; DROP TABLE data_tables;
      ALTER TABLE scene_status DROP COLUMN writers_json;
      UPDATE status_turns SET data_json=json_remove(data_json,'$.sceneOrigin'); PRAGMA user_version = 41`)
  } finally { legacy.close() }
  changes = [{ field: 'hp', delta: -5 }]
  await launch(); await openSession(page, (await load()).session!.title)
  const next = requests.length
  holdMain = true; thinking = '重新核对体力'
  const meter = page.locator('#session-status').frameLocator('iframe').getByRole('meter', { name: '体力' })
  await expect(meter).toHaveAttribute('aria-valuenow', '62')
  await page.locator(`[data-message-id="${original.messageId}"]`).getByRole('button', { name: '重新生成', exact: true }).press('Enter')
  await expect.poll(() => !!release).toBe(true)
  await expect(meter).toHaveAttribute('aria-valuenow', '72')
  expect((await inspectChat(page, sibling.id)).statusPanel?.values.hp).toBe(62)
  holdMain = false; release!(); release = undefined
  await expect.poll(async () => (await load()).active).toHaveLength(0)
  await expect(meter).toHaveAttribute('aria-valuenow', '67')
  expect((await load()).statusPanel?.current?.runId).not.toBe(original.runId)
  expect(requests[next].messages[0].content).not.toContain('"value":62')
  expect((await inspectChat(page, sibling.id)).statusPanel?.values.hp).toBe(67)
  await command({ type: 'message.version', ...await target(), messageId: original.messageId, runId: original.runId })
  expect((await inspectChat(page, sibling.id)).statusPanel?.values.hp).toBe(62)
  const settled = requests.filter(r => r.tools?.some(t => t.function.name === 'update_panel'))
  expect(settled.map(r => JSON.parse(r.messages.at(-1)!.content).panel)).toEqual(['港口进度', '港口面板', '港口进度', '港口面板'])
  holdSettlement = true
  changes = [{ field: 'hp', delta: -8 }, { field: 'scene', value: '战斗' }]
  await command({ type: 'send', ...await target(), text: '扣除 8 点体力，进入战斗。' })
  await expect.poll(() => !!release).toBe(true)
  const other = await inspectChat(page, sibling.id)
  await command({ type: 'status.edit', sessionId: sibling.id, version: other.session!.version, instanceId: instance.instanceId, groupId: other.statusPanel!.groupId, changes: [{ field: 'hp', value: 81 }] })
  holdSettlement = false
  release!()
  await expect.poll(async () => (await load()).statusPanels?.map(p => p.current?.state)).toEqual(['failed', 'applied'])
  expect((await load()).statusPanel?.current?.issue).toContain('其他会话')
  expect((await load()).statusPanel?.values).toMatchObject({ hp: 81, scene: '日常' })
  await app.close(); await launch()
  expect((await load()).statusPanel?.values.hp).toBe(81)
  expect((await inspectChat(page, direct.session!.id)).statusPanel?.values.hp).toBe(72)
})

test('独立结算，重新生成不重复扣数，版本与手动更正随重启保留', async () => {
  changes = [{ field: 'hp', delta: -18 }, { field: 'scene', value: '战斗' }]
  await command({ type: 'send', ...await target(), text: '扣除 18 点体力，进入战斗。' })
  await settle()
  expect(requests).toHaveLength(2)
  expect(requests[0].tools ?? []).toHaveLength(0)
  expect(requests[0].messages[0].content).toContain('"value":72')
  expect(requests[1].tools?.map((tool) => tool.function.name)).toEqual(['update_panel'])
  expect(JSON.parse(requests[1].messages.at(-1)!.content)).toMatchObject({ initial: { hp: 72 }, reply })
  const first = await load(), original = first.statusPanel!.current!
  expect(first.runs[0].requests).toHaveLength(2)
  expect(first.toolCalls).toHaveLength(0)
  await expect(page.frameLocator('iframe[title="港口面板"]').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '54')
  await expect(page.frameLocator('iframe[title="港口面板"]').getByText('战斗警戒', { exact: true })).toBeVisible()

  const instanceId = first.statusPanel!.instanceId
  await command({ type: 'status.edit', ...await target(), instanceId, groupId: first.statusPanel!.groupId, changes: [{ field: 'objective', value: '人工修正后的任务' }] })
  changes = [{ field: 'hp', value: 68 }]
  await command({ type: 'regenerate', ...await target(), messageId: original.messageId })
  await expect.poll(async () => (await load()).statusPanel?.values.hp).toBe(68)
  const second = (await load()).statusPanel!.current!
  expect(requests[2].messages[0].content).toContain('"value":72')
  expect(JSON.parse(requests[3].messages.at(-1)!.content)).toMatchObject({ initial: { hp: 72, objective: '人工修正后的任务' } })
  await command({ type: 'message.version', ...await target(), messageId: original.messageId, runId: original.runId })
  expect((await load()).statusPanel?.values).toMatchObject({ hp: 54, objective: '人工修正后的任务' })
  await command({ type: 'message.version', ...await target(), messageId: second.messageId, runId: second.runId })
  await app.close(); await launch()
  expect((await load()).statusPanel?.values).toMatchObject({ hp: 68, objective: '人工修正后的任务' })
})

test('回复快照独立展开，状态变化与思考共用未裁切的底板', async () => {
  const arrow = (scope: ReturnType<Page['locator']>) => scope.getByRole('button', { name: /状态变化/ })
  const meter = (scope: ReturnType<Page['locator']>) => scope.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })
  const background = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 480
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#eee6da'; ctx.fillRect(0, 0, 720, 480)
    ctx.rotate(-0.4); ctx.fillStyle = '#516774'
    for (let x = -240; x < 960; x += 92) ctx.fillRect(x, 0, 32, 800)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) => c.charCodeAt(0)))
  })
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, background, backgroundWash: 0.15, backgroundBlur: 0 } } })
  thinking = '先检查码头动静，再决定下一步。'
  changes = [{ field: 'hp', value: 54 }, { field: 'objective', value: '核对潮位和灯塔的记录。\n'.repeat(24).trimEnd() }]
  await command({ type: 'send', ...await target(), text: '这是第一轮。' })
  await settle()
  const first = await load()
  const old = page.locator(`[data-message-id="${first.statusPanel!.current!.messageId}"]`)
  const capsule = old.locator('.status-reply-switch')
  const summary = capsule.getByRole('button', { name: '变化明细' })
  const panelTab = capsule.getByRole('button', { name: '港口面板快照' })
  const status = old.locator('.status-reply-panel')
  const diff = status.locator('.thinking-text')
  const thought = old.getByTestId('thinking-content')
  await expect(arrow(old)).toHaveAttribute('aria-expanded', 'false')
  await arrow(old).click()
  await expect(capsule.getByRole('button')).toHaveCount(2)
  await expect(capsule).toHaveCSS('border-radius', '13px')
  await summary.press('ArrowRight')
  await expect(panelTab).toHaveAttribute('aria-pressed', 'true')
  await panelTab.press('ArrowLeft')
  await expect(summary).toBeFocused()
  await expect(summary).toHaveAttribute('aria-pressed', 'true')
  await expect(arrow(old)).toHaveAttribute('aria-expanded', 'true')
  await expect(diff).toBeVisible()
  await expect(diff).toHaveCSS('font-size', '13px')
  await expect(diff).toHaveCSS('max-height', '240px')
  await expect(meter(old)).toHaveCount(0)
  await thought.getByRole('button', { name: '思考内容' }).click()
  const surface = (locator: ReturnType<Page['locator']>) => locator.evaluate((el) => {
    const layer = getComputedStyle(el, '::before')
    return { blur: layer.backdropFilter, mask: layer.maskImage, paint: layer.backgroundImage, overflow: getComputedStyle(el).overflowY }
  })
  const reference = await surface(thought)
  expect(reference.blur).toMatch(/^blur\(/u)
  expect(reference.overflow).toBe('visible')
  expect(await surface(status)).toEqual(reference)
  expect(await surface(diff)).toMatchObject({ blur: 'none', overflow: 'auto' })
  await expect(diff).toContainText('54')
  expect(await diff.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await captureWindow(app, test.info().outputPath('status-changes-thinking-background.png'))

  await panelTab.click()
  await expect(panelTab).toHaveAttribute('aria-pressed', 'true')
  await arrow(old).press('Enter')
  await expect(diff).not.toBeVisible()
  await expect(arrow(old)).toHaveAttribute('aria-expanded', 'false')
  await expect(meter(old)).toHaveCount(0)
  expect((await load()).session).toEqual(first.session)

  changes = [{ field: 'hp', value: 66 }]; thinking = ''
  await command({ type: 'send', ...await target(), text: '第二轮。' })
  await expect.poll(async () => (await load()).statusPanel?.values.hp).toBe(66)
  const latest = page.locator(`[data-message-id="${(await load()).statusPanel!.current!.messageId}"]`)
  await expect(arrow(latest)).toHaveAttribute('aria-expanded', 'false')
  await expect(arrow(old)).toHaveAttribute('aria-expanded', 'false')
  await expect(meter(page.locator('#session-status'))).toHaveAttribute('aria-valuenow', '66')
  await arrow(old).click()
  await expect(meter(old)).toHaveAttribute('aria-valuenow', '54')
  expect(requests).toHaveLength(4)
})

test('外部结算失败显示简短原因，重试和跳过后仍可按次查看脱敏详情', async () => {
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { ...global.appearance, theme: 'light', background: null } } })
  settlementError = `请求频率过高 Bearer secret-token ${'服务诊断信息'.repeat(100)}请求编号 A123`
  await command({ type: 'send', ...await target(), text: '确认体力。' })
  await expect.poll(current).toBe('failed')
  const dock = page.locator('#session-status')
  const notice = dock.getByRole('alert')
  await expect(page.locator('.workspace-body')).toHaveAttribute('data-theme', 'light')
  await expect(notice).toContainText(/接口错误.*请求频率过高.*详情见本轮/)
  await expect(notice).not.toContainText('A123')
  const first = (await load()).statusPanel!.current!
  expect(first.issue).toContain('请求编号 A123')
  expect(first.issue).not.toContain('secret-token')
  expect(requests).toHaveLength(2)

  const background = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#192537'; ctx.fillRect(0, 0, 300, 150)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  const config = (await load()).global
  await command({ type: 'global.save', config: { ...config, appearance: { ...config.appearance, theme: 'dark', background } } })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 690))
  await page.reload(); await openSession(page, '面板会话')
  await expect(page.locator('.workspace-body')).toHaveAttribute('data-theme', 'dark')
  await expect(notice).toContainText('请求频率过高')
  settlementError = undefined
  changes = [{ field: 'hp', value: 900 }]
  await dock.getByRole('button', { name: '只重试结算' }).press('Enter')
  await expect(notice).toContainText(/参数校验失败.*体力.*900/)
  await expect(notice).not.toContainText('请求频率过高')
  await dock.getByRole('button', { name: '跳过，保留原状态' }).press('Space')
  await expect.poll(current).toBe('skipped')
  await page.reload(); await openSession(page, '面板会话')
  await expect(notice).toHaveCount(0)
  const row = page.locator(`[data-message-id="${first.messageId}"]`)
  await row.getByRole('button', { name: /状态变化/ }).press('Enter')
  const details = row.locator('.status-reply-panel .thinking-text')
  await expect(details).toContainText(/第 1 次结算未完成.*请求编号 A123.*第 2 次结算未完成.*参数校验失败/s)
  await expect(details).not.toContainText('secret-token')
  await details.press('End')
  await expect.poll(() => details.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  for (const container of [details, row, page.locator('.message-list')]) {
    expect(await container.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  }
  expect((await load()).statusPanel?.values.hp).toBe(72)
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[2])).not.toContain('请求编号 A123')
})

test('越界提议不会部分保存，可用同一回复单独重试或跳过', async () => {
  changes = [{ field: 'scene', value: '战斗' }, { field: 'hp', value: 900 }]
  await command({ type: 'send', ...await target(), text: '继续。' })
  await expect.poll(current).toBe('failed')
  const before = await load()
  expect(before.session!.messages.at(-1)?.text).toBe(reply)
  expect(before.statusPanel?.values).toMatchObject({ hp: 72, scene: '日常' })
  await expect(command({ type: 'generate', ...await target() })).rejects.toThrow('请先重试或跳过')
  await page.getByRole('button', { name: '收起状态面板', exact: true }).click()
  await expect(page.locator('#session-status iframe')).not.toBeVisible()
  await expect(page.getByText(/状态未结算/)).toBeVisible()
  changes = [{ field: 'hp', value: 52 }]
  await page.getByRole('button', { name: '只重试结算' }).click()
  await settle()
  expect(requests).toHaveLength(3)
  const retried = await load()
  expect(retried.statusPanel?.values.hp).toBe(52)
  expect(retried.statusPanel?.current?.issue).toBeUndefined()
  expect(retried.statusPanel?.current?.previousIssues).toEqual([before.statusPanel!.current!.issue])
  expect(retried.session!.messages).toEqual(before.session!.messages)

  holdSettlement = true
  await command({ type: 'generate', ...await target() })
  await expect.poll(current).toBe('pending')
  const indicator = page.getByRole('button', { name: '面板会话', exact: true }).locator('.session-run-indicator')
  await expect(indicator).toHaveAttribute('data-phase', 'settling')
  const pending = (await load()).statusPanel!.current!
  expect((await load()).session!.messages.at(-1)?.text).toBe(reply)
  await command({ type: 'stop', sessionId, runId: pending.runId })
  await expect.poll(current).toBe('failed')
  await expect(indicator).toHaveCount(0)
  await command({ type: 'status.skip', ...await target(), runId: pending.runId })
  expect((await load()).statusPanel?.current?.state).toBe('skipped')
  expect((await load()).statusPanel?.values.hp).toBe(52)
})

test('结算用完当前运行剩余预算，续写只读取新增正文', async () => {
  const before = await load()
  await command({ type: 'global.save', config: { ...before.global, runBudget: { requests: 1 } } })
  changes = [{ field: 'hp', value: 50 }]
  await command({ type: 'send', ...await target(), text: '抵达车站。' })
  await expect.poll(current).toBe('failed')
  expect(requests).toHaveLength(1)
  const pending = (await load()).statusPanel!.current!
  expect(pending.issue).toContain('预算不足')
  await command({ type: 'status.retry', ...await target(), runId: pending.runId })
  await settle()
  expect(requests).toHaveLength(2)
  expect((await load()).statusPanel?.values.hp).toBe(50)

  const global = (await load()).global
  await command({ type: 'global.save', config: { ...global, runBudget: { requests: 2 } } })
  reply = ' 随后恢复 20 点体力。'; changes = [{ field: 'hp', value: 70 }]
  await command({ type: 'continue', ...await target(), messageId: pending.messageId })
  await expect.poll(async () => (await load()).statusPanel?.values.hp).toBe(70)
  expect(requests).toHaveLength(4)
  expect(JSON.parse(requests[3].messages.at(-1)!.content)).toMatchObject({ initial: { hp: 50 }, reply, user: null })
  expect((await load()).session!.messages.at(-1)?.text).toBe(`她赶到了栈桥。${reply}`)
})

test('设计超时留空可手动停止，填入配置后才会自动超时', async () => {
  holdDesign = true
  expect((await load()).global.operationTimeouts).toBeUndefined()
  // 如果仍使用旧的固定时限，本测试会立即失败，无需等 180 秒。
  await app.evaluate(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    AbortSignal.timeout = (ms) => ms === 180_000 ? AbortSignal.abort(new DOMException('旧时限', 'TimeoutError')) : timeout(ms)
  })
  const settings = await openLibrary()
  await settings.getByRole('button', { name: '新建状态面板' }).click()
  const dialog = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  await dialog.getByLabel('用 AI 设计面板').fill('测试显式超时')
  await dialog.getByRole('button', { name: '从空白生成' }).click()
  await expect.poll(() => requests.length).toBe(1)
  await dialog.getByRole('button', { name: '停止设计' }).click()
  await expect(dialog.getByRole('alert')).toContainText('设计已停止')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await settings.getByRole('button', { name: '运行预算', exact: true }).click()
  await settings.locator('summary').filter({ hasText: '其他操作超时' }).click()
  const timeout = settings.getByLabel('状态面板设计总超时（秒）', { exact: true })
  await expect(timeout).toHaveValue('')
  await timeout.fill('0.2')
  await settings.getByRole('button', { name: '保存并继续' }).click()
  await expect.poll(async () => (await load()).global.operationTimeouts?.statusDesign).toBe(200)
  await settings.getByRole('button', { name: '状态面板库', exact: true }).click()
  await settings.getByRole('button', { name: '新建状态面板' }).click()
  await dialog.getByLabel('用 AI 设计面板').fill('测试显式超时')
  await dialog.getByRole('button', { name: '从空白生成' }).click()
  await expect(dialog.getByRole('alert')).toContainText('达到已配置的状态面板设计超时')
  await expect(dialog.getByRole('button', { name: '应用到库草稿' })).toBeDisabled()
})

test('自定义面板直接排版字段、资源和动作，长说明不改变列宽，本轮按钮按版本执行', async () => {
  const { global } = await load()
  const group = global.statusPanels![0]
  group.fields.push({ id: 'bag', label: '行囊', kind: 'list', initial: ['地图', '<b>票根</b>'], model: false })
  group.actions = [
    { id: 'ask', label: '问路', effect: { kind: 'chat.draft', text: '请问怎么去码头？'.repeat(6) } },
    { id: 'rest', label: '休息', effect: { kind: 'status.change', changes: [{ field: 'hp', value: 100 }] } },
  ]
  group.modelActions = ['chat.send']
  group.styles[0].html = `<header><panel-resources type="text" sources="name" label="姓名"><b><panel-value></panel-value></b></panel-resources></header>
    <ul><template panel-each="field.bag"><li panel-text="item"></li></template></ul>
    <div panel-meter="hp"><i></i></div><span panel-text="field.hp"></span>
    <nav><template panel-each="actions.fixed"><button panel-action><b panel-text="action.label"></b><small panel-text="action.description"></small></button></template></nav>
    <footer><template panel-each="actions.reply"><button panel-action panel-text="action.label"></button><p panel-text="action.description"></p></template></footer>`
  group.styles[0].css = `nav {display:grid;grid-template-columns:1fr 1fr;gap:10px} nav button {min-width:0;overflow-wrap:anywhere}
    small {display:block} [role=meter] i {display:block;width:var(--status-meter-percent);height:3px;background:red}`
  await command({ type: 'global.save', config: global })
  await page.reload(); await openSession(page, '面板会话')
  const frame = page.getByRole('region', { name: '初始状态面板' }).frameLocator('iframe')
  await expect(frame.locator('[data-layout-root]')).toHaveCSS('display', 'block')
  await expect(frame.locator('header > b')).toHaveText('面板实体')
  await expect(frame.locator('ul > li')).toHaveText(['地图', '<b>票根</b>'])
  const buttons = frame.locator('nav > button')
  await expect(buttons).toHaveCount(2)
  await expect(buttons.first().locator('small')).toContainText('请问怎么去码头？'.repeat(6))
  const widths = await buttons.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width))
  expect(Math.abs(widths[0] - widths[1])).toBeLessThan(1)
  await buttons.last().press('Enter')
  await expect(frame.locator('span[data-field="hp"]')).toHaveText('100')
  await expect(frame.getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '100')
  await expect(buttons.last()).toBeDisabled()
  await expect(buttons.last()).toHaveAccessibleDescription('当前状态无需调整')
  await expect(buttons.last().locator('small')).toHaveText('当前状态无需调整')
  expect((await load()).statusPanel?.values.hp).toBe(100)
  expect(requests).toHaveLength(0)
  declaredActions = [{ id: 'ask', label: '找向导', effect: { kind: 'chat.send', text: '我在码头找向导。' } }]
  await command({ type: 'generate', ...await target() })
  const latest = page.getByRole('region', { name: '当前状态面板 · 港口面板' }).frameLocator('iframe')
  await expect(latest.locator('footer > p')).toHaveText('发送：我在码头找向导。')
  await latest.locator('footer > button').press('Enter')
  await expect.poll(async () => (await load()).session!.messages.at(-2)?.text).toBe('我在码头找向导。')
  await expect.poll(async () => (await load()).active.length).toBe(0)
  await expect(latest.locator('footer > button')).toHaveCount(0)
})

test('面板用 CSS 切换单双栏，换肤不能改字段、扣减规则或执行权限', async () => {
  const original = statusPanelSchema.parse({
    fields: [
      { id: 'task', label: '任务', kind: 'text', initial: '练习', model: false },
      { id: 'count', label: '次数', kind: 'number', min: 0, max: 2, initial: 2, model: false },
    ],
    actions: [{ id: 'practice', label: '练习', requirements: [{ when: { field: 'count', op: 'gte', value: 1 }, reason: '次数已用完' }],
      effect: { kind: 'status.change', changes: [{ field: 'count', delta: -1 }], event: '练习一次', generateReply: true } }],
    html: `<header panel-text="field.task"></header><panel-resources type="image" label="配图"></panel-resources>
      <div panel-meter="count"><i></i></div><nav><template panel-each="actions.fixed"><button panel-action panel-text="action.label"></button><small panel-text="action.reason"></small></template></nav>`,
    css: `[data-layout-root] { display: grid; grid-template-areas: 'task image' 'meter image' 'actions image'; }
      header { grid-area: task; } section { grid-area: image; min-height: 40px; } [role=meter] { grid-area: meter; } nav { grid-area: actions; }
      @container status-panel (max-width: 420px) { [data-layout-root] { grid-template-areas: 'task' 'image' 'meter' 'actions'; } }`,
  })
  const settings = await openLibrary()
  await settings.getByLabel('选择状态面板 JSON 文件').setInputFiles({ name: '布局测试.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)) })
  const dialog = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  const frame = dialog.frameLocator('iframe'), root = frame.locator('[data-layout-root]')
  await expect(root).toHaveCSS('grid-template-areas', /"task image"/u)
  const narrow = dialog.getByRole('button', { name: '窄窗口' })
  await narrow.click(); await expect(root).toHaveCSS('grid-template-areas', /"task" "image"/u)
  await expect(root.getByRole('region', { name: '配图' })).toBeVisible()
  await narrow.click()
  const css = `${original.css}\n@container status-panel (min-width: 421px) { [data-layout-root] { grid-template-areas: 'image actions' 'image task' 'image meter'; } }`
  drafts.push({ css, fields: [] }, { css })
  await dialog.getByLabel('用 AI 设计面板').fill('保留字段与动作规则，把配图放到左侧，把练习按钮放在任务上方。')
  await dialog.getByRole('button', { name: '基于当前面板修改' }).click()
  await expect(root).toHaveCSS('grid-template-areas', /"image actions" "image task"/u)
  expect(requests).toHaveLength(2)
  expect(JSON.parse(requests[1].messages.at(-1)!.content).error).toContain('fields')
  const meter = frame.getByRole('meter'), inspect = frame.getByRole('button', { name: '练习', exact: true })
  expect((await inspect.boundingBox())!.y).toBeLessThan((await root.locator('header').boundingBox())!.y)
  await expect(inspect).toHaveAttribute('data-generate-reply', 'true')
  for (const value of ['1', '0']) { await inspect.click(); await expect(meter).toHaveAttribute('aria-valuenow', value) }
  await expect(inspect).toBeDisabled(); await expect(frame.getByText('次数已用完')).toBeVisible()
  expect(requests).toHaveLength(2)
  await dialog.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  const group = (await load()).global.statusPanels!.find(g => g.styles.some(s => s.name === '布局测试'))!
  expect(group.fields).toEqual(original.fields); expect(group.actions).toEqual(original.actions)
  expect(group.styles[0]).toMatchObject({ css, html: original.html })
})

test('库里从零生成和迭代，只在主动选择时发送已保存角色设定', async () => {
  const settings = await openLibrary()
  await settings.getByRole('button', { name: '新建状态面板' }).click()
  const dialog = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  const editor = dialog.getByTestId('status-panel-editor')
  const options = editor.locator('summary').filter({ hasText: '生成选项' })
  await expect(editor.getByLabel('角色设定素材')).toBeHidden()
  await options.press('Enter')
  await expect(editor.getByLabel('角色设定素材')).toHaveValue('')
  const invalid = { fields: sample.fields, layout: [{ kind: 'meter', field: 'hp' }] }
  const revised = { html: '<header>馆长的批注</header><panel-field ref="objective"></panel-field><panel-resources type="image" label="会话图集" sources="portrait reply"></panel-resources>' }
  const css = `[data-layout-root] { padding: 12px; background: radial-gradient(at left top, var(--status-line), transparent); }
    [data-field="hp"] { border-inline-start: 3px solid var(--status-accent); }
    button { letter-spacing: 3px; } html[data-theme="dark"] [data-layout-root] { padding: 16px; }`
  const styled = { ...sample, css }
  drafts.push(invalid, styled, revised)
  const frame = editor.frameLocator('iframe')
  await editor.getByLabel('使用 JSON Schema 约束输出（需接口支持）').check()
  await options.press('Enter')
  await editor.getByLabel('用 AI 设计面板').fill('给我设计一张状态面板')
  await editor.getByRole('button', { name: '从空白生成' }).click()
  await expect(frame.getByText('港口仪表', { exact: true })).toBeVisible()
  const gear = frame.getByText('装备与随身物品', { exact: true })
  await expect(frame.getByText('木箱与行囊')).toBeHidden()
  await gear.press('Enter')
  await expect(frame.getByText('木箱与行囊')).toBeVisible()
  await gear.click()
  await expect(frame.getByText('木箱与行囊')).toBeHidden()
  await expect(frame.locator('[data-layout-root]')).toHaveCSS('background-image', /radial-gradient/u)
  await expect(frame.locator('[data-field="hp"]')).toHaveCSS('border-inline-start-width', '3px')
  await editor.getByRole('combobox', { name: '主题', exact: true }).selectOption('dark')
  await expect(frame.locator('[data-layout-root]')).toHaveCSS('padding', '16px')
  const input = (index: number) => JSON.parse(requests[index].messages.at(-1)!.content)
  expect(requests[0].response_format?.type).toBe('json_schema')
  const guidance = requests[0].messages.find(({ role }) => role === 'system')!.content
  expect(guidance).toContain('不继承 model')
  expect(guidance).toContain('sources="portrait reply"')
  expect(statusPanelSchema.safeParse(JSON.parse(guidance.split('完整示例：')[1])).success).toBe(true)
  expect(input(0)).not.toHaveProperty('current')
  expect(input(0)).not.toHaveProperty('character')
  expect(input(1).error).toContain('不支持旧版状态面板布局')
  expect(JSON.parse(input(1).rejected)).toEqual(invalid)
  expect(input(1)).not.toHaveProperty('character')

  await editor.getByLabel('样例').selectOption('alternate')
  await expect(frame.getByText('战斗警戒', { exact: true })).toBeVisible()
  const narrow = editor.getByRole('button', { name: '窄窗口' })
  await narrow.press('Space')
  await expect(narrow).toHaveAttribute('aria-pressed', 'true')
  await editor.locator('.status-style-frame').scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('css-preview-narrow-dark.png'))
  expect(requests).toHaveLength(2)
  await options.click()
  await editor.getByLabel('角色设定素材').selectOption({ label: '面板实体 · 馆长' })
  await editor.getByText('查看将发送的角色素材').click()
  await expect(editor.getByText(/角色名称：馆长/u)).toBeVisible()
  await options.click()
  await expect(editor.getByLabel('角色设定素材')).toBeHidden()
  await expect(options.getByText('将发送角色设定：面板实体 · 馆长')).toBeVisible()
  await editor.getByLabel('下一步想怎么改？').fill('显示馆长的批注和任务。图集只收立绘和会话插画，不收头像或背景。')
  await editor.getByRole('button', { name: '继续修改当前草稿' }).click()
  await expect(frame.getByText('馆长的批注', { exact: true })).toBeVisible()
  await expect(frame.getByRole('meter')).toHaveCount(0)
  await expect(frame.getByText(sample.fields[1].initial as string)).toBeVisible()
  const scopePreview = editor.getByText('自动接管 · 会话图集（图片）：实体立绘、会话产出')
  await expect(scopePreview).toBeVisible()
  await editor.locator('.status-style-frame').scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('resource-scope-preview.png'))
  expect(input(2).current).toEqual(styled)
  expect(input(2).character).toContain('CHARACTER_MATERIAL')
  expect(input(2).character).not.toMatch(/OPENING_NOT_FOR_DESIGN|OTHER_MODULE_NOT_FOR_DESIGN/u)
  await dialog.getByLabel('状态面板名称').fill('馆长的批注')
  await dialog.getByRole('button', { name: '应用到库草稿' }).click()
  expect((await load()).global.statusPanels).toHaveLength(1)
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect.poll(async () => (await load()).global.statusPanels?.length).toBe(2)
  const empty = await command({ type: 'entity.create', name: '空白实体', presetId: null })
  if (empty.kind !== 'entity') throw new Error('未创建空白实体')
  await page.reload()
  await openEntityModules(page, '空白实体')
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '添加模块', exact: true })
  await expect(picker.getByRole('button', { name: '添加行程仪表' })).toHaveCount(0)
  await picker.getByRole('button', { name: '添加状态面板', exact: true }).click()
  const emptyEditor = page.getByRole('dialog', { name: '空白实体 · 实体设置' })
  await expect(emptyEditor.getByLabel('使用状态面板')).toHaveValue('')
  await emptyEditor.getByLabel('使用状态面板').selectOption({ label: '馆长的批注' })
  await emptyEditor.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(emptyEditor).not.toBeVisible()
  const created = await command({ type: 'session.create', entityId: empty.id, title: '继承面板的新会话' })
  if (created.kind !== 'session') throw new Error('未创建继承会话')
  const inherited = await page.evaluate((id) => window.chatsupiChat.load(id), created.id)
  expect(inherited.statusPanel?.name).toBe('馆长的批注')
  await openSession(page, '面板会话')
  await chooseStyle('馆长的批注')
  await openInitialStatus('馆长的批注')
  const initial = page.getByRole('region', { name: '初始状态面板', exact: true })
  await expect(initial.frameLocator('iframe[title="馆长的批注"]').getByText('馆长的批注', { exact: true })).toBeVisible()
  expect((await load()).statusPanel?.design).toMatchObject({ fields: sample.fields, html: revised.html })
})

for (const mode of ['metrics', 'images'] as const) test(`设计器用宽窄样例复核外观（${mode}）`, async () => {
  const settings = await openLibrary()
  await settings.getByRole('button', { name: '新建状态面板' }).click()
  const dialog = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  await dialog.getByText('生成选项', { exact: true }).click()
  await dialog.getByRole('checkbox', { name: '让模型复核宽窄预览' }).check()
  await dialog.getByLabel('复核材料').selectOption(mode)
  const html = '<div class="wide">排版试稿</div><panel-field ref="hp"></panel-field>'
  const revised = '<details open><summary>复核后的版面</summary><panel-field ref="hp"></panel-field></details>'
  drafts.push({ ...sample, html, css: '.wide { min-width: 500px }' }, { html: revised, css: '' })
  await dialog.getByLabel('用 AI 设计面板').fill('修正窄窗口布局')
  await dialog.getByRole('button', { name: '从空白生成' }).click()
  await expect(dialog.frameLocator('iframe').getByText('复核后的版面')).toBeVisible()
  expect(requests).toHaveLength(2)
  const content = requests[1].messages.at(-1)!.content as string | { type: string; text?: string }[]
  const feedback = JSON.parse(typeof content === 'string' ? content : content[0].text!)
  expect(feedback).toMatchObject({ mode: 'appearance', current: { html, fields: sample.fields }, preview: [
    { width: 640, height: expect.any(Number), overflowPixels: 0 }, { width: 320, height: expect.any(Number), overflowPixels: 180 },
  ] })
  if (mode === 'images') {
    const image = { type: 'image_url', image_url: expect.objectContaining({ url: expect.stringMatching(/^data:image\/png;base64,/u) }) }
    expect(content).toEqual([{ type: 'text', text: expect.any(String) }, image, image])
  } else expect(typeof content).toBe('string')
  expect(JSON.stringify(requests[1])).not.toMatch(/OPENING_NOT_FOR_DESIGN|OTHER_MODULE_NOT_FOR_DESIGN|CHARACTER_MATERIAL/u)
})

test('导入和另存样式可在实体选择，会话沿用且同组不改状态或模型输入', async () => {
  changes = [{ field: 'hp', value: 40 }]
  await command({ type: 'send', ...await target(), text: '进入夜班。' })
  await settle()
  const baseline = (await load()).statusPanel!
  const preview = () => page.evaluate(async (sessionId) => {
    const { session } = await window.chatsupiChat.load(sessionId)
    const result = await window.chatsupiChat.previewInput({ type: 'generate', sessionId, version: session!.version })
    if (!result.ok) throw new Error(result.error)
    return result.messages
  }, sessionId)
  const messages = await preview()
  const settings = await openLibrary()
  await settings.getByRole('button', { name: /港口面板/ }).click()
  await settings.getByRole('button', { name: '另存为样式', exact: true }).click()
  const copy = page.getByRole('dialog', { name: '另存为样式' })
  await copy.getByLabel('状态面板名称').fill('同组新外观')
  await copy.getByText('手动编辑设计配置').click()
  await copy.locator('.status-config-source').fill(JSON.stringify({ ...sample, html: '<header>新的外观</header>', css: 'header { font-weight: 600 }' }))
  await copy.getByRole('button', { name: '应用到草稿', exact: true }).click()
  await copy.getByRole('button', { name: '应用到库草稿', exact: true }).click()
  await settings.getByRole('button', { name: '返回状态面板库' }).click()
  await expect(settings.getByRole('button', { name: /同组新外观/ })).toBeVisible()
  const css = `[data-field="hp"] { padding: 8px; background-image: linear-gradient(90deg, var(--status-line), transparent) }
    @media (max-width: 360px) { [data-field="hp"] { background-image: url(./app-icon.png) } }`
  await settings.locator('input[type=file]').setInputFiles({ name: '文件导入.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...sample, css })) })
  const imported = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  await expect(imported.getByLabel('状态面板名称')).toHaveValue('文件导入')
  const host = imported.locator('iframe')
  await expect(host.contentFrame().getByRole('meter')).toBeVisible()
  await host.evaluate((element: HTMLIFrameElement) => {
    element.contentDocument!.addEventListener('securitypolicyviolation', (event) => { element.dataset.blocked = event.effectiveDirective })
  })
  await imported.getByRole('button', { name: '窄窗口' }).click()
  await expect(host).toHaveAttribute('data-blocked', 'img-src')
  await imported.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).not.toBeVisible()

  await chooseStyle('同组新外观')
  await expect(page.frameLocator('iframe[title="同组新外观"]').getByText('新的外观', { exact: true })).toHaveCSS('font-weight', '600')
  const same = (await load()).statusPanel!
  expect(same.instanceId).toBe(baseline.instanceId)
  expect(same.groupId).toBe(baseline.groupId)
  expect(same.values.hp).toBe(40)
  expect(await preview()).toEqual(messages)
  await chooseStyle('文件导入')
  const other = (await load()).statusPanel!
  expect(other.groupId).not.toBe(baseline.groupId)
  expect(other.values.hp).toBe(72)
  const context = await openInitialStatus('文件导入')
  await expect(context.frameLocator('iframe[title="文件导入"]').locator('[data-field="hp"]')).toHaveCSS('padding', '8px')
  await context.getByRole('button', { name: '关闭上下文' }).click()
  const entry = (await load()).session!.context.entries.find((item) => item.source.kind === 'module' && item.source.instanceId === baseline.instanceId)!
  await command({ type: 'entry.save', ...await target(), entryId: entry.id, enabled: true, override: 'STATUS_OVERRIDE', mode: { kind: 'system' } })
  expect(JSON.stringify(await preview())).toContain('STATUS_OVERRIDE')
  await chooseStyle('不使用状态面板')
  await expect.poll(async () => (await load()).statusPanel).toBeNull()
  expect(JSON.stringify(await preview())).not.toContain('STATUS_OVERRIDE')
  await chooseStyle('港口面板')
  expect(JSON.stringify(await preview())).toContain('STATUS_OVERRIDE')
  expect((await load()).statusPanel?.values.hp).toBe(40)
  const { global } = await load()
  await expect(command({ type: 'global.save', config: { ...global, statusPanels: [] } })).rejects.toThrow('正在引用的状态面板')
})

test('超过八个固定按钮可以导入、继续设计、手动编辑并保存到会话使用', async () => {
  const action = (n: number) => ({ id: `route_${n}`, label: `航线 ${n}`, effect: { kind: 'chat.draft' as const, text: `查看航线 ${n}。` } })
  const imported = Array.from({ length: 9 }, (_, i) => action(i + 1))
  const settings = await openLibrary()
  await settings.getByLabel('选择状态面板 JSON 文件').setInputFiles({ name: '航线图.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...sample, actions: imported })) })
  const editor = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  const buttons = editor.frameLocator('iframe').getByRole('group', { name: '面板动作' }).getByRole('button')
  await expect(buttons).toHaveCount(9)

  const generated = [...imported, action(10)]
  drafts.push({ actions: generated })
  await editor.getByLabel('继续修改时允许调整动作和对话联动').check()
  await editor.getByText('生成选项', { exact: true }).click()
  await editor.getByLabel('使用 JSON Schema 约束输出（需接口支持）').check()
  await editor.getByLabel('用 AI 设计面板').fill('保留原来的九条航线，加上第十条。')
  await editor.getByRole('button', { name: '基于当前面板修改' }).click()
  await expect(buttons).toHaveCount(10)
  const format = requests[0].response_format
  expect(format).toMatchObject({ type: 'json_schema', json_schema: { schema: { properties: { actions: { type: 'array' } } } } })
  expect(format).not.toHaveProperty('json_schema.schema.properties.actions.maxItems')
  expect(JSON.parse(requests[0].messages.at(-1)!.content).current.actions).toEqual(imported)
  expect(requests[0].messages[0].content).not.toContain('actions 最多 8 项')

  const edited = [...imported, { ...action(10), label: '夜航' }]
  await editor.getByText('手动编辑设计配置').click()
  await editor.getByLabel('设计 JSON').fill(JSON.stringify({ ...sample, actions: edited }))
  await editor.getByRole('button', { name: '应用到草稿', exact: true }).click()
  await editor.getByRole('button', { name: '应用到库草稿', exact: true }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).not.toBeVisible()
  await chooseStyle('航线图')
  await app.close(); await launch(); await openSession(page, '面板会话')
  expect((await load()).statusPanel?.design.actions).toEqual(edited)
  await page.getByRole('region', { name: '初始状态面板' }).frameLocator('iframe').getByRole('button', { name: '夜航' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('查看航线 10。')
})

test('交互面板：试用不会写入会话，正式动作保存属性并参与下一次生成', async () => {
  const settings = await openLibrary()
  await settings.getByRole('button', { name: '新建状态面板' }).click()
  const editor = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  await editor.getByRole('button', { name: '试用旅行角色卡' }).click()
  const preview = editor.frameLocator('iframe')
  const travel = preview.getByRole('button', { name: '赶路', exact: true })
  await expect(travel).toBeDisabled()
  await expect(travel).toHaveAccessibleDescription('至少需要 3 点体力')
  const restSlot = preview.locator('[data-kind="actions"]')
  await expect(restSlot.locator('..').getByRole('meter', { name: '体力' })).toBeVisible()
  await restSlot.getByRole('button', { name: '短休', exact: true }).press('Enter')
  await expect(travel).toBeEnabled()
  await expect(preview.getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '4')
  await editor.getByText('查看试用状态如何进入对话', { exact: true }).click()
  await expect(editor.locator('pre').filter({ hasText: '已由用户执行' })).toContainText('在驿站消耗一份补给')
  await editor.getByRole('button', { name: '重置试用' }).click()
  await editor.getByText('调整预览数据', { exact: true }).click()
  await editor.getByRole('slider', { name: '补给', exact: true }).press('Home')
  await expect(preview.getByRole('button', { name: '短休', exact: true })).toHaveAccessibleDescription('需要 1 份补给')
  expect(requests).toHaveLength(0)
  expect((await load()).statusPanel?.values).toMatchObject({ hp: 72 })
  await editor.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).not.toBeVisible()
  await openEntityModules(page, '面板实体')
  const entitySettings = page.getByRole('dialog', { name: /实体设置$/u })
  await entitySettings.getByRole('button', { name: '配置状态面板', exact: true }).click()
  await entitySettings.getByLabel('使用状态面板').selectOption({ label: '旅行角色卡' })
  await entitySettings.getByText('实体初始属性', { exact: true }).click()
  await entitySettings.getByRole('spinbutton', { name: '补给', exact: true }).fill('3')
  await entitySettings.getByRole('button', { name: '保存实体', exact: true }).click()
  const panel = page.getByRole('region', { name: '初始状态面板', exact: true })
  const surface = panel.frameLocator('iframe')
  const before = await load()
  const instance = before.statusPanel!
  await expect(surface.getByRole('button', { name: '短休', exact: true })).toHaveCount(1)
  await expect(surface.locator('[data-kind="actions"]').getByRole('button', { name: '短休', exact: true })).toBeVisible()
  await expect(surface.locator('.status-operation-strip').getByRole('button', { name: '赶路', includeHidden: true })).toHaveCount(1)
  await expect(command({ type: 'status.action', ...await target(), instanceId: instance.instanceId, groupId: instance.groupId,
    entityRevision: instance.entityRevision, globalRevision: before.global.revision, actionId: 'travel' })).rejects.toThrow('至少需要 3 点体力')
  await surface.getByRole('button', { name: '短休', exact: true }).press('Enter')
  await expect(surface.getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '4')
  await surface.getByText('最近动作 · 短休', { exact: true }).click()
  await expect(surface.getByText('补给：3 → 2、体力：2 → 4')).toBeVisible()
  const after = await load()
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(after.statusPanel?.values).toMatchObject({ supplies: 2, energy: 4 })
  expect(requests).toHaveLength(0)
  const other = await command({ type: 'session.create', entityId, title: '另一段旅行' })
  if (other.kind !== 'session') throw new Error('未创建第二段会话')
  expect((await inspectChat(page, other.id)).statusPanel?.values).toMatchObject({ supplies: 3, energy: 2 })
  await captureWindow(app, test.info().outputPath('interactive-travel-panel.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(500, 640))
  await expect(surface.getByRole('button', { name: '赶路', exact: true })).toBeVisible()
  await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth && window.innerWidth <= 510)).toBe(true)
  await captureWindow(app, test.info().outputPath('interactive-travel-panel-narrow.png'))
  reply = '驿站的商队正在为出发做准备。\n\n'.repeat(16) + '短休已经完成。后来搬运木箱，又消耗 1 点体力。'
  changes = [{ field: 'energy', delta: -1 }]
  await command({ type: 'generate', ...await target() })
  await settle()
  expect(requests).toHaveLength(2)
  const input = JSON.stringify(requests[0].messages)
  expect(input).toContain('在驿站消耗一份补给，完成短休')
  expect(input).not.toContain('角色目前容易疲劳')
  expect(JSON.parse(requests[1].messages.at(-1)!.content)).toMatchObject({ initial: { supplies: 2, energy: 4 },
    alreadyApplied: [{ label: '短休', changes: [{ field: 'supplies', before: 3, value: 2 }, { field: 'energy', before: 2, value: 4 }] }] })
  const saved = await load()
  expect(saved.statusPanel?.values).toMatchObject({ supplies: 2, energy: 3 })
  const latest = page.getByRole('region', { name: '当前状态面板 · 旅行角色卡', exact: true })
  await expect(panel).toHaveCount(0)
  const currentTravel = latest.frameLocator('iframe').getByRole('button', { name: '赶路', exact: true })
  await expect(currentTravel).toBeVisible()
  await latest.getByRole('button', { name: '收起状态面板' }).click()
  await latest.getByRole('button', { name: '展开状态面板' }).press('Enter')
  await expect(latest.getByRole('button', { name: '收起状态面板' })).toBeFocused()
  await currentTravel.scrollIntoViewIfNeeded()
  await expect(currentTravel).toBeInViewport({ ratio: 1 })
  const previous = page.locator(`[data-message-id="${saved.statusPanel!.current!.messageId}"]`)
  reply = '山路就在前方。'; changes = []
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanel?.turns.length).toBe(2)
  await previous.getByRole('button', { name: /状态变化/ }).click()
  await previous.getByRole('button', { name: '旅行角色卡快照' }).click()
  await expect(previous.frameLocator('iframe').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '3')
  await expect(previous.frameLocator('iframe').getByRole('group', { name: '面板动作' })).toHaveCount(0)
  await latest.frameLocator('iframe').getByRole('button', { name: '赶路', exact: true }).click()
  await expect(latest.frameLocator('iframe').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '0')
  expect((await load()).statusPanel?.values.position).toBe('山道')
  await expect(latest.frameLocator('iframe').getByRole('button', { name: '短休', includeHidden: true })).toBeDisabled()
  await app.close(); await launch()
  expect((await load()).statusPanel?.values).toMatchObject({ supplies: 2, energy: 0, position: '山道' })
})

test('固定动作和本轮选项共用状态面板，选择直接提交并生成回复', async () => {
  const terminal = '交互测试'
  const imported = statusPanelSchema.parse({
    modelActions: ['chat.send'],
    fields: [
      { id: 'phase', kind: 'choice', label: '阶段', choices: ['准备', '进行中'], initial: '准备', model: false },
      { id: 'place', kind: 'text', label: '地点', initial: '', model: true },
      { id: 'clock', kind: 'number', label: '时间', min: 0, max: 6, initial: 6, model: true },
      { id: 'vigor', kind: 'number', label: '体力', min: 0, max: 8, initial: 8, model: true },
      { id: 'supplies', kind: 'number', label: '应急包', min: 0, max: 5, initial: 2, model: false },
    ],
    actions: [
      { id: 'board', label: '开始训练', requirements: [{ when: { field: 'phase', op: 'eq', value: '准备' }, reason: '已入场' }],
        effect: { kind: 'status.change', generateReply: true, event: '训练已开始', changes: [{ field: 'phase', value: '进行中' }] } },
      { id: 'switch', label: '改走冒险路线', requirements: [{ when: { field: 'phase', op: 'eq', value: '进行中' }, reason: '请先入场' }],
        effect: { kind: 'chat.draft', text: '改走冒险路线' } },
      { id: 'patch', label: '使用应急包', requirements: [{ when: { field: 'vigor', op: 'lt', value: 8 }, reason: '体力已满' }],
        effect: { kind: 'status.change', changes: [{ field: 'supplies', delta: -1 }, { field: 'vigor', delta: 3, clamp: true }] } },
    ],
    html: '<panel-field ref="vigor" view="meter"></panel-field><panel-actions source="fixed"></panel-actions><panel-actions source="reply"></panel-actions>',
    css: `[data-layout-root] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); background: linear-gradient(135deg, transparent, #bbb) #f5ede1; }
      html[data-theme="dark"] [data-layout-root] { background-color: #25211e; }
      @container status-panel (max-width: 480px) { [data-layout-root] { grid-template-columns: minmax(0, 1fr); } }`,
  })
  const css = `${imported.css}\n[data-kind="actions"] { padding-left: 18px; }\n[data-action="board"], [data-action="patch"], [data-action-source="reply"] { border-radius: 2px; }`
  const settings = await openLibrary()
  await settings.getByLabel('选择状态面板 JSON 文件').setInputFiles({ name: `${terminal}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...imported, css })) })
  const editor = page.getByRole('dialog', { name: '新建状态面板', exact: true })
  const previewFrame = editor.frameLocator('iframe')
  const previewBoard = previewFrame.getByRole('button', { name: '开始训练' })
  const previewButtons = previewFrame.locator('[data-kind="reply-actions"]').getByRole('group', { name: '本轮按钮' })
  await editor.getByText('允许模型声明按钮', { exact: true }).click()
  await expect(editor.getByRole('checkbox', { name: '发送文字' })).toBeChecked()
  await previewButtons.getByRole('button', { name: '查看详情' }).click()
  await expect(previewFrame.getByRole('status')).toHaveText('试用点击：查看详情。未执行。')
  await expect(previewBoard).toHaveCSS('border-radius', '2px')
  await editor.getByText('点击后生成回复', { exact: true }).click()
  const autoReply = editor.getByRole('checkbox', { name: '开始训练', exact: true })
  await autoReply.uncheck()
  await expect(previewBoard).not.toHaveAttribute('data-generate-reply')
  await autoReply.check()
  await expect(previewBoard).toHaveAccessibleDescription('正式会话中会生成回复，试用不调用模型')
  await previewBoard.click()
  await expect(editor.frameLocator('iframe').getByRole('button', { name: '改走冒险路线' })).toBeEnabled()
  expect(requests).toHaveLength(0)
  await editor.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).not.toBeVisible()
  await chooseStyle(terminal)
  const entry = page.getByRole('region', { name: '初始状态面板' })
  const group = entry.frameLocator('iframe').getByRole('group', { name: '面板动作' })
  await expect(group.getByRole('button')).toHaveCount(1)
  await expect(group.getByRole('button', { name: '开始训练' })).toBeVisible()
  await group.locator('summary').filter({ hasText: '暂不可用' }).click()
  await expect(group.getByRole('button', { name: '使用应急包' })).toHaveAccessibleDescription('体力已满')
  await group.locator('summary').filter({ hasText: '暂不可用' }).click()
  const draft = page.getByRole('textbox', { name: '输入消息' })
  await draft.fill('这份草稿不能被发送')
  const board = group.getByRole('button', { name: '开始训练' })
  await expect(board).toHaveAccessibleDescription('执行后生成回复')
  reply = '你来到训练场。'
  declaredActions = [
    { id: 'inspect_sign', label: '查告示牌', effect: { kind: 'chat.send', text: '我去查告示牌。' } },
    { id: 'ask', label: '和她搭话', effect: { kind: 'chat.send', text: '我先问她为什么在等。' } },
    { id: 'check_equipment', label: '查看器材', effect: { kind: 'chat.send', text: '我去查看器材。' } },
  ]
  changes = [{ field: 'place', value: '训练场' }]
  await board.press('Enter')
  await settle()
  await expect(draft).toHaveValue('这份草稿不能被发送')
  const afterEntry = await load()
  expect(afterEntry.session!.messages.map(({ author }) => author)).toEqual(['initial', 'model'])
  expect(afterEntry.statusPanel?.values).toMatchObject({ phase: '进行中', place: '训练场', clock: 6 })
  expect(afterEntry.statusPanel?.replyActions?.map(({ id }) => id)).toEqual(['inspect_sign', 'ask', 'check_equipment'])
  expect(requests[0].tools?.map(({ function: tool }) => tool.name) ?? []).not.toContain('update_panel')
  expect(requests[1].tools?.map(({ function: tool }) => tool.name)).toEqual(['update_panel'])
  expect(JSON.parse(requests[1].messages.at(-1)!.content)).toMatchObject({ reply, alreadyApplied: [{ label: '开始训练' }] })
  const mainRequest = JSON.stringify(requests[0].messages)
  expect(mainRequest).toContain('训练已开始')
  expect(mainRequest).not.toContain('这份草稿不能被发送')
  expect(requests).toHaveLength(2)
  const initial = afterEntry.statusPanel!
  await command({ type: 'status.edit', ...await target(), instanceId: initial.instanceId, groupId: initial.groupId, changes: [{ field: 'vigor', value: 5 }] })
  await page.reload(); await openSession(page, '面板会话')
  const current = page.getByRole('region', { name: `当前状态面板 · ${terminal}` })
  const frame = current.frameLocator('iframe')
  const shell = frame.locator('[data-layout-root]')
  const patch = frame.getByRole('button', { name: '使用应急包' })
  await expect(shell).toHaveCSS('background-image', /linear-gradient/u)
  await expect(shell).toHaveCSS('background-color', 'rgb(245, 237, 225)')
  await expect(frame.locator('[data-kind="actions"]')).toHaveCSS('padding-left', '18px')
  await expect(frame.locator('html')).not.toHaveAttribute('data-scroll')
  await expect(patch).toHaveCSS('border-radius', '2px')
  await expect(current.getByRole('button', { name: '使用应急包' })).toHaveCount(0)
  await patch.scrollIntoViewIfNeeded()
  await expect(patch).toBeInViewport()
  await captureWindow(app, test.info().outputPath('panel-actions.png'))
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { background: null, ...global.appearance, theme: 'dark' } } })
  await page.reload(); await openSession(page, '面板会话')
  await expect(shell).toHaveCSS('background-color', 'rgb(37, 33, 30)')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(500, 640))
  await expect.poll(() => page.evaluate(() => window.innerWidth <= 510)).toBe(true)
  await expect.poll(() => shell.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(shell).toHaveCSS('grid-template-columns', /^\d+(?:\.\d+)?px$/u)
  await patch.scrollIntoViewIfNeeded()
  await expect(patch).toBeInViewport()
  await captureWindow(app, test.info().outputPath('panel-actions-dark-narrow.png'))
  await patch.press('Enter')
  await expect(frame.getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '8')
  expect((await load()).statusPanel?.values.supplies).toBe(1)
  expect(requests).toHaveLength(2)
  const options = frame.locator('[data-kind="reply-actions"]').getByRole('group', { name: '本轮按钮' })
  await expect(frame.locator('[data-layout-root] > [data-kind="reply-actions"]')).toHaveCount(1)
  const inspectNotice = options.getByRole('button', { name: '查告示牌' })
  await expect(inspectNotice).toHaveCSS('border-radius', '2px')
  await expect(options.getByRole('button')).toHaveCount(3)
  const clickDeclared = async (actionId: string) => command({ type: 'status.action', ...await target(), instanceId: initial.instanceId, groupId: initial.groupId,
    runId: initial.current!.runId, actionId, entityRevision: initial.entityRevision, globalRevision: (await load()).global.revision })
  await expect(clickDeclared('receipt')).rejects.toThrow('此回复按钮已不可用')
  reply = '告示牌上写着训练时间。'
  changes = []
  await draft.fill('先留着另一份草稿')
  await inspectNotice.press('Enter')
  await expect.poll(async () => (await load()).session!.messages.at(-1)?.text).toBe(reply)
  await settle()
  await expect(draft).toHaveValue('先留着另一份草稿')
  await expect(options).toHaveCount(0)
  expect(requests).toHaveLength(4)
  expect(requests[2].messages.at(-1)).toMatchObject({ role: 'user', content: '我去查告示牌。' })
  expect((await load()).session!.messages.filter(({ author }) => author === 'user').map(({ text }) => text)).toEqual(['我去查告示牌。'])
  await expect(clickDeclared('ask')).rejects.toThrow('此回复按钮已不可用')
})

test('选项读取定稿而非候选稿，已发生的动作只结算一次，无须按钮确认', async () => {
  const { global, currentEntity: entity, modules } = await load()
  global.statusPanels![0].modelActions = ['chat.send']
  await command({ type: 'global.save', config: global })
  const after = modules.find(({ moduleId }) => moduleId === 'processing-flow')!
  entity!.instances.push({ instanceId: randomUUID(), moduleId: after.moduleId, name: '改写候选稿', enabled: true, configVersion: after.configVersion,
    config: { flow: { before: [], after: [{ id: randomUUID(), name: '定稿', enabled: true, step: { instruction: '按既定结果完成定稿', privateText: '', model: null, triggers: ['send'], condition: null, user: true,
      history: 0, modules: [], raw: true, draft: false, fields: [], outputs: [{ key: '定稿', type: 'text', to: 'draft', retain: false }] } }] } } })
  await command({ type: 'entity.save', ...entity!, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const instanceId = entity!.instances.at(-1)!.instanceId
  if (!(await load()).session!.context.includedInstances.includes(instanceId)) await command({ type: 'module.include', ...await target(), instanceId })
  reply = '你还站在栏杆外，可以选择翻过去。'
  finalized = '你已经翻过栏杆。落地时扭了脚，体力 -1。'
  changes = [{ field: 'hp', delta: -1 }]
  declaredActions = []
  await command({ type: 'send', ...await target(), text: '我翻过栏杆。' })
  await settle()
  const afterRun = await load()
  expect(afterRun.session!.messages.at(-1)?.text).toBe(finalized)
  expect(afterRun.statusPanel?.values.hp).toBe(71)
  expect(afterRun.statusPanel?.replyActions).toBeUndefined()
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[0].tools ?? [])).not.toMatch(/declare_panel_actions|update_panel/u)
  const finish = requests[2]
  expect(finish.tools?.map(({ function: tool }) => tool.name)).toEqual(['update_panel'])
  expect(finish.messages[0].content).toContain('不追认或补记已经发生的事')
  expect(JSON.parse(finish.messages.at(-1)!.content)).toMatchObject({ user: '我翻过栏杆。', reply: finalized })
  expect(JSON.stringify(finish.messages)).not.toContain(reply)
})

test('只启用选项时在定稿后另拟选项，按钮跟随版本并在点击时开启下一轮', async () => {
  const { global } = await load()
  global.statusPanels![0].fields = global.statusPanels![0].fields.map(field => ({ ...field, model: false }))
  global.statusPanels![0].modelActions = ['chat.send']
  await command({ type: 'global.save', config: global })
  reply = '栏杆后有灯光。你还没翻过去。'
  declaredActions = [{ id: 'cross', label: '翻过去看看', effect: { kind: 'chat.send', text: '我试着翻过栏杆。' } }]
  await command({ type: 'generate', ...await target() })
  await settle()
  const first = (await load()).statusPanel!
  expect(first.replyActions).toHaveLength(1)
  expect(requests[1].tools?.map(({ function: tool }) => tool.name)).toEqual(['update_panel'])
  expect(JSON.parse(requests[1].messages.at(-1)!.content).reply).toBe(reply)
  reply = '你绕过围栏，顺利走到门口。'
  const second = await command({ type: 'regenerate', ...await target(), messageId: first.current!.messageId })
  if (second.kind !== 'run') throw new Error('重新生成未启动')
  await expect.poll(async () => (await load()).statusPanel?.current).toMatchObject({ runId: second.id, state: 'applied' })
  expect((await load()).statusPanel?.replyActions).toBeUndefined()
  await page.getByRole('button', { name: '上一个回复版本' }).click()
  await expect.poll(async () => (await load()).statusPanel?.replyActions).toEqual(first.replyActions)
  const draft = page.getByRole('textbox', { name: '输入消息' })
  await draft.fill('还没发的草稿')
  reply = '你翻过了栏杆。'
  await page.getByRole('region', { name: '当前状态面板 · 港口面板', exact: true }).frameLocator('iframe').getByRole('group', { name: '本轮按钮' }).getByRole('button', { name: '翻过去看看' }).click()
  await expect.poll(async () => (await load()).active.length).toBe(0)
  expect((await load()).session!.messages.slice(-2).map(({ text }) => text)).toEqual(['我试着翻过栏杆。', reply])
  await expect(draft).toHaveValue('还没发的草稿')
  expect(requests).toHaveLength(6)
})

test('预算不足以拟定选项时保留正文，不阻塞下一轮', async () => {
  const { global } = await load()
  global.statusPanels![0].fields = global.statusPanels![0].fields.map(field => ({ ...field, model: false }))
  global.statusPanels![0].modelActions = ['chat.send']
  await command({ type: 'global.save', config: { ...global, runBudget: { requests: 1 } } })
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanel?.current?.optionsIssue).toContain('预算不足')
  expect((await load()).statusPanel?.current?.state).toBe('applied')
  expect(requests).toHaveLength(1)
  await expect.poll(async () => (await load()).active.length).toBe(0)
  await command({ type: 'send', ...await target(), text: '继续。' })
  await expect.poll(async () => (await load()).active.length).toBe(0)
  expect(requests).toHaveLength(2)
})

test('拒绝用动态按钮扣数，保留结算，授权的设置开关点击后不生成回复', async () => {
  const { global } = await load()
  global.statusPanels![0].fields.push({ id: 'tactic', label: '行事方式', kind: 'choice', initial: '稳妥', choices: ['稳妥', '冒险'], model: false, modelAction: true })
  global.statusPanels![0].modelActions = ['status.change']
  await command({ type: 'global.save', config: global })
  reply = '你已经攀上栈桥，体力 -1。'
  changes = [{ field: 'hp', delta: -1 }]
  declaredActions = [{ id: 'climb', label: '确认攀爬并扣体力', effect: { kind: 'status.change', changes: [{ field: 'hp', delta: -1 }] } }]
  await command({ type: 'generate', ...await target() })
  await settle()
  expect((await load()).statusPanel?.values.hp).toBe(71)
  expect((await load()).statusPanel?.replyActions).toBeUndefined()
  expect((await load()).statusPanel?.current?.optionsIssue).toContain('选项未应用')
  expect(JSON.parse(requests[1].messages.at(-1)!.content).switchFields).toEqual([{ id: 'tactic', label: '行事方式', choices: ['稳妥', '冒险'] }])
  await expect.poll(async () => (await load()).active.length).toBe(0)
  reply = '下一段路可以换一种行事方式。'; changes = []
  declaredActions = [{ id: 'switch_style', label: '切换为冒险', effect: { kind: 'status.change', changes: [{ field: 'tactic', value: '冒险' }] } }]
  await command({ type: 'generate', ...await target() })
  await expect.poll(async () => (await load()).statusPanel?.replyActions?.[0]?.label).toBe('切换为冒险')
  const before = await load()
  const button = page.getByRole('region', { name: '当前状态面板 · 港口面板', exact: true }).frameLocator('iframe').getByRole('group', { name: '本轮按钮' }).getByRole('button', { name: '切换为冒险' })
  await expect(button).toHaveAccessibleDescription('行事方式：稳妥 → 冒险')
  await button.click()
  await expect.poll(async () => (await load()).statusPanel?.values).toMatchObject({ hp: 71, tactic: '冒险' })
  await expect(button).toHaveCount(0)
  expect((await load()).session!.messages).toEqual(before.session!.messages)
  expect(requests).toHaveLength(4)
})


test('自动生成无法启动时保留动作，修复连接后可以直接生成而不再次扣除', async () => {
  const { global } = await load()
  const connectionId = global.models.find(({ id }) => id === global.defaultModelProfileId)!.connectionId
  const connection = global.connections.find(({ id }) => id === connectionId)!
  if (connection.kind !== 'openai-compatible') throw new Error('测试连接不是 OpenAI 兼容接口')
  global.chatPreferences.autoSessionTitle = false
  global.statusPanels![0].actions = [{ id: 'travel', label: '赶路', event: '玩家已经走上栈桥。', generateReply: true, changes: [{ field: 'hp', delta: -2 }] }]
  connection.authMode = 'api-key'
  await command({ type: 'global.save', config: global })
  await page.reload(); await openSession(page, '面板会话')
  const panel = page.getByRole('region', { name: '初始状态面板' })
  await panel.frameLocator('iframe').getByRole('button', { name: '赶路' }).click()
  await expect(panel.getByRole('alert')).toContainText('动作已执行，但未能开始生成')
  await expect(panel.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '70')
  expect(requests).toHaveLength(0)
  const after = await load()
  expect(after.session?.messages.map(({ author }) => author)).toEqual(['initial'])
  expect(after.statusPanel?.actions).toHaveLength(1)
  connection.authMode = 'none'
  await command({ type: 'global.save', config: { ...global, revision: after.global.revision } })
  await page.reload(); await openSession(page, '面板会话')
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await settle()
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[0].messages)).toContain('玩家已经走上栈桥')
  const final = await load()
  expect(final.statusPanel?.values.hp).toBe(70)
  expect(final.statusPanel?.actions).toHaveLength(1)
})

test('回复删除不撤回按钮动作，结算重报动作后的数值不再扣除', async () => {
  const before = await load()
  const panel = before.statusPanel!
  before.global.statusPanels![0].actions = [{ id: 'travel', label: '赶路', event: '走上栈桥，消耗 2 点体力。', changes: [{ field: 'hp', delta: -2 }] }]
  await command({ type: 'global.save', config: before.global })
  await command({ type: 'generate', ...await target() })
  await settle()
  const baseline = await load()
  await command({ type: 'status.action', ...await target(), instanceId: panel.instanceId, groupId: panel.groupId, entityRevision: panel.entityRevision,
    globalRevision: baseline.global.revision, actionId: 'travel' })
  await command({ type: 'message.delete', ...await target(), messageId: baseline.statusPanel!.current!.messageId })
  expect((await load()).statusPanel).toMatchObject({ values: { hp: 70 }, actions: [{ label: '赶路' }] })
  await command({ type: 'message.insert', ...await target(), role: 'user', text: '观察天气。' })
  const cut = (await load()).session!.messages.at(-1)!
  await command({ type: 'message.insert', ...await target(), role: 'user', text: '后来才决定继续。' })
  const fork = await command({ type: 'session.fork', ...await target(), messageId: cut.id })
  if (fork.kind !== 'session') throw new Error('未创建分叉')
  expect((await inspectChat(page, fork.id)).statusPanel).toMatchObject({ values: { hp: 70 } })
  reply = '走上栈桥，消耗 2 点体力。'
  changes = [{ field: 'hp', value: 70 }]
  await command({ type: 'generate', ...await target() })
  await settle()
  const after = await load()
  expect(after.statusPanel).toMatchObject({ values: { hp: 70 }, actions: [{ label: '赶路' }], current: { base: { hp: 70 } } })
})

test('多人会话共用一款面板时，动作只改变所选成员的状态', async () => {
  const before = await load()
  const panel = before.statusPanel!
  const global = before.global
  global.chatPreferences.autoSessionTitle = false
  global.statusPanels![0].modelActions = ['chat.send']
  global.statusPanels![0].actions = [
    { id: 'travel', label: '赶路', event: '开始赶路。', changes: [{ field: 'hp', delta: -2 }] },
    { id: 'inspect', label: '查看路牌', event: '玩家选择查看路牌。', generateReply: true, changes: [] },
  ]
  await command({ type: 'global.save', config: global })
  const second = await command({ type: 'entity.create', name: '同行者', presetId: null })
  if (second.kind !== 'entity') throw new Error('未创建第二位成员')
  const entity = (await load()).entities.find(({ id }) => id === second.id)!
  const original = before.currentEntity!.instances.find(({ instanceId }) => instanceId === panel.instanceId)!
  const instance = { ...original, instanceId: randomUUID(), config: { ...original.config, initialValues: { hp: 24 } } }
  await command({ type: 'entity.save', ...entity, instances: [instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const scene = await command({ type: 'scene.create', memberIds: [entityId, second.id], name: '远足小队', background: '' })
  if (scene.kind !== 'session') throw new Error('未创建多人会话')
  const sessionTitle = (await inspectChat(page, scene.id)).session!.title
  await page.reload(); await openSession(page, sessionTitle)
  const dialog = page.getByRole('region', { name: '初始状态面板', exact: true })
  await dialog.getByRole('button', { name: /切换状态面板/ }).click()
  await dialog.getByRole('group', { name: '同行者' }).getByRole('menuitemradio', { name: '港口面板' }).click()
  await expect(dialog.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '24')
  await dialog.frameLocator('iframe').getByRole('button', { name: '赶路', exact: true }).click()
  await expect(dialog.frameLocator('iframe.status-style-frame').getByRole('meter', { name: '体力' })).toHaveAttribute('aria-valuenow', '22')
  const after = await inspectChat(page, scene.id)
  expect(after.session?.scene?.nextSpeakerId).toBe(entityId)
  expect(after.memberViews?.[entityId].panel?.values.hp).toBe(72)
  expect(after.memberViews?.[second.id].panel?.values.hp).toBe(22)
  expect((await load()).statusPanel?.values.hp).toBe(72)
  expect(requests).toHaveLength(0)
  await command({ type: 'session.settings', sessionId: scene.id, version: after.session!.version,
    settings: { ...after.session!.settings, sceneSpeakerMode: 'model' } })
  await page.reload(); await openSession(page, sessionTitle)
  await dialog.getByRole('button', { name: /切换状态面板/ }).click()
  await dialog.getByRole('group', { name: '同行者' }).getByRole('menuitemradio', { name: '港口面板' }).click()
  reply = '要往北走，还是去找向导？'
  declaredActions = [{ id: 'north', label: '往北走', effect: { kind: 'chat.send', text: '往北走' } }]
  await dialog.frameLocator('iframe').getByRole('button', { name: '查看路牌' }).click()
  const companion = async () => (await inspectChat(page, scene.id)).memberViews?.[second.id].panel
  await expect.poll(async () => (await companion())?.current?.state).toBe('applied')
  const spoken = await inspectChat(page, scene.id)
  expect(spoken.session!.messages).toMatchObject([{ author: 'model', speaker: { id: second.id } }])
  expect(spoken.session!.messages).toHaveLength(1)
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[0].messages)).toContain('玩家选择查看路牌')
  expect((await companion())?.values.hp).toBe(22)
  expect(spoken.session!.scene!.nextSpeakerId).toBe(entityId)
  reply = '同行者把地图叠好，朝北走去。'
  await page.getByRole('region', { name: '当前状态面板 · 港口面板', exact: true }).frameLocator('iframe').getByRole('group', { name: '本轮按钮' }).getByRole('button', { name: '往北走' }).click()
  await expect.poll(async () => {
    const state = await inspectChat(page, scene.id)
    const latest = state.session!.messages.at(-1)!
    const settled = state.memberViews?.[second.id].panel?.current
    return { text: latest.text, speaker: latest.speaker?.id, settled: settled?.messageId === latest.id && settled.state === 'applied' }
  }).toEqual({ text: reply, speaker: second.id, settled: true })
  expect(requests).toHaveLength(4)
})

test('AI 设计器可为既有字段装配动作和对话联动，且保留样式组', async () => {
  const settings = await openLibrary()
  await settings.getByRole('button', { name: /港口面板/ }).click()
  await settings.getByRole('button', { name: '编辑状态面板' }).click()
  const editor = page.getByRole('dialog', { name: '编辑状态面板', exact: true })
  await editor.getByLabel('继续修改时允许调整动作和对话联动').check()
  await editor.getByLabel('用 AI 设计面板').fill('保留字段，加一个进入警戒的按钮放在面板里，让模型声明发送文字的按钮，并根据场景提醒角色。')
  const action = { id: 'alarm', label: '进入警戒', event: '港口已进入警戒。', changes: [{ field: 'scene', value: '战斗' }] }
  const rule = { when: { field: 'scene', op: 'eq', value: '战斗' }, text: '用警戒时的语气说话。' }
  const html = sample.html
  drafts.push({ fields: sample.fields, html }, { html, actions: [action], contextRules: [rule], modelActions: ['chat.send'] })
  await editor.getByRole('button', { name: '基于当前面板修改' }).click()
  await editor.frameLocator('iframe').locator('.harbor-log [data-kind="actions"]').getByRole('button', { name: '进入警戒', exact: true }).click()
  await expect(editor.frameLocator('iframe').getByText('战斗警戒', { exact: true })).toBeVisible()
  await editor.getByText('允许模型声明按钮', { exact: true }).click()
  await expect(editor.getByRole('checkbox', { name: '发送文字' })).toBeChecked()
  expect(JSON.parse(requests[1].messages.at(-1)!.content)).toMatchObject({ mode: 'behavior', error: expect.stringContaining('不能返回 fields') })
  const before = (await load()).statusPanel!
  await editor.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).not.toBeVisible()
  expect((await load()).statusPanel).toMatchObject({ groupId: before.groupId, values: before.values, design: { fields: sample.fields, actions: [action], contextRules: [rule], modelActions: ['chat.send'] } })
})

test('旧布局只让对应面板报错，手动改成 HTML 模板后保留原会话状态', async () => {
  changes = [{ field: 'hp', value: 39 }]
  await command({ type: 'send', ...await target(), text: '保留此前的状态结算。' })
  await settle()
  const before = await load()
  await app.close()
  const filename = join(profile, 'config', 'global', 'config.json')
  const saved = JSON.parse(await readFile(filename, 'utf8')) as ChatState['global']
  const legacy = [{ kind: 'meter', field: 'hp' }, { kind: 'value', field: 'objective' }]
  delete saved.statusPanels![0].styles[0].html
  saved.statusPanels![0].styles[0].layout = legacy
  await writeFile(filename, JSON.stringify(saved))
  await launch(); await openSession(page, '面板会话')
  await expect(page.getByRole('alert').filter({ hasText: '状态面板不可用' })).toContainText('不支持旧版状态面板布局')
  const broken = await load()
  expect(broken.statusPanel).toBeNull()
  expect(broken.global.statusPanels![0].styles[0].layout).toEqual(legacy)
  expect(broken.session!.messages).toEqual(before.session!.messages)
  const settings = await openLibrary()
  const brokenStyle = settings.getByRole('button', { name: /港口面板/ })
  await expect(brokenStyle).toContainText('需要修复')
  await brokenStyle.click()
  await expect(settings.getByRole('alert')).toContainText('不支持旧版状态面板布局')
  await settings.getByRole('button', { name: '编辑状态面板', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑状态面板', exact: true })
  const source = editor.getByLabel('设计 JSON')
  expect(JSON.parse(await source.inputValue()).layout).toEqual(legacy)
  await source.fill(JSON.stringify(sample))
  await editor.getByRole('button', { name: '应用到草稿' }).click()
  await editor.getByRole('button', { name: '应用到库草稿' }).click()
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect.poll(async () => (await load()).statusPanel?.values.hp).toBe(39)
  expect((await load()).statusPanel?.groupId).toBe(before.statusPanel!.groupId)
  await expect(page.getByRole('alert').filter({ hasText: '状态面板不可用' })).toHaveCount(0)
})
