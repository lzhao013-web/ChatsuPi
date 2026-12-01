import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState, Entity, ModuleEntry, RunIntent } from '@chatsupi/core/chat-contracts'
import { captureWindow } from './fixtures/capture-window'
import { openEntitySettings } from './fixtures/entity-actions'
import { configureModel, changeDefaultPersona } from './fixtures/global-config'

let profile: string, app: ElectronApplication, page: Page, endpoint: string
let server: ReturnType<typeof createServer>, held: Set<ServerResponse>
let requests: { messages: { role: string; content: string }[] }[], mode: 'success' | 'failure' | 'hold'
const packet = (content: string, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'rp', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason }] })}\n\n`
async function launch() {
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
  delete env.ELECTRON_RUN_AS_NODE; env.CHATSUPI_USER_DATA = profile
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const load = (id: string | null = null): Promise<ChatState> => page.evaluate((id) => window.chatsupiChat.load(id), id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const session = async (id: string) => (await load(id)).session!
type WithoutSession<T> = T extends unknown ? Omit<T, 'sessionId' | 'version'> : never
type Edit = WithoutSession<Extract<ChatCommand, { sessionId: string; version: number }>>
const edit = async (id: string, change: Edit) => command({ ...change, sessionId: id, version: (await session(id)).version })
const entity = async (id: string) => (await load()).entities.find((item) => item.id === id)!
const saveEntity = (entity: Entity, removed: string[] = [], sessions: string[] = []) => command({ type: 'entity.save', ...entity, confirmedRemovedIds: removed, confirmedSessionIds: sessions })
async function createSession(entityId: string, title = 'RP 会话') {
  const result = await command({ type: 'session.create', entityId, title })
  if (result.kind !== 'session') throw new Error('没有会话')
  return result.id
}
async function setupRP() {
  const created = await command({ type: 'entity.create', presetId: 'rp', name: '林' })
  if (created.kind !== 'entity') throw new Error('没有实体')
  return { entity: await entity(created.id), id: await createSession(created.id) }
}
async function run(id: string, intent: RunIntent) {
  const result = await edit(id, intent)
  if (result.kind !== 'run') throw new Error('没有运行')
  await expect.poll(async () => (await load(id)).runs.find((run) => run.id === result.id)?.status).toMatch(/^(succeeded|failed|cancelled)$/)
  return load(id)
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-rp-')); requests = []; mode = 'success'; held = new Set()
  server = createServer(async (request, response) => {
    const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part))
    requests.push(JSON.parse(Buffer.concat(parts).toString()))
    if (mode === 'failure') { response.writeHead(503, { 'content-type': 'application/json' }); response.end('{"error":{"message":"test failure"}}'); return }
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(packet(`模型回复_${requests.length}`, null))
    if (mode === 'hold') { held.add(response); response.on('close', () => held.delete(response)) }
    else response.end(packet('', 'stop') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 128, temperature: null })
})
test.afterEach(async () => {
  for (const response of held) response.destroy()
  await app.close(); server.closeAllConnections()
  await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('RP 开场白不请求模型，只初始化一次，可编辑、排除、删除且不补回', async () => {
  const { entity, id } = await setupRP()
  const initial = await session(id), opening = initial.messages[0]
  expect(initial.messages).toHaveLength(1); expect(requests).toHaveLength(0)
  expect((await load(id)).runs).toHaveLength(0)
  expect(opening).toMatchObject({ author: 'initial', runId: null, text: '林抬起头：“阿遥，你来了。”' })
  await expect(edit(id, { type: 'regenerate', messageId: opening.id })).rejects.toThrow('末尾')
  await app.close(); await launch()
  expect((await session(id)).messages).toEqual(initial.messages)
  await edit(id, { type: 'message.save', messageId: opening.id, text: '手动修改 {{char}}，不应二次展开', role: 'assistant', enabled: false })
  await run(id, { type: 'generate' })
  expect(JSON.stringify(requests[0])).not.toContain('手动修改')
  await edit(id, { type: 'message.save', messageId: opening.id, text: '手动修改 {{char}}，不应二次展开', role: 'assistant', enabled: true })
  await run(id, { type: 'generate' })
  expect(JSON.stringify(requests[1])).toContain('手动修改 {{char}}')
  await edit(id, { type: 'message.delete', messageId: opening.id })
  await app.close(); await launch()
  expect((await session(id)).messages.some((message) => message.author === 'initial')).toBe(false)
  await run(id, { type: 'generate' })
  expect(JSON.stringify(requests[2])).not.toContain('抬起头')
  expect((await session(id)).entityId).toBe(entity.id)
})

test('名称与人设按会话覆盖，实体改名及修改默认值不重写旧开场白或快照', async () => {
  const { entity: original, id: a } = await setupRP(); const b = await createSession(original.id, '会话 B')
  const openingA = (await session(a)).messages[0], openingB = (await session(b)).messages[0]
  const persona = original.instances[1]
  await edit(a, { type: 'variable.save', instanceId: persona.instanceId, name: 'user', value: '小舟' })
  await edit(a, { type: 'variable.save', instanceId: original.instances[0].instanceId, name: 'char', value: '岚' })
  const entry = (await session(a)).context.entries[1] as ModuleEntry
  await edit(a, { type: 'entry.save', entryId: entry.id, enabled: true, override: '{{user}} 是 {{char}} 的搭档。', mode: { kind: 'system' } })
  const first = await run(a, { type: 'send', text: '我是谁？' })
  expect(requests[0].messages[0].content).toContain('小舟 是 岚 的搭档')
  const changed = await entity(original.id)
  changed.name = '仅修改实体显示名'; changed.instances[0].config.name = '新角色默认'
  await changeDefaultPersona(page, '新人设默认')
  await saveEntity(changed)
  await run(a, { type: 'generate' }); await run(b, { type: 'generate' })
  expect(requests[1].messages[0].content).toContain('小舟 是 岚 的搭档')
  expect(requests[2].messages[0].content).toContain('角色名称：新角色默认')
  expect(requests[2].messages[0].content).toContain('用户称呼：新人设默认')
  expect(requests[2].messages[0].content).not.toContain('小舟')
  expect((await session(a)).messages[0]).toEqual(openingA); expect((await session(b)).messages[0]).toEqual(openingB)
  expect((await load(a)).runs.find((run) => run.id === first.runs[0].id)).toEqual(first.runs[0])
  await edit(a, { type: 'entry.reset', entryId: entry.id, field: 'content' })
  expect((await session(a)).context.variableOverrides[persona.instanceId]).toEqual({ user: '小舟' })
  await edit(a, { type: 'entry.save', entryId: entry.id, enabled: true, override: '保留人设覆盖 {{user}}', mode: { kind: 'system' }, template: false })
  await edit(a, { type: 'variable.save', instanceId: persona.instanceId, name: 'user', value: null })
  const restoredEntry = (await session(a)).context.entries.find((item) => item.id === entry.id) as ModuleEntry
  expect(restoredEntry).toMatchObject({ override: '保留人设覆盖 {{user}}', template: false })
  const c = await createSession(original.id, '新会话')
  expect((await session(c)).messages[0].text).toBe('新角色默认抬起头：“新人设默认，你来了。”')
  await app.close(); await launch()
  expect((await session(a)).messages[0]).toEqual(openingA)
  expect((await session(a)).context.variableOverrides[original.instances[0].instanceId]).toEqual({ char: '岚' })
})

test('缺失变量、空名称和未知模板阻止请求，关闭模板或停用条目可修复', async () => {
  const { entity, id } = await setupRP(); const before = await session(id)
  await edit(id, { type: 'variable.save', instanceId: entity.instances[1].instanceId, name: 'user', value: '' })
  await expect(run(id, { type: 'send', text: '不能落库' })).rejects.toThrow('有效名称为空')
  expect((await session(id)).messages).toEqual(before.messages); expect(requests).toHaveLength(0)
  await edit(id, { type: 'variable.save', instanceId: entity.instances[1].instanceId, name: 'user', value: '阿遥' })
  await edit(id, { type: 'custom.create', name: '非法模板', text: '{{execute_script}}', enabled: true, template: true, mode: { kind: 'system' } })
  const bad = (await session(id)).context.entries.at(-1)!
  await expect(run(id, { type: 'generate' })).rejects.toThrow('未知模板变量')
  const preview = (await load(id)).preview!
  expect(!preview.ok && preview.items.find((item) => item.entryId === bad.id)?.templateText).toBe('{{execute_script}}')
  await edit(id, { type: 'entry.state', entryId: bad.id, enabled: false })
  await run(id, { type: 'generate' })
  expect(JSON.stringify(requests[0])).not.toContain('execute_script')
  await edit(id, { type: 'module.state', instanceId: entity.instances[1].instanceId, state: 'disabled' })
  await expect(run(id, { type: 'generate' })).rejects.toThrow('缺少变量 {{user}}')
  const instruction = (await session(id)).context.entries[2] as ModuleEntry
  await edit(id, { type: 'entry.save', entryId: instruction.id, enabled: true, override: null, mode: instruction.mode, template: false })
  await run(id, { type: 'generate' })
  expect(requests[1].messages[0].content).toContain('与 {{user}}')
  expect(requests).toHaveLength(2)
})

test('无效开场白不创建半个会话，留空或停用时可创建且没有空消息', async () => {
  const { entity: original } = await setupRP()
  let changed = await entity(original.id)
  changed.instances[0].config.opening = '{{unknown}}'; await saveEntity(changed)
  const count = (await load()).sessions.length
  await expect(createSession(original.id)).rejects.toThrow('未知模板变量')
  expect((await load()).sessions).toHaveLength(count)
  changed = await entity(original.id); changed.instances[0].config.opening = ''; await saveEntity(changed)
  const empty = await createSession(original.id)
  expect((await session(empty)).messages).toHaveLength(0)
  changed = await entity(original.id); changed.instances[0].config.opening = '{{user}}'; changed.instances[1].enabled = false; await saveEntity(changed)
  await expect(createSession(original.id)).rejects.toThrow('缺少变量 {{user}}')
  changed = await entity(original.id); changed.instances[0].enabled = false; await saveEntity(changed)
  const disabled = await createSession(original.id)
  expect((await session(disabled)).messages).toHaveLength(0); expect(requests).toHaveLength(0)
})

test('移除角色只清理对应覆盖，保留开场白来源，重新装配不继承旧覆盖或补写开场白', async () => {
  const { entity: original, id } = await setupRP(); const opening = (await session(id)).messages[0]
  await edit(id, { type: 'variable.save', instanceId: original.instances[0].instanceId, name: 'char', value: '旧覆盖' })
  await edit(id, { type: 'variable.save', instanceId: original.instances[1].instanceId, name: 'user', value: '保留用户名' })
  let changed = await entity(original.id); changed.instances = changed.instances.filter((item) => item.instanceId !== original.instances[0].instanceId)
  await saveEntity(changed, [original.instances[0].instanceId], [id])
  let current = await session(id)
  expect(current.messages).toEqual([opening])
  expect(current.context.variableOverrides[original.instances[0].instanceId]).toBeUndefined()
  expect(current.context.variableOverrides[original.instances[1].instanceId]).toEqual({ user: '保留用户名' })
  changed = await entity(original.id)
  const replacement = { ...original.instances[0], instanceId: randomUUID(), config: { ...original.instances[0].config, name: '新实例' } }
  changed.instances.push(replacement); await saveEntity(changed)
  await edit(id, { type: 'module.include', instanceId: replacement.instanceId })
  current = await session(id)
  expect(current.messages).toEqual([opening])
  expect(current.context.variableOverrides[replacement.instanceId]).toBeUndefined()
  await run(id, { type: 'generate' })
  expect(requests[0].messages[0].content).toContain('角色名称：新实例')
  expect(requests[0].messages[0].content).not.toContain('旧覆盖')
  await app.close(); await launch()
  expect((await session(id)).messages[0]).toEqual(opening)
})

test('助手可独立装配用户人设，非法变量归属和重复角色被 IPC 核心拒绝', async () => {
  const created = await command({ type: 'entity.create', presetId: 'assistant', name: '技术助手' })
  if (created.kind !== 'entity') throw new Error('没有实体')
  const original = await entity(created.id)
  await changeDefaultPersona(page, '开发者', '在做代码审查。')
  const persona = { instanceId: randomUUID(), moduleId: 'user-persona', name: '用户人设', configVersion: 2, enabled: true, config: { relationship: '' } }
  original.instances.push(persona); await saveEntity(original)
  const id = await createSession(original.id)
  expect((await session(id)).messages).toHaveLength(0)
  await run(id, { type: 'send', text: '我是做什么的？' })
  expect(requests[0].messages[0].content).toContain('用户称呼：开发者')
  expect(requests[0].messages[0].content).not.toContain('角色名称')
  await expect(edit(id, { type: 'variable.save', instanceId: persona.instanceId, name: 'char', value: '不能冒充' })).rejects.toThrow('不提供此名称变量')
  const { entity: rp } = await setupRP()
  rp.instances.push({ ...rp.instances[0], instanceId: randomUUID(), enabled: false })
  await expect(saveEntity(rp)).rejects.toThrow('不允许重复')
})

test('RP 的重试与替换使用最新名称，运行期间绑定改动不改写冻结输入', async () => {
  const { entity, id } = await setupRP()
  mode = 'failure'; const failed = await run(id, { type: 'send', text: '问候我' })
  await edit(id, { type: 'variable.save', instanceId: entity.instances[1].instanceId, name: 'user', value: '小舟' })
  mode = 'success'; const retried = await run(id, { type: 'retry', runId: failed.runs[0].id })
  expect(requests[1].messages[0].content).toContain('小舟')
  expect(retried.session!.messages.filter((message) => message.author === 'user')).toHaveLength(1)
  const target = retried.session!.messages.at(-1)!
  mode = 'hold'; const started = await edit(id, { type: 'regenerate', messageId: target.id })
  if (started.kind !== 'run') throw new Error('没有运行')
  await expect.poll(() => requests.length).toBe(3)
  await edit(id, { type: 'variable.save', instanceId: entity.instances[1].instanceId, name: 'user', value: '新名称' })
  expect(requests[2].messages[0].content).toContain('小舟')
  expect(requests[2].messages.some((message) => message.content === target.text)).toBe(false)
  await command({ type: 'stop', sessionId: id, runId: started.id })
  await expect.poll(async () => (await load(id)).runs[0].status).toBe('cancelled')
  expect((await session(id)).messages.at(-1)).toEqual(target)
  mode = 'success'; const replaced = await run(id, { type: 'retry', runId: started.id })
  expect(replaced.session!.messages.at(-1)!.id).toBe(target.id)
  expect(requests[3].messages[0].content).toContain('新名称')
  expect((await load(id)).runs.find((run) => run.id === failed.runs[0].id)).toEqual(failed.runs[0])
})

test('消息可见性图标控制实际上下文，低频操作与开场白来源收纳在更多菜单中', async () => {
  const { id } = await setupRP()
  const opening = (await session(id)).messages[0]
  if (opening.author !== 'initial') throw new Error('没有开场白')
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: '林', exact: true }).click()
  const card = page.locator(`[data-message-id="${opening.id}"]`)
  const visibility = card.getByRole('button', { name: '参与上下文', exact: true })
  const more = card.getByRole('button', { name: '消息操作', exact: true })
  const popover = card.locator('.message-more-popover')
  const source = card.locator('summary').filter({ hasText: '开场白初始化来源 · 只读' })
  const record = card.locator('.message-initialization pre')
  await expect(source).toBeHidden()
  await card.hover()
  await expect(card.locator('.message-actions')).toHaveCSS('opacity', '1')
  await expect(card.locator('.message-actions')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(card.locator('.message-actions')).toHaveCSS('border-top-width', '0px')
  await expect(visibility).toHaveAttribute('aria-pressed', 'true')
  await expect(visibility).toHaveAttribute('title', '模型可见，点击排除上下文')
  await expect(visibility).toHaveText('')
  await expect(card.getByRole('button', { name: '更多消息选项', exact: true })).toHaveCount(0)
  await expect(popover).toBeHidden()
  await captureWindow(app, test.info().outputPath('message-actions.png'))

  await more.focus(); await page.keyboard.press('Enter')
  await expect(popover).toBeVisible()
  await expect(popover.getByRole('button', { name: '上移消息', exact: true })).toBeVisible()
  await expect(popover.getByRole('button', { name: '下移消息', exact: true })).toBeVisible()
  await expect(popover.getByRole('button', { name: '删除消息', exact: true })).toBeVisible()
  await expect(source).toBeVisible()
  await expect(record).toBeHidden()
  await source.click()
  await expect(record).toBeVisible()
  expect(JSON.parse((await record.textContent())!)).toEqual(opening.initialization)
  await captureWindow(app, test.info().outputPath('message-source.png'))
  await page.keyboard.press('Escape')
  await expect(source).toBeHidden()
  await expect(more).toBeFocused()
  await more.click()
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).click()
  await expect(source).toBeHidden()

  await card.hover()
  await visibility.click()
  await expect(visibility).toHaveAttribute('aria-pressed', 'false')
  await expect(visibility).toHaveAttribute('title', '模型不可见，点击参与上下文')
  await expect(card.locator('.markdown-body')).toHaveText(opening.text)
  await captureWindow(app, test.info().outputPath('message-excluded.png'))
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(2)
  expect(JSON.stringify(requests[0])).not.toContain(opening.text)
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeEnabled()
  await card.hover()
  await visibility.click()
  await expect(visibility).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  expect(JSON.stringify(requests[1])).toContain(opening.text)
  expect((await session(id)).messages[0]).toEqual(opening)
  await expect(page.locator('.message-initialization')).toHaveCount(1)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 680))
  await page.setViewportSize({ width: 480, height: 680 })
  await card.hover()
  await more.click()
  await expect(record).toBeVisible()
  const bounds = await card.locator('[popover]').evaluate((element) => {
    const { x, y, right, bottom } = element.getBoundingClientRect()
    return { x, y, right, bottom, width: innerWidth, height: innerHeight }
  })
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.y).toBeGreaterThanOrEqual(0)
  expect(bounds.right).toBeLessThanOrEqual(bounds.width)
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.height)
  await captureWindow(app, test.info().outputPath('message-source-narrow.png'))
})

test('酒馆世界书可导入、绑定并按会话切换，真实请求保留当时的命中来源', async () => {
  await page.reload()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="rp"]').click()
  await page.getByLabel('实体名称').fill('世界书角色')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const initial = await load()
  const id = initial.sessions.find((item) => item.entityId === initial.entities[0].id)!.id

  const quickSwitch = page.getByRole('group', { name: '会话操作' }).getByRole('button', { name: '切换世界书', exact: true })
  await expect(quickSwitch).toHaveCount(0)
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await expect(page.getByRole('group', { name: '会话世界书' })).toHaveCount(0)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await openEntitySettings(page)
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('button', { name: '添加世界书', exact: true }).click()
  await page.getByRole('button', { name: '导入或管理世界书' }).click()
  await page.getByLabel('酒馆世界书文件').setInputFiles([
    { name: 'sillytavern-world-book.json', mimeType: 'application/json', buffer: await readFile(resolve('tests/fixtures/sillytavern-world-book.json')) },
    { name: '北境.json', mimeType: 'application/json', buffer: Buffer.from('{"entries":{"0":{"content":"北境终年有雪。","constant":true,"position":1}}}') },
  ])
  await expect(page.getByText(/1 条待处理/)).toBeVisible()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('heading', { name: '世界书角色 · 实体设置' })).toBeVisible()
  const defaults = page.getByRole('group', { name: '默认世界书' })
  await defaults.getByRole('checkbox', { name: /sillytavern-world-book/ }).check()
  await defaults.getByRole('checkbox', { name: /北境/ }).check()
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const bookIds = (await load()).global.worldBooks!.map((book) => book.id)
  const savedEntity = await entity(initial.entities[0].id)
  const module = savedEntity.instances.find((instance) => instance.moduleId === 'world-books')!
  expect(module.config.bookIds).toEqual(bookIds)
  expect((await session(id)).context.includedInstances).not.toContain(module.instanceId)
  const another = await createSession(savedEntity.id, '另一段对话')
  expect((await session(another)).context.includedInstances).toContain(module.instanceId)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect(quickSwitch).toBeInViewport()
  const switchDialog = page.getByRole('dialog', { name: '切换世界书', exact: true })
  const books = switchDialog.getByRole('group', { name: '会话世界书' })
  await quickSwitch.click()
  await expect(switchDialog).toBeVisible()
  await expect(books.getByText('保存选书时会将世界书模块纳入此会话。')).toBeVisible()
  await books.getByRole('radio', { name: '本会话不使用' }).click()
  await page.keyboard.press('Escape')
  await expect(switchDialog).toHaveCount(0)
  await expect(quickSwitch).toBeFocused()
  expect((await session(id)).context.includedInstances).not.toContain(module.instanceId)
  await quickSwitch.press('Enter')
  await expect(books.getByRole('radio', { name: '跟随实体默认' })).toBeChecked()
  await switchDialog.getByRole('button', { name: '保存选书' }).click()
  await expect(switchDialog).toHaveCount(0)
  await expect(quickSwitch).toHaveAttribute('aria-description', '下一次预计有 2 本世界书参与')
  await expect(quickSwitch).toHaveText('2')
  const composer = page.getByRole('textbox', { name: '输入消息', exact: true })
  await composer.fill('从灰港灯塔出发。')
  await quickSwitch.click()
  const nextBooks = switchDialog.getByRole('region', { name: '下一次预计使用' })
  await expect(nextBooks).toContainText('sillytavern-world-book')
  await expect(nextBooks).toContainText('港口档案')
  await expect(nextBooks).toContainText('当前草稿命中「灰港」')
  await expect(nextBooks).toContainText('常驻')
  await expect(nextBooks).not.toContainText('天气规则')
  await page.keyboard.press('Escape')
  await expect(composer).toHaveValue('从灰港灯塔出发。')
  await composer.clear()
  await quickSwitch.click()
  await expect(nextBooks).not.toContainText('港口档案')
  await page.keyboard.press('Escape')
  const version = (await session(id)).version
  const preview = await page.evaluate(({ id, version }) => window.chatsupiChat.previewInput({ type: 'send', sessionId: id, version, text: '从灰港灯塔出发。' }), { id, version })
  expect(preview.ok && preview.sources.find((source) => source.title.endsWith('港口档案'))?.activation).toBe('世界书 · 当前草稿命中「灰港」')
  const first = (await run(id, { type: 'send', text: '从灰港灯塔出发。' })).runs[0]
  expect(first.status).toBe('succeeded')
  expect(requests[0].messages[0].content).toContain('旧水闸从午夜关闭到黎明。')
  expect(requests[0].messages[0].content).toContain('北境终年有雪。')
  expect(requests[0].messages[0].content).not.toContain('不应发送的已归档条目')
  expect(first.requests[0].sources?.find((source) => source.title.endsWith('港口档案'))).toMatchObject({ activation: expect.stringContaining('命中「灰港」'), locations: expect.arrayContaining([expect.any(Object)]) })

  await quickSwitch.click()
  await books.getByRole('radio', { name: '自定义' }).click()
  await books.getByRole('checkbox', { name: /sillytavern-world-book/ }).uncheck()
  await switchDialog.getByRole('button', { name: '保存选书' }).click()
  await expect(switchDialog).toHaveCount(0)
  expect((await session(id)).context.resourceSelections?.[module.instanceId]).toEqual([bookIds[1]])
  expect((await session(another)).context.resourceSelections?.[module.instanceId]).toBeUndefined()
  const second = (await run(id, { type: 'generate' })).runs[0]
  expect(second.status).toBe('succeeded')
  expect(second.requests[0].payloadJson).not.toContain('旧水闸')
  expect(second.requests[0].payloadJson).toContain('北境终年有雪。')
  expect((await load(id)).runs.find((item) => item.id === first.id)).toEqual(first)

  mode = 'hold'
  const started = await edit(id, { type: 'generate' })
  if (started.kind !== 'run') throw new Error('没有运行')
  await expect.poll(() => held.size).toBe(1)
  await quickSwitch.click()
  await books.getByRole('radio', { name: '本会话不使用' }).click()
  await switchDialog.getByRole('button', { name: '保存选书' }).click()
  await expect(switchDialog).toHaveCount(0)
  expect((await session(id)).context.resourceSelections?.[module.instanceId]).toEqual([])
  await expect(quickSwitch).toHaveAttribute('aria-description', '本次生成有 1 本世界书参与')
  await quickSwitch.click()
  const currentBooks = switchDialog.getByRole('region', { name: '本次生成使用' })
  await expect(currentBooks).toContainText('北境')
  await expect(nextBooks).toContainText('没有参与的世界书')
  await page.keyboard.press('Escape')
  for (const response of held) response.end(packet('', 'stop') + 'data: [DONE]\n\n')
  await expect.poll(async () => (await load(id)).runs[0].status).toBe('succeeded')
  expect((await load(id)).runs[0].requests[0].payloadJson).toContain('北境终年有雪。')
  mode = 'success'
  const noBooks = (await run(id, { type: 'generate' })).runs[0]
  expect(noBooks.requests[0].payloadJson).not.toContain('北境终年有雪。')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
  await page.setViewportSize({ width: 1280, height: 840 })
  await openEntitySettings(page, '世界书角色')
  await page.getByRole('button', { name: '配置世界书', exact: true }).click()
  await page.getByLabel('默认启用', { exact: true }).uncheck()
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(quickSwitch).toHaveCount(0)
  await app.close(); await launch()
  const disabled = await load(id)
  expect(disabled.preview?.ok && disabled.preview.value.items.some((item) => item.reference)).toBe(false)
  expect(disabled.session?.context.resourceSelections?.[module.instanceId]).toEqual([])
  expect(disabled.runs.find((item) => item.id === first.id)).toEqual(first)
})

test('世界书待处理列表预览更改，只采用明确选中的可用条目', async () => {
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '世界书库', exact: true }).click()
  const fixture = {
    entries: {
      0: { comment: '天气', content: '灯塔关闭。{{random}}', key: ['/雨[天夜]/i'], position: 4, role: 0 },
      1: { comment: '潮汐', content: '正值退潮。', key: ['潮水'], probability: 25 },
      2: { comment: '船队', content: '三艘船正靠泊。', constant: true, group: '港口' },
      3: { comment: '港务', content: '港口暂不开放。', key: ['港口'], sticky: 2, disable: true },
    },
  }
  await page.getByLabel('酒馆世界书文件').setInputFiles([
    { name: '北境.json', mimeType: 'application/json', buffer: Buffer.from('{"entries":{"0":{"content":"北境终年有雪。","constant":true}}}') },
    { name: '港口.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) },
  ])
  await expect(page.getByRole('button', { name: '待处理条目（4）', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('button', { name: '查看 港口.json 的待处理条目', exact: true }).click()
  const pending = page.getByRole('region', { name: '待处理条目', exact: true })
  const weather = pending.getByRole('listitem').filter({ has: page.getByRole('button', { name: '编辑：天气', exact: true }) })
  const tides = pending.getByRole('listitem').filter({ has: page.getByRole('button', { name: '编辑：潮汐', exact: true }) })
  const ships = pending.getByRole('listitem').filter({ has: page.getByRole('button', { name: '编辑：船队', exact: true }) })
  const port = pending.getByRole('listitem').filter({ has: page.getByRole('button', { name: '编辑：港务', exact: true }) })
  await expect(weather).toContainText('历史中途插入 system')
  await expect(weather).toContainText('「主关键词」中含有正则或宏')
  await expect(weather).toContainText('修正「正文」中的宏：宏 random 参数数量不正确')
  await expect(weather.getByRole('checkbox')).toBeDisabled()
  await expect(tides).toContainText('不再按概率筛选')
  await expect(tides).toContainText('主关键词：潮水')
  await expect(port).toContainText('仍停用，不参与生成')
  await tides.getByRole('checkbox').check()
  await tides.getByRole('button', { name: '编辑：潮汐' }).click()
  await expect(page.getByLabel('条目标题', { exact: true })).toBeFocused()
  await page.getByRole('textbox', { name: '主关键词（每行一个）', exact: true }).fill('退潮')
  await expect(tides.getByRole('checkbox')).not.toBeChecked()
  await tides.getByRole('checkbox').check()
  await ships.getByRole('checkbox').check()
  await pending.getByRole('button', { name: '批量采用当前设置（2）', exact: true }).click()
  await expect(pending).toContainText('已采用 2 条的当前设置')
  await expect(tides).toHaveCount(0)
  await expect(ships).toHaveCount(0)

  await weather.getByRole('button', { name: '编辑：天气' }).click()
  const adopt = page.getByRole('button', { name: '采用当前设置', exact: true })
  await expect(adopt).toBeDisabled()
  await page.getByRole('textbox', { name: '主关键词（每行一个）', exact: true }).fill('雨夜')
  await expect(adopt).toBeDisabled()
  await page.getByRole('textbox', { name: '正文', exact: true }).fill('灯塔关闭。')
  await page.getByRole('combobox', { name: '注入位置', exact: true }).selectOption('depth-user')
  await expect(weather).toContainText('历史深度 · 用户')
  await expect(adopt).toBeEnabled()
  await adopt.click()
  await expect(weather).toHaveCount(0)
  await expect(port).toBeVisible()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '全局设置', exact: true })).toHaveCount(0)
  const imported = (await load()).global.worldBooks!.find((item) => item.name === '港口')!
  expect(imported.entries.map((entry) => entry.importInfo?.pending)).toEqual([false, false, false, true])
  expect(JSON.parse(imported.entries[0].importInfo!.source)).toMatchObject(fixture.entries[0])
  expect(imported.entries[0]).toMatchObject({ keys: ['雨夜'], position: 'depth-user', content: '灯塔关闭。' })
  expect(imported.entries[1]).toMatchObject({ keys: ['退潮'] })
  expect(imported.entries[3].enabled).toBe(false)

  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '世界书库', exact: true }).click()
  await page.getByRole('combobox', { name: '编辑世界书', exact: true }).selectOption(imported.id)
  await page.getByRole('button', { name: '待处理条目（1）', exact: true }).click()
  await expect(port).toBeVisible()
})

test('一键采用本书全部可处理条目，空关键词转为常驻但不跳过正文校验', async () => {
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '世界书库', exact: true }).click()
  const book = { entries: {
    0: { comment: '港口背景', content: '港口终年多雾。', key: ['  '], keysecondary: [''] },
    1: { comment: '封存档案', content: '不应发送。', disable: true },
    2: { comment: '潮汐', content: '正值退潮。', key: ['潮水'], probability: 25 },
    3: { comment: '传闻', content: '{{random}}' },
    4: { comment: '船队', content: '船队正靠泊。', keysecondary: ['港口'] },
  } }
  const other = { entries: { 0: { comment: '北境背景', content: '北境终年有雪。' } } }
  await page.getByLabel('酒馆世界书文件').setInputFiles([
    { name: '港口.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(book)) },
    { name: '北境.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(other)) },
  ])
  const pending = page.getByRole('region', { name: '待处理条目', exact: true })
  const applyAll = pending.getByRole('button', { name: '一键采用全部可处理条目（3）', exact: true })
  await expect(applyAll).toBeEnabled()
  await expect(pending).toContainText('其中 2 条会默认转为常驻')
  await expect(pending.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await applyAll.click()
  await expect(pending.getByRole('status')).toContainText('已采用 3 条')
  await expect(pending.getByRole('button', { name: '一键采用全部可处理条目（0）', exact: true })).toBeDisabled()
  await expect(pending.getByRole('button', { name: '编辑：传闻' })).toBeVisible()
  await expect(pending.getByRole('button', { name: '编辑：船队' })).toBeVisible()
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '全局设置', exact: true })).toHaveCount(0)

  const saved = (await load()).global.worldBooks!
  const entries = saved.find(({ name }) => name === '港口')!.entries
  expect(entries.map((entry) => [entry.constant, entry.enabled, entry.importInfo?.pending])).toEqual([
    [true, true, false], [true, false, false], [false, true, false], [false, true, true], [false, true, true],
  ])
  expect(saved.find(({ name }) => name === '北境')!.entries[0]).toMatchObject({ constant: false, importInfo: { pending: true } })
})

test('RP 界面创建、实体表单、名称覆盖、模板预览与独立恢复', async () => {
  await page.reload()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="rp"]').click()
  await expect(page.getByLabel('首个会话使用模型')).toHaveValue((await load()).global.defaultModelProfileId)
  await page.getByLabel('实体名称').fill('林')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('chat-message')).toHaveCount(1)
  await expect(page.getByTestId('chat-message').locator('.message-meta, .avatar')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重新生成', exact: true })).toHaveCount(0)
  expect(requests).toHaveLength(0)
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '用户人设', exact: true }).click()
  await page.getByRole('textbox', { name: '用户称呼', exact: true }).fill('小舟')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openEntitySettings(page)
  await expect(page.getByTestId('module-instance')).toHaveCount(4)
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await expect(page.getByRole('button', { name: '添加角色设定', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '添加用户人设', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '取消选择', exact: true }).click()
  await page.getByTestId('module-instance').first().getByRole('button', { name: /^配置/ }).click()
  await page.getByRole('textbox', { name: '角色名称', exact: true }).fill('岚')
  await expect(page.getByRole('textbox', { name: '用户称呼', exact: true })).toHaveCount(0)
  const rolePanel = page.getByRole('region', { name: /^配置：/ })
  await rolePanel.getByText('模板展开预览', { exact: true }).last().click()
  await expect(rolePanel.getByTestId('template-preview').last()).toContainText('岚抬起头：“小舟，你来了。”')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('chat-message')).toContainText('林抬起头：“阿遥，你来了。”')
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '覆盖 {{user}} 名称', exact: true }).click()
  await page.getByLabel('使用会话名称覆盖').check(); await page.getByLabel('会话名称', { exact: true }).fill('阿星')
  await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '保存名称绑定' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const instructions = page.getByTestId('context-entry').filter({ hasText: '表达规则 · 正文' })
  await instructions.getByRole('button', { name: '编辑贡献', exact: true }).click()
  await page.getByLabel('覆盖正文（允许保存为空字符串）').check()
  await page.getByRole('textbox', { name: '贡献正文', exact: true }).fill('{{char}} 对 {{user}} 简短回答。')
  await expect(page.getByTestId('template-preview')).toContainText('岚 对 阿星 简短回答。')
  await page.getByRole('button', { name: '保存贡献' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(2)
  expect(requests[0].messages[0].content).toContain('岚 对 阿星 简短回答。')
  await page.getByRole('button', { name: '恢复 {{user}} 名称默认', exact: true }).click()
  await expect(instructions).toContainText('岚 对 小舟 简短回答。')
  await instructions.getByRole('button', { name: '编辑贡献', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '贡献正文', exact: true })).toHaveValue('{{char}} 对 {{user}} 简短回答。')
  await page.getByLabel('启用宏模板').uncheck(); await page.getByRole('button', { name: '保存贡献' }).click()
  await expect(instructions).toContainText('普通文本 · 不展开变量')
  await instructions.getByRole('button', { name: '恢复模板模式默认' }).click()
  await expect(instructions).toContainText('岚 对 小舟 简短回答。')
  await captureWindow(app, test.info().outputPath('rp-workspace.png'))
})

test('角色设定就地入库，跟随更新后可复制到本地独立编辑', async () => {
  const { entity: original, id } = await setupRP()
  const originalOpening = (await session(id)).messages[0]
  await page.reload()
  await page.locator('.entity-button').click()
  await openEntitySettings(page)
  await page.getByLabel('角色名称', { exact: true }).fill('闻溪')
  await page.getByLabel('身份与人设').fill('管理山间气象站。')
  await page.getByRole('button', { name: '添加备选开场白' }).click()
  await page.getByLabel('备选开场白 #1', { exact: true }).fill('{{char}}在记录风向。')
  await page.getByRole('button', { name: '存入库并选用' }).click()
  await expect(page.getByRole('button', { name: '复制到本地编辑' })).toBeVisible()
  const profile = (await load()).global.characterProfiles![0]
  expect(profile.config).toMatchObject({ name: '闻溪', alternateOpenings: ['{{char}}在记录风向。'] })
  expect((await entity(original.id)).instances[0].config.name).toBe('林')
  await captureWindow(app, test.info().outputPath('character-source.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await entity(original.id)).instances[0].config).toEqual({ profileId: profile.id })
  const [material] = await page.evaluate(() => window.chatsupiChat.statusDesignCharacters())
  expect(material.text).toContain('角色名称：闻溪')
  expect(material.text).not.toContain('在记录风向')
  const first = await run(id, { type: 'generate' })
  expect(requests[0].messages[0].content).toContain('角色名称：闻溪')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await page.getByRole('button', { name: '角色设定库', exact: true }).click()
  await page.getByLabel('角色名称', { exact: true }).fill('远山')
  await page.getByLabel('角色背景').fill('曾在海边观测潮汐。')
  await captureWindow(app, test.info().outputPath('character-library.png'))
  await page.getByRole('button', { name: '保存全局设置' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const global = (await load()).global
  await expect(command({ type: 'global.save', config: { ...global, characterProfiles: [] } })).rejects.toThrow('实体「林」')
  await expect(page.evaluate((character) => window.chatsupiChat.designStatusPanel(crypto.randomUUID(), { mode: 'create', prompt: '使用所选角色', character }), material.target)).rejects.toThrow('全局设置已更新')
  const updated = await run(id, { type: 'generate' })
  expect(requests.at(-1)!.messages[0].content).toContain('角色名称：远山')
  expect(requests.at(-1)!.messages[0].content).toContain('曾在海边观测潮汐。')
  expect(updated.session!.messages[0]).toEqual(originalOpening)
  expect(updated.runs.find((item) => item.id === first.runs[0].id)).toEqual(first.runs[0])
  const fresh = (await session(await createSession(original.id))).messages[0]
  expect(fresh.author === 'initial' && fresh.initialization.alternatives?.at(-1)?.renderedText).toBe('远山在记录风向。')
  await openEntitySettings(page)
  await page.getByText('查看共享设定', { exact: true }).click()
  await expect(page.getByLabel('角色名称', { exact: true })).toHaveAttribute('readonly', '')
  await page.getByText('模板展开预览', { exact: true }).last().click()
  await expect(page.getByTestId('template-preview').last()).toContainText('远山在记录风向。')
  await page.getByRole('button', { name: '复制到本地编辑' }).click()
  await page.getByLabel('角色名称', { exact: true }).fill('阿澈')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const detached = await entity(original.id)
  expect(detached.instances[0].config).toMatchObject({ name: '阿澈', background: '曾在海边观测潮汐。' })
  expect(detached.instances[0].instanceId).toBe(original.instances[0].instanceId)
  expect((await load()).global.characterProfiles![0].config.name).toBe('远山')
  await command({ type: 'global.save', config: { ...global, characterProfiles: [] } })
  await run(id, { type: 'generate' })
  expect(requests.at(-1)!.messages[0].content).toContain('角色名称：阿澈')
})

test('预设选择共享角色，新建实体保留引用并检查共享开场白的用户称呼', async () => {
  const global = (await load()).global, profileId = randomUUID()
  const config = { name: '海桐', description: '领航员', personality: '', background: '', opening: '早安。', alternateOpenings: ['{{user}}，起航吧。'] }
  await command({ type: 'global.save', config: { ...global, defaultUserPersonaId: null, characterProfiles: [{ id: profileId, config }] } })
  await page.reload()
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '编辑预设：1v1 RP' }).click()
  await page.getByLabel('设定来源').selectOption({ label: '海桐' })
  await page.getByRole('button', { name: '保存预设', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理全局预设' })).toBeVisible()
  expect((await load()).presets.find((p) => p.id === 'rp')!.modules[0].config).toEqual({ profileId })
  await expect(command({ type: 'global.save', config: { ...(await load()).global, characterProfiles: [] } })).rejects.toThrow('预设「1v1 RP」')
  await page.getByRole('button', { name: '关闭', exact: true }).last().click()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="rp"]').click()
  await expect(page.getByRole('button', { name: '创建实体与会话' })).toBeDisabled()
  await page.getByLabel('首个会话用户人设').selectOption(global.personas[0].id)
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByTestId('chat-message')).toContainText('早安。')
  const state = await load()
  expect(state.entities[0].instances[0].config).toEqual({ profileId })
  expect(state.presetIssues.rp).toEqual([])
})

test('自定义模板界面提示缺失变量，用户关闭模板后保留原文并恢复请求', async () => {
  const { id } = await setupRP()
  await page.reload(); await page.getByRole('navigation').getByRole('button', { name: /林/ }).first().click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '添加会话资料' }).click()
  await page.getByLabel('条目名称').fill('模板资料'); await page.getByLabel('自定义正文').fill('{{unknown}}')
  await page.getByLabel('启用宏模板').check()
  await expect(page.getByTestId('template-error')).toContainText('未知模板变量')
  await page.getByRole('button', { name: '保存自定义条目' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const entry = page.getByTestId('context-entry').filter({ hasText: '模板资料' })
  await expect(entry).toContainText('未知模板变量')
  await entry.getByRole('button', { name: '编辑自定义条目' }).click()
  await expect(page.getByRole('textbox', { name: '自定义正文' })).toHaveValue('{{unknown}}')
  await page.getByLabel('启用宏模板').uncheck(); await page.getByRole('button', { name: '保存自定义条目' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await run(id, { type: 'generate' })
  expect(JSON.stringify(requests[0])).toContain('{{unknown}}')
})


test('上下文侧栏吸顶、分别恢复条、编辑对照、快捷变量插入、校验反馈与放大预览弹窗', async () => {
  await setupRP()
  await page.reload()
  await page.getByRole('navigation').getByRole('button', { name: /林/ }).first().click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()

  const panel = page.getByRole('complementary', { name: '会话上下文', exact: true })
  const instructions = panel.getByTestId('context-entry').filter({ hasText: '表达规则 · 正文' })

  // 1. EntryEditor：一键「启用覆盖并编辑」、默认正文对照、快捷插入 {{char}} / {{user}} 芯片、回溯深度空值即时校验
  await instructions.getByRole('button', { name: '编辑贡献', exact: true }).click()
  const entryDialog = page.getByRole('dialog', { name: '编辑会话贡献', exact: true })
  await entryDialog.getByRole('button', { name: '启用覆盖并编辑', exact: true }).click()
  const body = entryDialog.getByRole('textbox', { name: '贡献正文', exact: true })
  await expect(body).toBeEnabled()
  await body.fill('请围绕 ')
  await entryDialog.getByRole('button', { name: /^\+ \{\{char\}\}/ }).click()
  await expect(body).toHaveValue('请围绕 {{char}}')
  await entryDialog.getByText('查看实体默认正文对照', { exact: true }).click()
  await expect(entryDialog.locator('.context-default-compare pre')).toBeVisible()
  await entryDialog.getByLabel('注入方式').selectOption('history')
  await entryDialog.getByLabel('历史位置').selectOption('depth')
  const depthInput = entryDialog.getByLabel('回溯深度')
  await depthInput.fill('')
  await expect(entryDialog.getByRole('alert')).toContainText('回溯深度需要是大于等于 0 的整数')
  await expect(entryDialog.getByRole('button', { name: '保存贡献', exact: true })).toBeDisabled()
  await depthInput.fill('1')
  await expect(entryDialog.getByRole('button', { name: '保存贡献', exact: true })).toBeEnabled()
  await captureWindow(app, test.info().outputPath('entry-editor-polished.png'))
  await entryDialog.getByRole('button', { name: '保存贡献', exact: true }).click()
  await expect(entryDialog).toHaveCount(0)

  // 2. 侧栏分别恢复条与简洁位置摘要、顶栏吸顶
  await expect(instructions).toContainText('相对深度 1 · user 文本注入')
  const resetGroup = instructions.getByRole('group', { name: '恢复表达规则 · 正文的默认项', exact: true })
  await expect(resetGroup.getByRole('button', { name: '恢复正文默认', exact: true })).toBeVisible()
  await expect(resetGroup.getByRole('button', { name: '恢复注入与位置默认', exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('context-panel-polished.png'))

  // 3. VariableEditor：不暴露裸 UUID，支持一键启用覆盖
  await panel.getByRole('button', { name: '覆盖 {{user}} 名称', exact: true }).click()
  const varDialog = page.getByRole('dialog', { name: '名称绑定 · {{user}}', exact: true })
  await expect(varDialog).not.toContainText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  await varDialog.getByRole('button', { name: '改为本会话覆盖', exact: true }).click()
  await expect(varDialog.getByLabel('会话名称', { exact: true })).toBeEnabled()
  await captureWindow(app, test.info().outputPath('variable-editor-polished.png'))
  await varDialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(varDialog).toHaveCount(0)

  // 4. 从侧栏打开统一预览，按来源阅读编译后的内容
  const previewTrigger = panel.getByRole('button', { name: /^上下文预览/ })
  await previewTrigger.click()
  const previewDialog = page.getByRole('dialog', { name: '上下文预览', exact: true })
  await expect(previewDialog.getByText('仅含已保存的上下文')).toBeVisible()
  await previewDialog.getByRole('button', { name: /^系统指令/ }).click()
  await expect(previewDialog.getByRole('region', { name: '系统指令明细' })).toBeVisible()
  await previewDialog.getByText('查看模型输入', { exact: true }).click()
  await expect(previewDialog.getByTestId('compiled-input')).toContainText('请围绕 林')
  await captureWindow(app, test.info().outputPath('context-preview-dialog.png'))
  await previewDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(previewTrigger).toBeFocused()
  await expect(previewDialog).toHaveCount(0)
})

test('多开场白仅新会话可切换、就地编辑、续写、专注模式与成对包裹', async () => {
  await page.reload()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="rp"]').click()
  await page.getByLabel('实体名称', { exact: true }).fill('林')
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // 1. 通过通用 textarea-list 表单添加两条备选开场白并验证模板预览
  await openEntitySettings(page, '林')
  await page.getByTestId('module-instance').first().getByRole('button', { name: /^配置/ }).click()
  await page.getByRole('button', { name: '添加备选开场白', exact: true }).click()
  await page.getByLabel('备选开场白 #1', { exact: true }).fill('{{char}}端起茶杯，望向{{user}}：“先喝口热的。”')
  await page.getByRole('button', { name: '添加备选开场白', exact: true }).click()
  await page.getByLabel('备选开场白 #2', { exact: true }).fill('{{char}}靠在门框边轻声问：“{{user}}，准备出发了吗？”')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // 2. 新建会话后显示 < 1 / 3 > 切换器，支持点击与 Alt+] 切换，且保留各自手动编辑
  await page.getByRole('button', { name: '新建会话', exact: true }).click()
  const openingCard = page.getByTestId('chat-message').first()
  const switcher = openingCard.getByTestId('greeting-switcher')
  await expect(switcher).toHaveText('1 / 3')
  await expect(openingCard.locator('> .markdown-body')).toContainText('林抬起头：“阿遥，你来了。”')
  await switcher.getByRole('button', { name: '下一个开场白', exact: true }).click()
  await expect(switcher).toHaveText('2 / 3')
  await expect(openingCard.locator('> .markdown-body')).toContainText('林端起茶杯，望向阿遥：“先喝口热的。”')

  // 就地编辑第 2 条开场白并使用 Ctrl+Enter 保存
  await openingCard.hover()
  await openingCard.getByRole('button', { name: '编辑', exact: true }).click()
  const inlineEditor = page.getByRole('region', { name: '编辑消息', exact: true })
  await expect(inlineEditor).toBeVisible()
  const editBox = inlineEditor.getByRole('textbox', { name: '消息正文', exact: true })
  await editBox.fill('林端起茶杯，轻笑一声：“先喝口热的。”')
  await editBox.press('Control+Enter')
  await expect(inlineEditor).toHaveCount(0)
  await expect(openingCard.locator('> .markdown-body')).toContainText('林端起茶杯，轻笑一声：“先喝口热的。”')

  // 切换到第 3 条再切回第 2 条，保留手动编辑
  await expect(switcher.getByRole('button', { name: '下一个开场白', exact: true })).toBeEnabled()
  await page.keyboard.press('Alt+]')
  await expect(switcher).toHaveText('3 / 3')
  await expect(openingCard.locator('> .markdown-body')).toContainText('林靠在门框边轻声问：“阿遥，准备出发了吗？”')
  await expect(switcher.getByRole('button', { name: '上一个开场白', exact: true })).toBeEnabled()
  await page.keyboard.press('Alt+[')
  await expect(switcher).toHaveText('2 / 3')
  await expect(openingCard.locator('> .markdown-body')).toContainText('林端起茶杯，轻笑一声：“先喝口热的。”')

  await expect(page.getByRole('button', { name: '场景便签', exact: true })).toHaveCount(0)

  // 3. 输入框选中文字成对包裹，发送后开场白切换器消失且后端拒绝切换（仅新会话）
  const composer = page.getByRole('textbox', { name: '输入消息', exact: true })
  await composer.fill('你好')
  await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 2))
  await composer.press('"')
  await expect(composer).toHaveValue('"你好"')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  await expect(openingCard.getByTestId('greeting-switcher')).toHaveCount(0)

  const allSessions = (await load()).sessions
  let currentSession = await session(allSessions[0].id)
  for (const item of allSessions) {
    const candidate = await session(item.id)
    if (candidate.messages.length === 3) { currentSession = candidate; break }
  }
  await expect(edit(currentSession.id, { type: 'message.greeting', messageId: currentSession.messages[0].id, index: 0 })).rejects.toThrow('仅新会话')
  const chatRequests = () => requests.filter((req) => !JSON.stringify(req.messages[0]).includes('生成简短标题'))

  // 4. 末尾回复续写（Continue）：不插入假用户消息，追加到末尾回复，且版本切换器可切回续写前版本
  const lastReply = page.getByTestId('chat-message').last()
  const beforeContinueText = (await lastReply.locator('> .markdown-body').textContent())!
  expect(beforeContinueText).toMatch(/^模型回复_\d+$/)
  await lastReply.getByRole('button', { name: '续写', exact: true }).click()
  await expect(lastReply.getByTestId('reply-versions')).toHaveText('2 / 2')
  const afterContinueText = (await lastReply.locator('> .markdown-body').textContent())!
  expect(afterContinueText.startsWith(beforeContinueText)).toBe(true)
  expect(afterContinueText.length).toBeGreaterThan(beforeContinueText.length)
  expect(chatRequests()[1].messages.at(-1)).toEqual({ role: 'assistant', content: beforeContinueText })
  await expect(page.getByTestId('chat-message')).toHaveCount(3)
  await lastReply.getByRole('button', { name: '上一个回复版本', exact: true }).click()
  await expect(lastReply.locator('> .markdown-body')).toHaveText(beforeContinueText)

  // 5. Ctrl+\ 专注模式切换（收起/恢复导航栏）
  await page.locator('.chat-header').click()
  await page.keyboard.press('Control+\\')
  await expect(page.locator('#workspace-navigation')).toHaveClass(/is-collapsed/)
  await page.keyboard.press('Control+\\')
  await expect(page.locator('#workspace-navigation')).not.toHaveClass(/is-collapsed/)
  await captureWindow(app, test.info().outputPath('rp-phase3-phase4-complete.png'))
})
